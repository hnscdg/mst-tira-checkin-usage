/**
 * 声明式适配器：把一个 `PlatformSpec` 变成可用的四件事
 * —— 签到状态、签到领取、用量查询、模型接入。
 *
 * 新增平台只改目录数据，不改这个文件。这是刻意的：平台接口会变，
 * 流程不该跟着重写。
 */

import { createHash } from 'node:crypto';

import { BaseChatAdapter, ChatAdapterError, toOpenAiMessages } from './base-chat.mjs';

/** 一次 HTTP 调用，把非 2xx 统一变成带 code 的错误。 */
async function request(url, init, label) {
  let response;
  try {
    response = await fetch(url, init);
  } catch (error) {
    throw new ChatAdapterError(`${label} 请求失败: ${error?.message ?? error}`, 'NETWORK');
  }

  const text = await response.text().catch(() => '');
  if (!response.ok) {
    throw new ChatAdapterError(`${label} 返回 ${response.status}: ${text.slice(0, 300)}`, `HTTP_${response.status}`, response.status);
  }

  try {
    return text === '' ? {} : JSON.parse(text);
  } catch {
    throw new ChatAdapterError(`${label} 返回的不是 JSON: ${text.slice(0, 200)}`, 'BAD_JSON');
  }
}

/** 通用用量解析：把常见的「总额 - 已用」字段名认一遍。 */
export function parseGenericUsage(payload) {
  if (payload === null || typeof payload !== 'object') return { total: undefined };
  const pick = (...names) => {
    for (const name of names) {
      const value = payload[name];
      if (typeof value === 'number' && Number.isFinite(value)) return value;
    }
    return undefined;
  };
  const total = pick('total', 'credits', 'balance', 'remaining', 'available');
  const limit = pick('limit', 'credits_limit', 'quota');
  const consumed = pick('consumed', 'used', 'credits_amount');
  const resolved = total ?? (limit !== undefined && consumed !== undefined ? Math.max(0, limit - consumed) : undefined);
  return { total: resolved, limit, consumed };
}

/**
 * 由账号派生一个 16 位纯数字设备号。
 *
 * Trae 类平台用它限制「一台设备每天能领几个账号」。用稳定的派生值而不是随机值，
 * 是为了让同一个账号每天用同一个设备号：否则每换一次就会多占一个「设备名额」，
 * 反而更快撞上限。
 */
export function deriveDeviceId(seed, accountId) {
  const digest = createHash('sha256').update(`${seed}\0${accountId}`).digest();
  let digits = '';
  for (const byte of digest) {
    digits += String(byte % 10);
    if (digits.length === 16) break;
  }
  // 首位不能是 0，否则看起来不像一个真实设备号。
  return digits[0] === '0' ? `1${digits.slice(1)}` : digits;
}

export function createDeclarativeAdapter(spec, options = {}) {
  const label = spec.displayName;
  const deviceSeed = options.deviceSeed ?? 'mst-tira-checkin-usage';

  /**
   * 平台的请求过程可以自己实现。
   *
   * 默认实现把非 2xx 一律当错误；但有的平台把业务状态放在 JSON 里
   * （清言未登录是 HTTP 400 + status 40003），照默认处理会把
   * 「登录态失效」误报成「服务器错误」。所以这里给平台留一个口子：
   * `spec.request(url, init, label, context)`。
   *
   * context 里带 credential、signal 和 commit：
   * commit 用来把续期后的新令牌回写进凭据库。
   */
  const perform = typeof spec.request === 'function' ? spec.request : request;

  /** 请求方式：平台可以逐个端点指定（清言的状态是 GET，领取是 POST）。 */
  const methodOf = (field) => {
    const own = spec.checkin?.[`${field}Method`];
    if (own === 'GET' || own === 'POST') return own;
    const shared = spec.checkin?.method;
    if (shared === 'GET' || shared === 'POST') return shared;
    return 'POST';
  };

  /**
   * 端点惰性解析：目录里的默认值可以被用户在设置中覆盖。
   *
   * 之所以在**调用时**解析而不是构造时快照，是因为用户填完地址后不该需要
   * 重启插件才生效 —— 下一次读模型目录就应该是新的。
   */
  const resolveEndpoints = () => {
    const override = options.overrideOf?.() ?? {};
    const pick = (field) => {
      const value = override[field];
      return typeof value === 'string' && value.trim() !== '' ? value.trim() : spec.endpoints[field] ?? '';
    };
    return { chat: pick('chat'), models: pick('models') };
  };

  /**
   * 签到端点同样惰性解析并可覆盖。
   *
   * 目录里写死的地址只是默认值：很多平台的签到接口不公开，让用户自己填
   * 两个 URL 就能启用，比猜一个地址让请求一直 404 有用。
   * 两个地址必须都给，单给一个不算能签到。
   */
  const resolveCheckin = () => {
    const override = options.overrideOf?.() ?? {};
    const pick = (field) => {
      const value = override[field];
      if (typeof value === 'string' && value.trim() !== '') return value.trim();
      const fallback = spec.checkin?.[field];
      return typeof fallback === 'string' ? fallback : '';
    };
    const statusUrl = pick('statusUrl');
    const claimUrl = pick('claimUrl');
    if (statusUrl === '' || claimUrl === '') return null;
    return {
      statusUrl,
      claimUrl,
      needsDeviceId: spec.checkin?.needsDeviceId === true || override.needsDeviceId === true,
    };
  };

  const adapter = {
    id: spec.id,
    displayName: spec.displayName,
    verified: spec.verified,
    /** 有地址才算能签到，因此这是个函数而不是布尔值。 */
    checkinSupported() {
      return resolveCheckin() !== null;
    },
    /** 平台本身不支持时的原因（例如上游要求客户端签名），供面板如实展示。 */
    checkinUnavailableReason() {
      return typeof spec.checkinUnavailableReason === 'string' ? spec.checkinUnavailableReason : undefined;
    },
    /** 目录里的默认签到地址，面板用它当占位并允许用户覆盖。 */
    checkinDefaults() {
      return {
        statusUrl: typeof spec.checkin?.statusUrl === 'string' ? spec.checkin.statusUrl : '',
        claimUrl: typeof spec.checkin?.claimUrl === 'string' ? spec.checkin.claimUrl : '',
      };
    },
    /** 目录里的默认用量地址，面板同上。 */
    usageDefaultUrl() {
      return typeof spec.usage?.url === 'string' ? spec.usage.url : '';
    },
    endpoints: resolveEndpoints,
    /** 有 chat 地址才算真的能接入模型。 */
    modelSupported() {
      return resolveEndpoints().chat !== '';
    },

    /** 该平台下本插件管理的账号（目前是单账号，预留多账号形状）。 */
    async accounts() {
      const credential = await options.credentialOf();
      if (credential === undefined) return [];
      return [{ id: spec.id, name: spec.displayName, source: credential.source }];
    },

    credentialOf: options.credentialOf,

    /** 只读：今天签到了没有、有多少积分。 */
    async checkinStatus(credential, signal) {
      const checkin = resolveCheckin();
      if (checkin === null) return { enabled: false, checkedIn: false };

      // 平台可以自己实现整段签到状态查询（清言没有只读的「今天领没领」接口，
      // 要读积分流水才知道那 200 分到没到账）。
      if (typeof spec.checkin?.resolve === 'function') {
        return spec.checkin.resolve(credential, signal, {
          statusUrl: checkin.statusUrl,
          claimUrl: checkin.claimUrl,
          request: perform,
          commit: options.commitCredential,
        });
      }

      const headers = { ...await spec.authHeaders(credential), 'content-type': 'application/json' };
      if (checkin.needsDeviceId) {
        headers['x-device-id'] = deriveDeviceId(deviceSeed, spec.id);
      }

      const method = methodOf('status');
      const payload = await perform(
        checkin.statusUrl,
        { method, headers, body: method === 'GET' ? undefined : '{}', signal },
        `${label} 签到状态`,
        { credential, signal, commit: options.commitCredential },
      );
      return spec.checkin?.parseStatus?.(payload) ?? {
        enabled: payload.enable !== false,
        checkedIn: payload.checked_in === true,
        credits: typeof payload.credits === 'number' ? payload.credits : undefined,
      };
    },

    /**
     * 唯一会改变上游状态的动作。
     *
     * 业务拒绝用返回值表达而不是抛异常：上游常用 HTTP 200 + 非零 code 表示
     * 「设备今天已领」「参与人数过多」，调用方需要能区分这几种情况。
     */
    async claimCheckin(credential, signal) {
      const checkin = resolveCheckin();
      if (checkin === null) return { claimed: false, code: -1, message: '未配置签到地址' };

      // 平台可以自己实现整段领取（Tabbit 的领取体要带 request_no / scene_codes /
      // usage_percentage，通用路径只会发一个空的 '{}'）。返回形状与通用路径一致。
      if (typeof spec.checkin?.claim === 'function') {
        return spec.checkin.claim(credential, signal, {
          statusUrl: checkin.statusUrl,
          claimUrl: checkin.claimUrl,
          request: perform,
          commit: options.commitCredential,
        });
      }

      const headers = { ...await spec.authHeaders(credential), 'content-type': 'application/json' };
      if (checkin.needsDeviceId) {
        headers['x-device-id'] = deriveDeviceId(deviceSeed, spec.id);
      }

      const method = methodOf('claim');
      const payload = await perform(
        checkin.claimUrl,
        { method, headers, body: method === 'GET' ? undefined : '{}', signal },
        `${label} 签到领取`,
        { credential, signal, commit: options.commitCredential },
      );
      const code = typeof payload.code === 'number' ? payload.code : 0;
      const parsed = spec.checkin?.parseClaim?.(payload) ?? {};
      return {
        claimed: code === 0 && payload.success !== false,
        code,
        message: typeof (payload.message ?? payload.msg) === 'string' ? String(payload.message ?? payload.msg).slice(0, 200) : '',
        ...parsed,
      };
    },

    /** 只读：用量 / 积分快照。地址同样可覆盖。 */
    async usage(credential, signal) {
      const override = options.overrideOf?.() ?? {};
      const url =
        typeof override.usageUrl === 'string' && override.usageUrl.trim() !== '' ? override.usageUrl.trim() : spec.usage?.url ?? '';
      if (url === '') return { total: undefined, unavailable: true };

      // 平台可以自己实现整段用量查询（有的平台要同时查余额和套餐额度）。
      if (typeof spec.usage?.resolve === 'function') {
        return spec.usage.resolve(credential, signal, {
          override,
          url,
          request: perform,
          commit: options.commitCredential,
        });
      }

      const headers = { ...await spec.authHeaders(credential), 'content-type': 'application/json' };
      const method = spec.usage?.method === 'GET' ? 'GET' : 'POST';
      const body =
        method === 'GET'
          ? undefined
          : typeof spec.usage?.bodyOf === 'function'
            ? spec.usage.bodyOf()
            : spec.usage?.body ?? '{}';
      const payload = await perform(url, { method, headers, body, signal }, `${label} 用量`, {
        credential,
        signal,
        commit: options.commitCredential,
      });
      const parse = spec.usage?.parse ?? parseGenericUsage;
      return parse(payload);
    },

    /**
     * 模型接入。返回 DSH 可注册的适配器实例。
     *
     * 即使端点还没填也返回实例：这样用户在设置里补上地址后，
     * 下一次读目录就生效，不需要重启插件。端点为空时目录为空、
     * 请求以一条明确的错误收尾，而不是把插件弄挂。
     */
    createProvider() {
      return new BaseChatAdapter({
        provider: `mst-${spec.id}`,
        displayName: spec.displayName,
        endpoint: () => resolveEndpoints().chat,
        headers: async () => {
          const credential = await options.credentialOf();
          if (credential === undefined) throw new ChatAdapterError(`${label} 未配置凭据`, 'NO_CREDENTIAL');
          return {
            ...await spec.authHeaders(credential),
            'x-dsh-mst-platform': spec.id,
          };
        },
        listModels: async (signal) => {
          const fallback = options.fallbackModels?.(spec.id) ?? [];
          const modelsUrl = resolveEndpoints().models;
          if (modelsUrl === '') return fallback;

          try {
            const credential = await options.credentialOf();
            if (credential === undefined) return fallback;
            const payload = await request(modelsUrl, { method: 'GET', headers: await spec.authHeaders(credential), signal }, `${label} 模型目录`);
            const models = spec.parseModels(payload);
            return models.length > 0 ? models : fallback;
          } catch {
            // 目录读不到时退回上次缓存，让模型仍然可选。
            return fallback;
          }
        },
        requestBody: (request_, model) => {
          const body = {
            model: model.id,
            stream: true,
            messages: toOpenAiMessages(request_),
          };
          if (Number.isFinite(request_.temperature)) body.temperature = request_.temperature;
          if (Number.isFinite(request_.maxTokens)) body.max_tokens = request_.maxTokens;
          if (Array.isArray(request_.stop) && request_.stop.length > 0) body.stop = request_.stop;

          if (Array.isArray(request_.tools) && request_.tools.length > 0) {
            body.tools = request_.tools.map((tool) => ({
              type: 'function',
              function: { name: tool.name, description: tool.description, parameters: tool.parameters },
            }));
            body.tool_choice = 'auto';
          }
          return body;
        },
        validate: () => {},
        streamIdleTimeoutMs: options.streamIdleTimeoutMs,
      });
    },
  };

  return adapter;
}
