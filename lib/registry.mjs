/**
 * 平台注册表：把目录里的每个平台装配成可用对象。
 *
 * 三层回退、签到与用量在这里汇合。上层（HTTP 路由、界面）
 * 只和这个注册表打交道，不认识任何具体平台。
 */

import { createDeclarativeAdapter } from './adapters/declarative.mjs';
import { createAuthorizationBridge } from './credentials/authorize.mjs';
import { createCredentialChain, SOURCE_LABELS } from './credentials/chain.mjs';
import { PLATFORMS, authMethodsOf, defaultAuthOf, extractTokenFromText, findPlatform } from './platforms/catalog.mjs';
import { activeRestriction, readRestrictions, writeRestriction } from './restrictions.mjs';

export function buildRegistry({ credentials, authorization, logger, dshHome }) {
  /** @type {Map<string, object>} */
  const entries = new Map();

  /**
   * 宿主服务可能是「取的时候才有」的（函数），也可能是已经取好的（对象）。
   * 统一现取，避免在插件启动那一刻就把服务取死。
   */
  const serviceOf = (source) => (typeof source === 'function' ? source() : source);

  /* ---------------------------------------------------------- 上游风控冷却 */

  /*
   * 有的平台会直接停用账号（返回 restricted 错误），而不是给一个「稍后重试」的错误。
   * 这种时候继续请求等于自己举证「确实是异常调用」，所以登记一个解禁时间，
   * 期间签到、查积分全部短路，一个上游请求都不发。
   *
   * 没有 dshHome（测试里直接建注册表）时不落盘，行为退回原样。
   */
  const canPersist = typeof dshHome === 'string' && dshHome !== '';

  /** 平台当前是否还在冷却里。 */
  async function restrictionOf(id) {
    if (!canPersist) return undefined;
    return activeRestriction(await readRestrictions(dshHome), id);
  }

  /** 错误是不是「账号被上游停用」。约定：带 restricted=true 和 until。 */
  function restrictionFrom(error) {
    if (error === null || typeof error !== 'object' || error.restricted !== true) return undefined;
    const until = Number.isFinite(error.until) ? error.until : Date.now() + 6 * 60 * 60 * 1000;
    return { until, message: messageOf(error) };
  }

  /** 记下解禁时间：下一次 summary / checkin 会直接短路，不再打上游。 */
  async function rememberRestriction(id, restriction) {
    if (canPersist) await writeRestriction(dshHome, id, restriction);
    return restriction;
  }

  /** 面板侧的授权交互：插件面板自己当界面，登录按钮点得通。 */
  const bridge = createAuthorizationBridge({ authorization: () => serviceOf(authorization), logger });

  /** 用户在设置里覆盖的端点，按平台分组。可变，改完立刻生效。 */
  let overrides = {};

  /** 用户为每个平台选定的凭据获取方式；缺省时用目录推荐值。 */
  let authMethods = {};

  /** 宿主授权流程只注册一次；服务没就绪时不标记，等到了再补。 */
  let flowsRegistered = false;

  for (const spec of PLATFORMS) {
    const chain = createCredentialChain({
      credentials: () => serviceOf(credentials),
      authorization: () => serviceOf(authorization),
      platform: spec.id,
      localPaths: spec.localPaths,
      extractLocal: spec.extractLocal ?? extractTokenFromText,
      resolveLocal: spec.resolveLocal,
      preferredMethod: () => authMethods[spec.id] ?? defaultAuthOf(spec),
    });

    const adapter = createDeclarativeAdapter(spec, {
      credentialOf: () => chain.resolve(),
      overrideOf: () => overrides[spec.id] ?? {},
      // 令牌续期后要把新令牌写回凭据库，否则刷新令牌轮换一次就失效。
      commitCredential: (token, extra) => chain.commitGrant(token, extra),
    });

    entries.set(spec.id, { spec, chain, adapter });
  }

  const registry = {
    specs: PLATFORMS,

    /** 端点覆盖在构造时不可知（设置是异步读的），因此单独注入。 */
    setOverrides(next) {
      overrides = next !== null && typeof next === 'object' ? next : {};
    },

    /** 同理：凭据获取方式也来自异步加载的设置。 */
    setAuthMethods(next) {
      authMethods = next !== null && typeof next === 'object' ? next : {};
    },

    /** 每个平台的可用方式与当前选择，供界面下拉框使用。 */
    authMethodsOf(id) {
      const entry = entries.get(id);
      if (entry === undefined) return undefined;
      const available = authMethodsOf(entry.spec);
      return { available, selected: authMethods[id] ?? defaultAuthOf(entry.spec), default: defaultAuthOf(entry.spec) };
    },

    entry(id) {
      return entries.get(id);
    },

    /**
     * 注册所有平台的浏览器授权流程；返回一个总 disposer。
     *
     * 宿主授权服务还没就绪时什么都不做（也不标记为已注册），
     * 服务到位后调用一次就能补上。
     */
    registerFlows() {
      if (flowsRegistered) return () => {};
      const host = serviceOf(authorization);
      if (typeof host?.registerFlow !== 'function') return () => {};
      const disposers = [];
      for (const { spec, chain } of entries.values()) {
        try {
          disposers.push(chain.registerFlow({ label: spec.displayName, ...spec.auth }));
        } catch (error) {
          logger?.warn?.(`mst-tira-checkin-usage: ${spec.id} 授权流程注册失败`, error);
        }
      }
      flowsRegistered = true;
      return () => {
        for (const dispose of disposers) {
          try {
            dispose();
          } catch {
            // 卸载阶段的异常不应该继续传播。
          }
        }
      };
    },

    /** 面板用的完整快照。所有上游调用并发，单个失败只降级为 error 字段。 */
    async summary() {
      const rows = await Promise.all(
        [...entries.values()].map(async ({ spec, chain, adapter }) => {
          const available = authMethodsOf(spec);
          const preferred = authMethods[spec.id] ?? defaultAuthOf(spec);
          const base = {
            id: spec.id,
            displayName: spec.displayName,
            description: spec.description,
            verified: spec.verified,
            checkinSupported: adapter.checkinSupported(),
            checkinUnavailableReason: adapter.checkinUnavailableReason(),
            checkinDefaults: adapter.checkinDefaults(),
            usageDefaultUrl: adapter.usageDefaultUrl(),
            authMethods: {
              available,
              selected: available.includes(preferred) ? preferred : defaultAuthOf(spec),
              default: defaultAuthOf(spec),
            },
            overrides: Object.fromEntries(
              Object.entries(overrides[spec.id] ?? {}).filter(([key]) => ['statusUrl', 'claimUrl', 'usageUrl', 'needsDeviceId'].includes(key)),
            ),
          };

          const credential = await chain.describe();
          if (!credential.configured) return { ...base, credential, status: 'unconfigured' };

          // 冷却中的平台一个请求都不发：面板上直接写「预计几点解除」。
          const cooling = await restrictionOf(spec.id);
          if (cooling !== undefined) {
            return {
              ...base,
              credential,
              status: 'ready',
              restriction: cooling,
              checkin: { error: cooling.message },
              usage: { error: cooling.message, unavailable: true },
            };
          }

          const resolved = await chain.resolve();
          const [statusResult, usageResult] = await Promise.allSettled([
            adapter.checkinStatus(resolved),
            adapter.usage(resolved),
          ]);

          // 本轮新撞上的限制：记下来，下一轮 summary / checkin 就短路了。
          let restriction;
          for (const result of [statusResult, usageResult]) {
            if (result.status !== 'rejected') continue;
            const found = restrictionFrom(result.reason);
            if (found === undefined) continue;
            restriction = await rememberRestriction(spec.id, found);
            break;
          }

          return {
            ...base,
            credential,
            status: 'ready',
            ...(restriction === undefined ? {} : { restriction }),
            checkin:
              statusResult.status === 'fulfilled'
                ? statusResult.value
                : { error: messageOf(statusResult.reason) },
            usage:
              usageResult.status === 'fulfilled'
                ? usageResult.value
                : { error: messageOf(usageResult.reason) },
          };
        }),
      );

      return {
        platforms: rows,
        totals: {
          configured: rows.filter((row) => row.status === 'ready').length,
          total: rows.length,
          sourceLabels: SOURCE_LABELS,
        },
      };
    },

    /** 签到一个平台。 */
    async checkin(id) {
      const entry = entries.get(id);
      if (entry === undefined) throw new Error(`未知平台: ${id}`);
      if (!entry.adapter.checkinSupported()) {
        return {
          accountId: id,
          accountName: entry.spec.displayName,
          status: 'disabled',
          message: entry.spec.checkinUnavailableReason ?? '未配置签到地址',
        };
      }

      // 账号被上游停用期间不发请求：这是唯一能把限制期熬过去的做法。
      const cooling = await restrictionOf(id);
      if (cooling !== undefined) {
        return {
          accountId: id,
          accountName: entry.spec.displayName,
          status: 'restricted',
          restrictedUntil: cooling.until,
          message: cooling.message,
        };
      }

      const credential = await entry.chain.resolve();
      if (credential === undefined) {
        return { accountId: id, accountName: entry.spec.displayName, status: 'failed', message: '未配置凭据' };
      }

      try {
        const status = await entry.adapter.checkinStatus(credential);
        if (status.checkedIn === true) {
          return { accountId: id, accountName: entry.spec.displayName, status: 'already', credit: status.credits };
        }
        const claim = await entry.adapter.claimCheckin(credential);
        if (claim.claimed === true) {
          // 领取接口报「今日已领」时，拿到的是本次领到的积分数；
          // 没有就退回状态接口给的数（Trae 的形状）。
          const credit = typeof claim.credit === 'number' && claim.credit > 0 ? claim.credit : status.credits;
          return { accountId: id, accountName: entry.spec.displayName, status: 'claimed', credit };
        }
        // 有些平台用「已领」表达幂等成功（清言 status=10001），这不是失败。
        if (claim.already === true) {
          return { accountId: id, accountName: entry.spec.displayName, status: 'already', credit: status.credits };
        }
        // 设备名额用完是最常见的拒绝原因，单独区分，避免重复撞墙。
        if (/device|设备/i.test(claim.message ?? '')) {
          return { accountId: id, accountName: entry.spec.displayName, status: 'device-already', message: claim.message };
        }
        return {
          accountId: id,
          accountName: entry.spec.displayName,
          status: 'failed',
          message: claim.message || `code ${claim.code}`,
        };
      } catch (error) {
        const found = restrictionFrom(error);
        if (found !== undefined) {
          const restriction = await rememberRestriction(id, found);
          return {
            accountId: id,
            accountName: entry.spec.displayName,
            status: 'restricted',
            restrictedUntil: restriction.until,
            message: restriction.message,
          };
        }
        return { accountId: id, accountName: entry.spec.displayName, status: 'failed', message: messageOf(error) };
      }
    },

    /**
     * 逐个签到所有已配置平台，平台之间串行，避免同一出口 IP 并发过高。
     *
     * done 是今天已经领完的平台：这些平台不再重复请求。领取接口虽然幂等，
     * 但每轮都问一遍既费请求，又容易在第二个平台失败后反复撞「设备名额用完」。
     */
    async checkinAll(done = []) {
      const rows = [];
      const settled = new Set(Array.isArray(done) ? done : []);
      for (const { spec, chain, adapter } of entries.values()) {
        if (!adapter.checkinSupported()) continue;
        if (settled.has(spec.id)) continue;
        const credential = await chain.resolve();
        if (credential === undefined) continue;
        rows.push(await this.checkin(spec.id));
      }
      return rows;
    },

    async describe(id) {
      const entry = entries.get(id);
      if (entry === undefined) return undefined;
      return entry.chain.describe();
    },

    /**
     * 只读本地客户端登录态，不发起授权。
     *
     * 面板的「登录」按钮先走这里：多数平台装了客户端就够，读得到就直接
     * 刷新面板；读不到才让授权流程兜底（粘贴 token）；两条路都没拿到
     * 登录态时，面板再提示用户去客户端重新登录。
     */
    async refreshLocal(id) {
      const entry = entries.get(id);
      if (entry === undefined) throw new Error(`未知平台: ${id}`);
      const resolved = await entry.chain.readLocal();
      if (resolved === undefined) return { ok: false };
      return { ok: true, source: resolved.source, sourceLabel: SOURCE_LABELS[resolved.source] ?? resolved.source };
    },

    async clearCredential(id) {
      const entry = entries.get(id);
      if (entry === undefined) throw new Error(`未知平台: ${id}`);
      return entry.chain.clear();
    },

    findSpec: findPlatform,

    /* ------------------------------------------------------------ 授权交互 */

    /** 发起一次浏览器授权。面板点「登录」时调用。 */
    async authorize(id) {
      const entry = entries.get(id);
      if (entry === undefined) throw new Error(`未知平台: ${id}`);
      const host = serviceOf(authorization);
      if (typeof host?.begin === 'function') {
        // 宿主流程必须先注册，否则 begin() 找不到 flow。
        registry.registerFlows();
        return bridge.start(entry.chain.key);
      }
      // 宿主没提供授权服务：面板自己当授权界面，凭证照样写进 DSH 凭据库。
      return bridge.startLocal(entry.chain.key, (interaction) =>
        entry.chain.runLocalFlow({ label: entry.spec.displayName, ...entry.spec.auth }, interaction),
      );
    },

    /** 面板轮询用的授权状态快照。 */
    authorizationView(id) {
      const entry = entries.get(id);
      if (entry === undefined) return { status: 'idle' };
      return bridge.view(entry.chain.key);
    },

    /** 回答流程的提问（粘贴的 token 等）。 */
    answerAuthorization(id, value) {
      const entry = entries.get(id);
      if (entry === undefined) throw new Error(`未知平台: ${id}`);
      return bridge.answer(entry.chain.key, value);
    },

    /** 用户中途取消。 */
    cancelAuthorization(id) {
      const entry = entries.get(id);
      if (entry === undefined) throw new Error(`未知平台: ${id}`);
      return bridge.cancel(entry.chain.key);
    },
  };

  return registry;
}

function messageOf(error) {
  const text = String(error?.message ?? error ?? '未知错误');
  return text.length > 300 ? `${text.slice(0, 300)}…` : text;
}
