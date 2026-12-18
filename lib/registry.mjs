/**
 * 平台注册表：把目录里的每个平台装配成可用对象。
 *
 * 三层回退、签到、用量、模型接入都在这里汇合。上层（HTTP 路由、界面）
 * 只和这个注册表打交道，不认识任何具体平台。
 */

import { createDeclarativeAdapter } from './adapters/declarative.mjs';
import { createQingyanChatProvider } from './adapters/qingyan-chat.mjs';
import { createTraeChatProvider } from './adapters/trae-chat.mjs';
import { createWorkBuddyChatProvider } from './adapters/workbuddy-chat.mjs';
import { createAuthorizationBridge } from './credentials/authorize.mjs';
import { createCredentialChain, SOURCE_LABELS } from './credentials/chain.mjs';
import { PLATFORMS, authMethodsOf, defaultAuthOf, extractTokenFromText, findPlatform } from './platforms/catalog.mjs';

export function buildRegistry({ credentials, authorization, logger, qingyanCreditLabels }) {
  /** @type {Map<string, object>} */
  const entries = new Map();

  /**
   * 宿主服务可能是「取的时候才有」的（函数），也可能是已经取好的（对象）。
   * 统一现取，避免在插件启动那一刻就把服务取死。
   */
  const serviceOf = (source) => (typeof source === 'function' ? source() : source);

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
      fallbackModels: () => [],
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

    /**
     * 给 DSH 注册模型适配器。
     *
     * 单个平台失败只影响它自己：注册了 provider 的平台照常可用，
     * 没注册的在界面上显示原因。
     */
    registerModels(ctx, llm) {
      const handles = [];
      const settingsNs = ctx.fiber?.entry?.options?.id ?? 'mst-tira-checkin-usage';
      const chatProviders = new Map();
      // 让 provider 出现在「设置 → 模型」的可添加列表与右下角选择器里。
      // 只 registerAdapter 不会让 UI 知道这些路由可配置。
      // 目录注册是「全有或全无」：任何一条不合法都会整批失败，所以单独兜住，
      // 免得连累下面真正的适配器注册（模型能不能用不取决于这里）。
      try {
        handles.push(llm.registerConfigurableProviders([
          { provider: 'mst-trae', displayName: 'Trae (签到与用量)', settingsNs, settingsPath: [], declared: false },
          { provider: 'mst-workbuddy', displayName: 'WorkBuddy (签到与用量)', settingsNs, settingsPath: [], declared: false },
            { provider: 'mst-qingyan', displayName: '智谱清言 (签到与用量)', settingsNs, settingsPath: [], declared: false },
        ]));
      } catch (error) {
        logger?.warn?.(`mst-tira-checkin-usage: 可配置 provider 注册失败: ${error?.message ?? error}`);
      }
      for (const { spec, adapter } of entries.values()) {
        const provider =
          spec.id === 'trae'
            ? createTraeChatProvider({
              credentialOf: () => entries.get('trae').chain.resolve(),
              // 面板里覆盖的「对话地址」对 Trae 同样生效，不必重启插件。
              endpointOf: () => {
                const value = overrides['trae']?.chat;
                return typeof value === 'string' ? value : '';
              },
            })
            : spec.id === 'workbuddy'
              ? createWorkBuddyChatProvider({ credentialOf: () => entries.get('workbuddy').chain.resolve() })
              : spec.id === 'qingyan'
                ? createQingyanChatProvider({
                  credentialOf: () => entries.get('qingyan').chain.resolve(),
                  // 模型名后面的积分消耗标签（实测值；没有数据就没有标签）。
                  creditLabels: async () => (await qingyanCreditLabels?.()) ?? {},
                  // 面板里覆盖的「对话地址」对清言同样生效，不必重启插件。
                  endpointOf: () => {
                    const value = overrides['qingyan']?.chat;
                    return typeof value === 'string' ? value : '';
                  },
                })
                : adapter.createProvider();
        if (provider === undefined) continue;
        chatProviders.set(`mst-${spec.id}`, provider);
        try {
          const handle = llm.registerAdapter([`mst-${spec.id}`], provider);
          handles.push(handle);
        } catch (error) {
          logger?.warn?.(`mst-tira-checkin-usage: ${spec.id} 模型注册失败: ${error?.message ?? error}`);
        }
      }
      // 设置页「添加 provider → 发现模型」走这条；没有它，模型列表是空的。
      handles.push(llm.registerModelDiscovery(settingsNs, async (request, signal) => {
        const provider = chatProviders.get(request.provider ?? '');
        if (provider === undefined) return [];
        try {
          const models = await provider.listModels('', signal);
          return models.map((model) => ({
            id: model.id,
            name: model.name ?? model.id,
            ...Number.isFinite(model.contextWindow) ? { contextWindow: model.contextWindow } : {},
            ...Number.isFinite(model.maxTokens) ? { maxTokens: model.maxTokens } : {},
          }));
        } catch (error) {
          logger?.warn?.(`mst-tira-checkin-usage: 模型发现失败: ${error?.message ?? error}`);
          return [];
        }
      }));
      ctx.emit?.('llm/models-updated', 'mst-trae');
      ctx.emit?.('llm/models-updated', 'mst-workbuddy');
      ctx.emit?.('llm/models-updated', 'mst-qingyan');
      return () => {
        for (const handle of handles) {
          try {
            handle();
          } catch {
            // 同上。
          }
        }
      };
    },

    /** 面板用的完整快照。所有上游调用并发，单个失败只降级为 error 字段。 */
    async summary() {
      const rows = await Promise.all(
        [...entries.values()].map(async ({ spec, chain, adapter }) => {
          const endpoints = adapter.endpoints();
          const available = authMethodsOf(spec);
          const preferred = authMethods[spec.id] ?? defaultAuthOf(spec);
          const base = {
            id: spec.id,
            displayName: spec.displayName,
            description: spec.description,
            verified: spec.verified,
            checkinSupported: adapter.checkinSupported(),
            modelSupported: adapter.modelSupported(),
            authMethods: {
              available,
              selected: available.includes(preferred) ? preferred : defaultAuthOf(spec),
              default: defaultAuthOf(spec),
            },
            endpoints,
            defaultEndpoints: spec.endpoints,
          };

          const credential = await chain.describe();
          if (!credential.configured) return { ...base, credential, status: 'unconfigured' };

          const resolved = await chain.resolve();
          const [statusResult, usageResult] = await Promise.allSettled([
            adapter.checkinStatus(resolved),
            adapter.usage(resolved),
          ]);

          return {
            ...base,
            credential,
            status: 'ready',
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
        return { accountId: id, accountName: entry.spec.displayName, status: 'disabled', message: '未配置签到地址' };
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
          // 没有就退回状态接口给的数（Trae / WorkBuddy 的形状）。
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
        return { accountId: id, accountName: entry.spec.displayName, status: 'failed', message: messageOf(error) };
      }
    },

    /** 逐个签到所有已配置平台，平台之间串行，避免同一出口 IP 并发过高。 */
    async checkinAll() {
      const rows = [];
      for (const { spec, chain, adapter } of entries.values()) {
        if (!adapter.checkinSupported()) continue;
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
