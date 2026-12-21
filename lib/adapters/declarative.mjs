/**
 * 声明式签到与积分适配器：平台差异放在目录，流程统一处理。
 */

import { createHash } from 'node:crypto';

import { PlatformRequestError } from '../platforms/request-error.mjs';

/** 一次 HTTP 调用，把非 2xx 统一变成带 code 的错误。 */
async function request(url, init, label) {
  let response;
  try {
    response = await fetch(url, init);
  } catch (error) {
    throw new PlatformRequestError(`${label} 请求失败: ${error?.message ?? error}`, 'NETWORK');
  }

  const text = await response.text().catch(() => '');
  if (!response.ok) {
    throw new PlatformRequestError(`${label} 返回 ${response.status}: ${text.slice(0, 300)}`, `HTTP_${response.status}`, response.status);
  }

  try {
    return text === '' ? {} : JSON.parse(text);
  } catch {
    throw new PlatformRequestError(`${label} 返回的不是 JSON: ${text.slice(0, 200)}`, 'BAD_JSON');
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
   * 签到端点调用时解析，设置覆盖可以立即生效。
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

      // 平台可以自己实现整段领取（领取体要带 request_no / scene_codes /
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
  };

  return adapter;
}
