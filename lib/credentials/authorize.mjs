/**
 * 面板侧的授权交互：让插件自己的面板充当 DSH 授权流程的「界面」。
 *
 * 宿主的 `ctx.authorization` 把「问人」这件事交给调用方：
 * `begin({key, method, interaction, signal})` 里 interaction 只有两个方法 ——
 * notify（通知，通常带一个要打开的页面）和 prompt（提问，等人回答）。
 * 提交凭据由宿主完成：flow 调 `session.commit(record)`，宿主写进凭据库。
 *
 * 之前这套交互完全由宿主的授权界面负责，所以插件面板里看不到「登录」入口，
 * 只能去宿主设置里翻。现在插件自己驱动它，登录就发生在面板里。
 */

/**
 * 用户明确拒绝时的错误类型。
 *
 * 宿主靠这个类型把「人说不」和「界面坏了」区分开：前者算取消，后者算失败。
 * 宿主包在脱离 DSH 单跑时不可用，这时退化成普通错误（状态显示为失败）。
 */
async function declinedError(message) {
  try {
    const mod = await import('@deepseek-ai/dsh-authorization');
    if (typeof mod?.AuthorizationDeclinedError === 'function') return new mod.AuthorizationDeclinedError(message);
  } catch {
    // 宿主包不可用，退化处理。
  }
  const error = new Error(message);
  error.code = 'DECLINED';
  return error;
}

/**
 * 一次授权尝试的状态机。
 *
 * 面板靠 `view()` 轮询：先看到 notice（打开页面），再看到 prompt（输入凭证），
 * 最后看到 status（authorized / cancelled / failed）。
 */
export function createAuthorizationBridge({ authorization, logger } = {}) {
  /** credentialKey -> 尝试状态 */
  const attempts = new Map();

  // 宿主服务可能是「取的时候才有」的：插件启动那一刻往往还没就绪。
  const serviceOf = () => (typeof authorization === 'function' ? authorization() : authorization);

  function stateOf(key) {
    return attempts.get(key);
  }

  function newState(key) {
    return {
      key,
      status: 'running',
      message: '',
      notice: undefined,
      prompt: undefined,
      resolve: undefined,
      reject: undefined,
      controller: new AbortController(),
    };
  }

  /** 面板与流程之间的交互：通知 + 提问，和宿主给的形状一致。 */
  function makeInteraction(state) {
    return {
      notify(notice) {
        state.notice = { message: notice?.message ?? '', url: notice?.url };
      },
      prompt(prompt) {
        return new Promise((resolve, reject) => {
          state.prompt = {
            kind: prompt?.kind === 'secret' ? 'secret' : 'text',
            message: prompt?.message ?? '',
            placeholder: prompt?.placeholder ?? '',
          };
          state.resolve = resolve;
          state.reject = reject;
        });
      },
    };
  }

  /** 发起一次尝试。宿主那边同一凭据同时只允许一次。 */
  async function start(key, options = {}) {
    const host = serviceOf();
    if (host?.begin === undefined) throw new Error('当前宿主不支持授权流程');

    // 上一次还没结束的尝试先撤掉，避免撞上 ALREADY_IN_FLIGHT。
    cancel(key);

    const state = newState(key);
    attempts.set(key, state);

    const interaction = makeInteraction(state);

    // 不 await：attempt 可能要等人回答，面板是轮询式的。
    Promise.resolve()
      .then(() => host.begin({ key, method: options.method, interaction, signal: state.controller.signal }))
      .then((result) => {
        state.status = result?.status === 'authorized' ? 'authorized' : result?.status === 'cancelled' ? 'cancelled' : 'failed';
        if (state.status === 'failed') state.message = '授权未完成';
        if (state.status === 'cancelled') state.message = '已取消';
      })
      .catch((error) => {
        if (state.status === 'running') {
          state.status = 'failed';
          state.message = error?.message ?? '授权失败';
        }
        logger?.warn?.(`mst-tira-checkin-usage: 授权失败（${key}）`, error);
      })
      .finally(() => {
        state.prompt = undefined;
        state.resolve = undefined;
        state.reject = undefined;
      });

    return { started: true };
  }

  /**
   * 宿主没有授权服务时的兜底：面板自己当界面。
   *
   * 交互形状和宿主一致（notify / prompt），所以面板不用改；
   * 凭据由调用方写进 DSH 凭据库，权限边界不变。
   */
  async function startLocal(key, run) {
    cancel(key);

    const state = newState(key);
    attempts.set(key, state);

    const interaction = makeInteraction(state);

    Promise.resolve()
      .then(() => run(interaction))
      .then(() => {
        state.status = 'authorized';
      })
      .catch((error) => {
        if (state.status === 'running') {
          state.status = 'failed';
          state.message = error?.message ?? '授权失败';
        }
        logger?.warn?.(`mst-tira-checkin-usage: 授权失败（${key}）`, error);
      })
      .finally(() => {
        state.prompt = undefined;
        state.resolve = undefined;
        state.reject = undefined;
      });

    return { started: true, mode: 'panel' };
  }

  /** 回答当前提问。 */
  function answer(key, value) {
    const state = stateOf(key);
    if (state === undefined || state.prompt === undefined || state.resolve === undefined) {
      throw new Error('当前没有待回答的问题');
    }
    const resolve = state.resolve;
    state.prompt = undefined;
    state.resolve = undefined;
    state.reject = undefined;
    resolve(String(value ?? ''));
    return { ok: true };
  }

  /** 撤销一次尝试：人说不。 */
  function cancel(key) {
    const state = stateOf(key);
    if (state === undefined) return { ok: false };
    if (state.status === 'running') {
      state.status = 'cancelled';
      state.message = '已取消';
      state.controller.abort();
      const reject = state.reject;
      state.reject = undefined;
      state.resolve = undefined;
      state.prompt = undefined;
      // 流程正卡在提问上：不回答它，流程不会自己结束。
      void declinedError('the authorization prompt was declined').then((error) => reject?.(error));
    }
    return { ok: true };
  }

  /** 面板轮询用的快照。 */
  function view(key) {
    const state = stateOf(key);
    if (state === undefined) return { status: 'idle' };
    return {
      status: state.status,
      message: state.message,
      notice: state.notice,
      prompt: state.prompt,
    };
  }

  return { start, startLocal, answer, cancel, view, stateOf };
}
