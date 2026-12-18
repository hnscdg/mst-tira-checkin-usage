/**
 * 通用签到引擎。
 *
 * 从 dsh-connect-trae / dsh-connect-workbuddy 的实测经验提炼而来，与具体平台无关：
 * 平台差异全部收在适配器里，这里只负责「一天跑一次、失败退避、别把设备号撞死」。
 *
 * 三条核心规则（都来自上游实测，不是猜测）：
 *
 * 1. **每天首次请求要错开。** 上游在零点那一分钟最挤，所有装了签到工具的机器同时
 *    打同一个接口，会命中「当前参与用户太多」（Trae 的 9074）。更糟的是：
 *    **同一个设备号被拥挤拒绝过之后，当天基本不再放行**。所以首发必须在
 *    FIRST_ATTEMPT_SPREAD_MS 内随机错开，而不是一到点就冲。
 *
 * 2. **失败要指数退避并加抖动。** 没有抖动时，所有机器会在同一秒一起重试，
 *    把拥挤原样复现一遍，退避就白做了。抖动只加不减，永远不缩短等待，
 *    避免退避退化成热循环。
 *
 * 3. **设备号不是无限资源。** 默认一台机器共用一个设备号，上游只允许它每天给
 *    一个账号领取。`device-already` 表示「这个设备今天的名额用完了」，此时继续
 *    重试只会反复撞同一面墙，应当当天停手；只有按账号派生设备号（opt-in）时，
 *    才把它降级成「这个账号今天不再试」，其余账号照常。
 */

/** 新一天首次尝试的最大错开窗口（毫秒）。20 分钟。 */
export const FIRST_ATTEMPT_SPREAD_MS = 20 * 60 * 1000;

/** 退避步长上叠加的随机比例（0～该值），只加不减。 */
export const RETRY_SPREAD_RATIO = 0.2;

/** 退避上限（毫秒）。30 分钟。 */
export const MAX_RETRY_STEP_MS = 30 * 60 * 1000;

/** 首次退避基数（毫秒）。 */
export const BASE_RETRY_STEP_MS = 30 * 1000;

/**
 * 按运行机器的本地日期取「今天」。
 *
 * 用本地日期而不是 UTC：签到资格以服务器响应为准，但本地日期决定进度文件归属。
 * 混用会让早上 8 点就以为是新的一天，或者明明还能领却显示已领。
 */
export function checkinDay(now) {
  const date = new Date(now);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

/** 新一天的初始进度。 */
export function freshState(day) {
  return { day, done: [], deviceBlocked: false, failures: 0, retryAt: 0, lastRound: null };
}

/**
 * 新一天的首发错开：`retryAt` 还是 0（今天还没排过队）时，往后推一段随机间隔。
 *
 * 返回原对象（无需改动）或新对象。`retryAt` 相同即代表「不用错开，可以立刻跑」。
 */
export function stageFirstAttempt(state, now, random = Math.random) {
  const spread = Math.round(FIRST_ATTEMPT_SPREAD_MS * spreadUnit(random));
  if (spread <= 0) return state;
  return { ...state, retryAt: now + spread };
}

/** 把随机源收进 0～1；非法值按 0 处理，绝不抛出。 */
export function spreadUnit(random) {
  const value = random();
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

/**
 * 把一批签到结果折进当天进度。
 *
 * 行状态（由适配器判定）：
 * - `claimed`        本次领取成功
 * - `already`        账号今天已经领过（幂等，重试无意义）
 * - `device-already` 设备今天名额用完
 * - `disabled`       平台今天没开签到活动
 * - `failed`         请求失败，值得重试
 *
 * @param {object} state
 * @param {Array<{accountId: string, status: string}>} rows
 * @param {number} now
 * @param {{perAccountDevice?: boolean, random?: () => number}} options
 *   `perAccountDevice` 为真时，设备号是按账号派生的，`device-already` 只封锁单个账号。
 */
export function foldCheckin(state, rows, now, options = {}) {
  const done = new Set(state.done);
  const perAccount = options.perAccountDevice === true;

  for (const row of rows) {
    if (row.status === 'already' || row.status === 'claimed') done.add(row.accountId);
  }
  if (perAccount) {
    for (const row of rows) if (row.status === 'device-already') done.add(row.accountId);
  }

  const failures = rows.some((row) => row.status === 'failed') ? state.failures + 1 : 0;

  /*
   * 设备什么时候算「今天用完了」。
   *
   * 只有**设备名额用完**（device-already）才算：那是上游明说「这台设备今天的
   * 领取额度发完了」，再试也是白试。
   *
   * 领取成功（claimed）**不算**。那台设备号是 Trae 平台自己的，封它只该封 Trae。
   * 现在一次要签五个平台，一天下来第一个平台领成功就把整机封住的话，
   * 后面的平台当天就再也签不到了 —— 这是加平台之后必须拆开的地方。
   * 已经领完的平台由 done 记着，下一轮由调用方跳过，不再重复请求。
   */
  const spent = perAccount
    ? state.deviceBlocked
    : state.deviceBlocked || rows.some((row) => row.status === 'device-already');

  // 平台今天没开活动时，重试也没意义，但仍然排一次远期重试，第二天自然恢复。
  const disabled = rows.some((row) => row.status === 'disabled') && failures === 0;
  const step = disabled ? MAX_RETRY_STEP_MS : Math.min(MAX_RETRY_STEP_MS, BASE_RETRY_STEP_MS * 2 ** Math.min(failures, 6));
  const random = options.random ?? Math.random;
  const spread = Math.round(step * RETRY_SPREAD_RATIO * spreadUnit(random));

  const lastRound = {
    claimed: rows.filter((row) => row.status === 'claimed').length,
    already: rows.filter((row) => row.status === 'already').length,
    failed: rows.filter((row) => row.status === 'failed').length,
  };

  return {
    day: state.day,
    done: [...done],
    deviceBlocked: spent,
    failures,
    retryAt: now + step + spread,
    lastRound,
  };
}

/**
 * 单实例内串行执行的签到循环。
 *
 * 宿主每 intervalMs tick 一次即可。tick 本身幂等且轻量：多数情况下只读一次进度
 * 就返回，真正发请求只发生在「今天还没跑」或「到了 retryAt」时。
 *
 * @param {{
 *   enabled: () => boolean,
 *   read: () => Promise<object | undefined>,
 *   write: (state: object) => Promise<void>,
 *   run: (done: string[], failures: number) => Promise<Array<object>>,
 *   now?: () => number,
 *   random?: () => number,
 *   perAccountDevice?: () => boolean,
 * }} deps
 */
export function createAutoCheckin(deps) {
  let running = false;
  let stopped = false;
  let memory;

  return {
    stop() {
      stopped = true;
    },
    async tick() {
      if (stopped || running || !deps.enabled()) return;
      running = true;
      try {
        const now = deps.now?.() ?? Date.now();
        const day = checkinDay(now);
        const stored = memory ?? (await deps.read());
        const state = stored?.day === day ? stored : freshState(day);
        memory = state;

        if (stopped || !deps.enabled() || state.deviceBlocked) return;

        if (state.retryAt === 0) {
          const staged = stageFirstAttempt(state, now, deps.random);
          if (staged !== state) {
            memory = staged;
            await deps.write(memory);
            return;
          }
        }
        if (now < state.retryAt) return;

        let rows;
        try {
          rows = await deps.run(state.done, state.failures);
        } catch {
          rows = [{ accountId: '', status: 'failed' }];
        }

        memory = foldCheckin(state, rows, deps.now?.() ?? Date.now(), {
          perAccountDevice: deps.perAccountDevice?.() === true,
          random: deps.random,
        });
        await deps.write(memory);
      } finally {
        running = false;
      }
    },
  };
}
