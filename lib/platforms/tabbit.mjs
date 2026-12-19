/**
 * Tabbit（妙用 / Tabbit 浏览器）的产品常量与私有协议实现。
 *
 * Tabbit 是 Chromium 套壳浏览器，AI 对话跑在它自己的后端上（web.tabbit.com 国内版 /
 * web.tabbit.ai 国际版）。这个协议有两个特点：
 *
 * 1. **每个请求都要签名**，而且签名覆盖请求体字节 —— 所以请求体只能序列化一次。
 * 2. **头部命名反直觉**（上游混淆的结果，以实际行为为准）：
 *    - `x-timestamp`  = 毫秒时间戳
 *    - `x-signature`  = 一个随机 UUID v4（不是签名值！）
 *    - `x-nonce`      = HMAC-SHA256(sign_key, "${timestamp}.${uuid}.${sha256(body)}") 的小写 hex
 *
 * 签名 key 由 `GET /chat/sign-key` 下发，可以随时换；上游返回 HTTP 499 时
 * 刷新一次 key 再重试。
 *
 * ── 对话协议（v3，2026-12 实测） ─────────────────────────────────────
 * Tabbit 的对话是「房间 + 订阅 + 提交」三段式，不是普通的单请求流：
 *
 * 1. `POST /panel/session`                建一条会话，返回 `{chat_session_id}`
 * 2. `POST /api/v3/chat/rooms/{id}/join`  订阅房间，响应是 SSE 长连接
 * 3. `POST /api/v3/chat/rooms/{id}/runs`  提交一轮，返回 `{run_id, status:"QUEUED"}`
 *
 * 真正的回答从第 2 步那条 SSE 连接上下来，事件名是 `run_queued` /
 * `assistant_message_delta` / `run_completed` 等；跑完后服务端自己断流。
 *
 * ── Pro 模型的 `unique-uuid` 标记位 ───────────────────────────────────
 * Tabbit 有一条「把 Tabbit 设为系统默认浏览器 → 解锁 Pro」的路径，
 * 实现方式是请求头里一个 UUID 的第 6 位标成 `1`。这个标记是**自证**：
 * 标 `1` 等于声称「我真的把 Tabbit 设成默认浏览器了」。
 *
 * 本插件**只在本机确实把 Tabbit 设成默认浏览器时**才标 `1`
 * （读 Windows 的 UserChoice 注册表核对），否则老实标 `0`，让上游按
 * 自己的规则拒绝。伪造这个标记等于冒充 Pro 用户，违反服务条款且有封号风险。
 *
 * 协议来源：L0NE-6/Tabbit-Daily（MIT）的签到实现，以及对 web.tabbit.com
 * 前端产物的实测（2026-12）。
 */

import { createHash, createHmac, randomUUID } from 'node:crypto';

import { ADAPTER_CONTEXT_WINDOW, ADAPTER_MAX_OUTPUT_TOKENS } from '../context-limits.mjs';

import {
  TABBIT_CLIENT_VERSION,
  buildTabbitCookie,
  invalidateTabbitLocalCache,
  parseCookieMap,
  tabbitIsDefaultBrowser,
} from './tabbit-local.mjs';

// 本地登录态与 cookie 工具住在 tabbit-local.mjs（那边不依赖本文件，避免循环依赖）。
export {
  TABBIT_CLIENT_VERSION,
  buildTabbitCookie,
  parseCookieMap,
  resolveTabbitLocal,
} from './tabbit-local.mjs';

/** 国内版。 */
export const TABBIT_CN_BASE = 'https://web.tabbit.com';

/** 国际版。 */
export const TABBIT_INTL_BASE = 'https://web.tabbit.ai';

/** 签名 key。 */
export const TABBIT_SIGN_KEY_PATH = '/chat/sign-key';

/** 签到状态（daily_sign_in + desktop_pet 两个场景）。 */
export const TABBIT_SIGN_IN_STATUS_PATH = '/api/commerce/activity/v1/sign-in/status?scene_codes=daily_sign_in&scene_codes=desktop_pet';

/** 领取签到。 */
export const TABBIT_SIGN_IN_PATH = '/api/commerce/activity/v1/sign-in';

/** 额度（用量百分比）。 */
export const TABBIT_USAGE_PATH = '/api/commerce/quota/v1/usage';

/** 模型目录。 */
export const TABBIT_MODELS_PATH = '/proxy/v1/model_config/models?a=0&scene=chat';

/** 建会话。 */
export const TABBIT_SESSION_CREATE_PATH = '/panel/session';

/** 删会话（收尾用，不给用户的侧栏留垃圾）。 */
export const TABBIT_SESSION_DELETE_PATH = '/proxy/v0/chat/sessions';

/** 客户端 id，进 `x-chrome-id-consistency-request` 头。 */
export const TABBIT_CLIENT_ID = '2dd8eb4c1ed9c344d173';

/**
 * 上下文窗口（保守下限）。
 *
 * 上游的模型目录**不公开**每个模型的上下文长度（只有展示名、倍率、权限类型），
 * 所以这个值由插件自己声明。
 *
 * 取 128K 的理由：目录里这 26 个模型（2026 年的旗舰/Flash 档）都至少支持
 * 128K，取更小的会白白浪费上下文，取更大的则可能把上游吃不下的内容送过去。
 * 声明偏小只是让 DSH 更早做上下文压缩，不会出错；声明偏大会直接被上游拒绝。
 *
 * DSH 切换模型时要用它算「还剩多少容量」，缺了会报
 * "no context capacity ... configure contextWindow"，所以这里必须给。
 * 与清言 / TeleAgent / 基类兜底共用同一组声明值（128K 窗口、8K 输出），
 * 扣掉 DSH 的 65536 headroom 后仍有 57344 的可用预算。
 */
export const TABBIT_CONTEXT_WINDOW = ADAPTER_CONTEXT_WINDOW;

/** 单次输出上限（同样由插件声明，上游自己也会再兜一层）。 */
export const TABBIT_MAX_OUTPUT_TOKENS = ADAPTER_MAX_OUTPUT_TOKENS;

export const TABBIT_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 '
  + '(KHTML, like Gecko) Chrome/149.0.0.0 Safari/537.36';

export const TABBIT_SEC_CH_UA = '"Tabbit Browser";v="149", "Chromium";v="149", "Not)A;Brand";v="24"';

/**
 * 模型目录的兜底表。
 *
 * 上游有目录接口，但读不到时（未登录、协议变了）至少让选择器里有东西。
 * 这里是 2026-12 实测的目录快照：26 个模型，含免费档与 Pro 档，
 * Pro 档能不能用由上游按 `unique-uuid` 判断。
 */
export const TABBIT_FALLBACK_MODELS = Object.freeze([
  { id: 'default', name: '默认', displayName: '默认', accessType: 'free_unlimited', multiplier: 0 },
  { id: 'mdl_324f4c12e6f096f7ea2e5782e8233e43', name: 'DeepSeek-V4.1-Flash-1214', displayName: 'DeepSeek-V4.1-Flash-1214', accessType: 'free_metered', multiplier: 0.1 },
  { id: 'mdl_c1bb812125914a0386de29ef69f5c593', name: 'Qwen4-Max', displayName: 'Qwen4-Max', accessType: 'premium_only', multiplier: 1 },
  { id: 'mdl_bff992108f7d9ed544e73cd72169b898', name: 'Kimi-K3.1-Pro', displayName: 'Kimi-K3.1-Pro', accessType: 'premium_only', multiplier: 1 },
  { id: 'mdl_7b696987cfdf4e65bbcfd2e912b48b74', name: 'GLM-5.4', displayName: 'GLM-5.4', accessType: 'free_metered', multiplier: 0.6 },
  { id: 'mdl_da8b3ea3f149404ebbd819ceba394cce', name: 'MiniMax-M4', displayName: 'MiniMax-M4', accessType: 'premium_only', multiplier: 0.4 },
  { id: 'mdl_99c64b059d9e4a9a538514f9d153c029', name: 'Kimi-K3', displayName: 'Kimi-K3', accessType: 'premium_only', multiplier: 1.5 },
  { id: 'mdl_a64a9d055d041751ca2453407b439ff7', name: 'Hy4', displayName: 'Hy4', accessType: 'free_metered', multiplier: 0.2 },
  { id: 'mdl_ccc66c01ae4b5f5882f27ca1a2b567ce', name: 'GLM-5.3-FlashX', displayName: 'GLM-5.3-FlashX', accessType: 'free_metered', multiplier: 0.1 },
  { id: 'mdl_f5fcf36e8ee4a6086b1ebb9e622d3c45', name: 'GLM-5.3-Flash', displayName: 'GLM-5.3-Flash', accessType: 'free_metered', multiplier: 0.1 },
  { id: 'mdl_a92f980d39b63c728ad1e3828c7be1c7', name: 'GLM-5.3', displayName: 'GLM-5.3', accessType: 'free_metered', multiplier: 0.6 },
  { id: 'mdl_98678189f99a031baa092c4d7f07588f', name: 'Qwen3.8-Max', displayName: 'Qwen3.8-Max', accessType: 'free_metered', multiplier: 0.9 },
  { id: 'mdl_58a03dcea0bdf910890456207949c9ed', name: 'MiMo-V2.6-Pro', displayName: 'MiMo-V2.6-Pro', accessType: 'free_metered', multiplier: 0.2 },
  { id: 'mdl_28b1b5368688386e97c7365e7e63dd8d', name: 'MiMo-V2.6-Flash', displayName: 'MiMo-V2.6-Flash', accessType: 'free_metered', multiplier: 0.1 },
  { id: 'mdl_1ccee5399268fee692b047f6717c1b23', name: 'Qwen3.7-Max', displayName: 'Qwen3.7-Max', accessType: 'free_metered', multiplier: 0.9 },
  { id: 'mdl_f969502fe94d016c7d438d3c035d9732', name: 'Kimi-K2.7-Code', displayName: 'Kimi-K2.7-Code', accessType: 'free_metered', multiplier: 0.5 },
  { id: 'mdl_ef63c1ec89d645cb436e1e665fcd8a7b', name: 'DeepSeek-V4-Pro', displayName: 'DeepSeek-V4-Pro', accessType: 'free_metered', multiplier: 0.6 },
  { id: 'mdl_53430060ebd2dfa13414e85fd19c46ca', name: 'LongCat-2.0', displayName: 'LongCat-2.0', accessType: 'free_metered', multiplier: 0.1 },
  { id: 'mdl_952b01117ce55e2c47dbc37c37c13ed4', name: 'Doubao-Seed-2.1-Pro', displayName: 'Doubao-Seed-2.1-Pro', accessType: 'free_metered', multiplier: 0.5 },
  { id: 'mdl_c32078515151c724a46687ed595b6b8a', name: 'Doubao-Seed-2.1-Turbo', displayName: 'Doubao-Seed-2.1-Turbo', accessType: 'free_metered', multiplier: 0.2 },
  { id: 'mdl_ef18ed2c9ec0bd933e5ccfdcd69ab779', name: 'MiniMax-M3', displayName: 'MiniMax-M3', accessType: 'free_metered', multiplier: 0.2 },
  { id: 'mdl_6e5fb059ac7addc1d802f0a58bb13957', name: 'Kimi-K2.6', displayName: 'Kimi-K2.6', accessType: 'free_metered', multiplier: 0.5 },
  { id: 'mdl_c99cb95073952b8e0c5841ff919b1a1e', name: 'Qwen3.5-Plus', displayName: 'Qwen3.5-Plus', accessType: 'free_metered', multiplier: 0.1 },
  { id: 'mdl_c4e0fd5cbfdcc28702936080199a2253', name: 'GLM-5.1', displayName: 'GLM-5.1', accessType: 'free_metered', multiplier: 0.4 },
  { id: 'mdl_1e623b0e35d8336ab54a3e4548429122', name: 'GLM-5.2', displayName: 'GLM-5.2', accessType: 'free_metered', multiplier: 0.6 },
  { id: 'mdl_9ac84c491683d9293a8d5399168c8b64', name: 'GLM-5V-Turbo', displayName: 'GLM-5V-Turbo', accessType: 'free_metered', multiplier: 0.4 },
]);

/* ------------------------------------------------------------------ 签名 */

/**
 * 签名头。
 *
 * @param {string} signKey 上游下发的签名 key
 * @param {string|Buffer} body **实际发出的请求体字节**；GET 传空串
 * @param {{now?: number, requestUuid?: string}} [options]
 */
export function tabbitSignatureHeaders(signKey, body, options = {}) {
  const timestamp = String(options.now ?? Date.now());
  const uuid = options.requestUuid ?? randomUUID();
  const bytes = Buffer.isBuffer(body) ? body : Buffer.from(String(body ?? ''), 'utf8');
  const bodyHash = createHash('sha256').update(bytes).digest('hex');
  const message = `${timestamp}.${uuid}.${bodyHash}`;
  const nonce = createHmac('sha256', String(signKey)).update(message, 'utf8').digest('hex');
  return {
    'x-timestamp': timestamp,
    'x-signature': uuid,
    'x-nonce': nonce,
  };
}

/**
 * 生成 `unique-uuid`。
 *
 * 第 6 位是「默认浏览器」标记位：只有本机确实把 Tabbit 设成默认浏览器时才标 1。
 * 其余位里嵌了当前秒级时间戳，用来防重放。
 */
export function tabbitUniqueUuid(isDefaultBrowser, options = {}) {
  const hex = '0123456789abcdef';
  const others = '023456789abcdef';
  const seconds = Math.floor((options.now ?? Date.now()) / 1000);
  const stamp = seconds.toString(16).padStart(8, '0').slice(-8);
  const positions = [2, 7, 11, 14, 18, 21, 25, 28];
  const random = options.random ?? Math.random;
  let out = '';
  for (let index = 0; index < 32; index += 1) {
    if (index === 5) {
      out += isDefaultBrowser === true ? '1' : others[Math.floor(random() * others.length)];
    } else if (positions.includes(index)) {
      out += stamp[positions.indexOf(index)];
    } else {
      out += hex[Math.floor(random() * 16)];
    }
  }
  return [
    out.slice(0, 8),
    out.slice(8, 12),
    out.slice(12, 16),
    out.slice(16, 20),
    out.slice(20, 32),
  ].join('-');
}

/** 由账号 id 派生的稳定设备 id。 */
export function tabbitDeviceId(uid) {
  const digest = createHash('sha256').update(`tabbit-device:${uid}`).digest().subarray(0, 16);
  const bytes = Buffer.from(digest);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20, 32),
  ].join('-');
}

/**
 * 订阅房间时用的设备指纹。
 *
 * 上游只要一个稳定的 64 位十六进制串，用账号 id 派生即可 ——
 * 同一个人、同一个插件，永远是同一个值。
 */
export function tabbitDeviceIdHash(uid) {
  return createHash('sha256').update(`tabbit-device-hash:${uid}`).digest('hex');
}

/** Chrome 的账号一致性头。 */
export function tabbitChromeConsistency(uid) {
  return [
    'version=1',
    `client_id=${TABBIT_CLIENT_ID}`,
    `device_id=${tabbitDeviceId(uid)}`,
    `sync_account_id=${uid}`,
    'signin_mode=all_accounts',
    'signout_mode=show_confirmation',
  ].join(',');
}

/**
 * 基础请求头（不含签名）。
 *
 * @param {{uid: string, version?: string, isDefaultBrowser?: boolean, referer?: string}} options
 */
export function tabbitBaseHeaders({ uid, version = TABBIT_CLIENT_VERSION, isDefaultBrowser = false, referer = '/' } = {}) {
  return {
    'User-Agent': TABBIT_USER_AGENT,
    'sec-ch-ua': TABBIT_SEC_CH_UA,
    'sec-ch-ua-platform': '"Windows"',
    'sec-ch-ua-mobile': '?0',
    'x-chrome-id-consistency-request': tabbitChromeConsistency(uid),
    referer: TABBIT_CN_BASE + referer,
    Origin: TABBIT_CN_BASE,
    'x-req-ctx': Buffer.from(version, 'utf8').toString('base64'),
    'unique-uuid': tabbitUniqueUuid(isDefaultBrowser),
  };
}

/**
 * 组装完整请求头：基础头 + Cookie + 鉴权。
 *
 * @param {{token: string, userId?: string, cookie?: string, isDefaultBrowser?: boolean, clientVersion?: string, referer?: string}} credential
 */
export function tabbitHeaders(credential) {
  // 凭据有两种形状：链给的是 {token, extra:{…}}，平台内部用的是扁平的 {token, userId, …}。
  // 这里两种都认，user_id 掉了会直接导致上游认不出账号。
  const extra = credential?.extra ?? {};
  const token = credential?.token ?? '';
  const userId = credential?.userId ?? extra.userId ?? extra.uid ?? '';
  const cookie = credential?.cookie ?? extra.cookie;
  const isDefault = credential?.isDefaultBrowser ?? extra.isDefaultBrowser;
  return {
    ...tabbitBaseHeaders({
      uid: userId,
      version: credential?.clientVersion ?? extra.clientVersion ?? TABBIT_CLIENT_VERSION,
      isDefaultBrowser: isDefault === true,
      referer: credential?.referer ?? '/',
    }),
    cookie: cookie !== undefined && cookie !== '' ? cookie : buildTabbitCookie({ token, userId }),
    authorization: `Bearer ${token}`,
    accept: 'application/json',
    'content-type': 'application/json',
  };
}

/** 把凭据统一成扁平形状，平台内部一律用这个。 */
export function flatTabbitCredential(credential) {
  const extra = credential?.extra ?? {};
  return {
    token: credential?.token ?? '',
    userId: credential?.userId ?? extra.userId ?? extra.uid ?? '',
    cookie: credential?.cookie ?? extra.cookie,
    isDefaultBrowser: credential?.isDefaultBrowser ?? extra.isDefaultBrowser,
    clientVersion: credential?.clientVersion ?? extra.clientVersion,
  };
}

/* ------------------------------------------------------------------ 凭据 */

/**
 * 解析用户粘贴的登录材料。
 *
 * 接受：
 * 1. 整串 cookie：`token=<JWT>; user_id=<UID>`
 * 2. `token|user_id` 两段
 * 3. 裸 JWT
 */
export function parseTabbitGrant(raw) {
  const text = String(raw ?? '').trim();
  if (text === '') return undefined;

  // 从 "Cookie: xxx" 这种整段粘贴里把 cookie 抠出来。
  const marker = text.toLowerCase().indexOf('cookie:');
  const body = marker >= 0 ? text.slice(marker + 7).trim() : text;

  const map = parseCookieMap(body.split(/\r?\n/)[0]);
  if (typeof map.token === 'string' && map.token !== '') {
    return {
      token: map.token,
      userId: typeof map.user_id === 'string' ? map.user_id : '',
      cookie: buildTabbitCookie({ token: map.token, userId: map.user_id ?? '', raw: body }),
    };
  }

  if (body.includes('|')) {
    const parts = body.split('|').map((part) => part.trim());
    const token = parts[0] ?? '';
    const userId = parts[1] ?? '';
    if (looksLikeTabbitToken(token)) {
      return { token, userId, cookie: buildTabbitCookie({ token, userId }) };
    }
  }

  if (looksLikeTabbitToken(body)) {
    return { token: body, userId: '', cookie: buildTabbitCookie({ token: body, userId: '' }) };
  }
  throw new Error('认不出 Tabbit 登录态：应为整串 cookie（token=…; user_id=…）或 token|user_id');
}

/** Tabbit 的登录态是 HttpOnly 的 JWT。 */
export function looksLikeTabbitToken(value) {
  if (typeof value !== 'string' || value.length < 40) return false;
  const parts = value.split('.');
  return parts.length === 3 && parts.every((part) => typeof part === 'string' && part.length > 0);
}

/**
 * 从任意文本里找 Tabbit 登录态（给「文本文件」兜底路径用）。
 *
 * 只认 `token=<JWT>` 或 `token|<JWT>|<uid>` 这种明确形状。
 */
export function extractTabbitLocal(text) {
  if (typeof text !== 'string' || text === '') return undefined;
  const cookieMatch = /token\s*=\s*([A-Za-z0-9._-]{40,})/.exec(text);
  if (cookieMatch !== null) {
    const uidMatch = /user_id\s*=\s*([A-Za-z0-9._-]{4,})/.exec(text);
    const token = cookieMatch[1];
    const userId = uidMatch === null ? '' : uidMatch[1];
    return { token, extra: { userId, cookie: buildTabbitCookie({ token, userId, raw: text }) } };
  }
  const pipeMatch = /(eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})\|([A-Za-z0-9._-]{4,})/.exec(text);
  if (pipeMatch !== null) {
    const token = pipeMatch[1];
    const userId = pipeMatch[2];
    return { token, extra: { userId, cookie: buildTabbitCookie({ token, userId }) } };
  }
  return undefined;
}

/* ------------------------------------------------------------------ 请求 */

/**
 * 取签名 key。
 *
 * @param {{base: string, credential: object, signal?: AbortSignal}} options
 * @returns {Promise<string>}
 */
export async function fetchTabbitSignKey({ base, credential, signal }) {
  const headers = { ...tabbitHeaders(credential), accept: 'text/plain' };
  // 这个端点只要文本，别带 content-type。
  delete headers['content-type'];
  const response = await fetch(`${base}${TABBIT_SIGN_KEY_PATH}`, {
    method: 'GET',
    headers,
    signal: signal ?? AbortSignal.timeout(20_000),
  });
  const text = (await response.text().catch(() => '')).trim();
  if (response.status === 401 || response.status === 403) {
    throw new Error('Tabbit 登录态已失效，请在插件面板里重新登录');
  }
  if (!response.ok) throw new Error(`Tabbit 签名 key 获取失败（HTTP ${response.status}）`);
  if (text === '' || text.length > 512 || /[<>{}\r\n"']/.test(text)) {
    throw new Error('Tabbit 签名 key 格式不对');
  }
  return text;
}

/**
 * 带签名的请求。
 *
 * 上游换 key 时会回 HTTP 499：这时刷新一次 key 重试。
 * 登录态失效（401）时先丢掉本机缓存再重试一次 —— 缓存可能存的是旧 token。
 */
export async function tabbitRequest(url, init = {}, label = 'Tabbit', context = {}) {
  const credential = context.credential ?? init.credential;
  const signal = init.signal ?? context.signal;
  const base = new URL(url).origin;
  // 签名必须覆盖**实际发出的那串字节**：请求体统一先序列化成字符串再发。
  const body = typeof init.body === 'string' ? init.body : init.body === undefined ? '' : JSON.stringify(init.body);
  const requestInit = { ...init, body: init.body === undefined ? undefined : body };

  const send = async (signKey) => {
    const headers = {
      ...init.headers,
      ...tabbitSignatureHeaders(signKey, body),
      'trace-id': randomUUID(),
    };
    return fetch(url, { ...requestInit, headers, signal: signal ?? AbortSignal.timeout(60_000) });
  };

  let signKey = await signKeyOf(base, credential, signal);
  let response = await send(signKey);
  if (response.status === 499) {
    // 上游换了 key：丢掉缓存重取一次。
    invalidateSignKey(base);
    signKey = await signKeyOf(base, credential, signal, true);
    response = await send(signKey);
  }

  if (response.status === 401) {
    // 登录态可能只是缓存过期：清掉缓存再试一次。
    await invalidateTabbitLocalCache();
    const refreshed = await refreshCredential(credential);
    if (refreshed !== undefined) {
      const retryKey = await signKeyOf(base, refreshed, signal, true);
      const retry = await send(retryKey);
      return readTabbitResponse(retry, label);
    }
  }

  return readTabbitResponse(response, label);
}

/** 读响应并归一化错误。 */
async function readTabbitResponse(response, label) {
  const text = await response.text().catch(() => '');
  if (response.status === 401 || response.status === 403) {
    throw new Error('Tabbit 登录态已失效，请在插件面板里重新登录');
  }
  if (!response.ok) {
    throw new Error(`${label} 返回 ${response.status}${text === '' ? '' : `: ${text.slice(0, 300)}`}`);
  }
  if (text === '') return {};
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/** 重新从本机取一次登录态（缓存过期时用）。 */
async function refreshCredential(credential) {
  try {
    const { resolveTabbitLocal } = await import('./tabbit-local.mjs');
    const resolved = await resolveTabbitLocal();
    if (resolved === undefined) return undefined;
    return flatTabbitCredential(resolved);
  } catch {
    return undefined;
  }
}

/**
 * 只取签名头（对话适配器用）：拿到 key 并算好三个头。
 *
 * @param {{base: string, credential: object, body: string|Buffer, signal?: AbortSignal}} options
 */
export async function tabbitSignedHeaders({ base, credential, body, signal }) {
  const key = await signKeyOf(base, credential, signal);
  return tabbitSignatureHeaders(key, body);
}

/* 签名 key 缓存：按站点 + 账号分开存。 */
const signKeyCache = new Map();

async function signKeyOf(base, credential, signal, refresh = false) {
  const id = `${base}|${String(credential?.token ?? '').slice(0, 24)}`;
  if (!refresh && signKeyCache.has(id)) return signKeyCache.get(id);
  const key = await fetchTabbitSignKey({ base, credential, signal });
  signKeyCache.set(id, key);
  return key;
}

function invalidateSignKey(base) {
  for (const key of [...signKeyCache.keys()]) {
    if (key.startsWith(`${base}|`)) signKeyCache.delete(key);
  }
}

/* ------------------------------------------------------------ 会话与房间 */

/** 订阅房间的地址。 */
export function tabbitJoinUrl(base, sessionId) {
  return `${base}/api/v3/chat/rooms/${encodeURIComponent(sessionId)}/join`;
}

/** 提交一轮的地址。 */
export function tabbitRunsUrl(base, sessionId) {
  return `${base}/api/v3/chat/rooms/${encodeURIComponent(sessionId)}/runs`;
}

/** 删会话的地址。 */
export function tabbitDeleteUrl(base, sessionId) {
  return `${base}${TABBIT_SESSION_DELETE_PATH}/${encodeURIComponent(sessionId)}`;
}

/**
 * 建一条会话。
 *
 * 上游的会话 id 是客户端拿到的 UUID；这里直接向 `/panel/session` 要一条新的。
 *
 * @returns {Promise<string>} 会话 id
 */
export async function createTabbitSession(credential, signal) {
  const flat = flatTabbitCredential(credential);
  const base = TABBIT_CN_BASE;
  const key = await signKeyOf(base, flat, signal, true);
  const headers = { ...tabbitHeaders(flat), ...tabbitSignatureHeaders(key, ''), 'trace-id': randomUUID() };
  const response = await fetch(`${base}${TABBIT_SESSION_CREATE_PATH}`, {
    method: 'POST',
    headers,
    signal: signal ?? AbortSignal.timeout(30_000),
  });
  const text = await response.text().catch(() => '');
  if (response.status === 401 || response.status === 403) {
    throw new Error('Tabbit 登录态已失效，请在插件面板里重新登录');
  }
  if (!response.ok) {
    throw new Error(`Tabbit 会话创建失败（HTTP ${response.status}）${text === '' ? '' : `: ${text.slice(0, 200)}`}`);
  }
  let sessionId = '';
  try {
    const parsed = JSON.parse(text);
    sessionId = parsed?.chat_session_id ?? parsed?.session_id ?? parsed?.id ?? '';
  } catch {
    sessionId = '';
  }
  if (typeof sessionId !== 'string' || sessionId === '') {
    throw new Error('Tabbit 会话创建失败：上游没有返回会话 id');
  }
  return sessionId;
}

/** 删掉用完的会话，别在用户侧栏里留垃圾。 */
export async function deleteTabbitSession(credential, sessionId, signal) {
  if (typeof sessionId !== 'string' || sessionId === '') return;
  const flat = flatTabbitCredential(credential);
  const base = TABBIT_CN_BASE;
  try {
    const key = await signKeyOf(base, flat, signal);
    const headers = { ...tabbitHeaders(flat), ...tabbitSignatureHeaders(key, '') };
    await fetch(tabbitDeleteUrl(base, sessionId), {
      method: 'DELETE',
      headers,
      signal: signal ?? AbortSignal.timeout(20_000),
    });
  } catch {
    // 删不掉不影响主流程。
  }
}

/** 订阅房间的请求体。 */
export function buildTabbitJoinBody({ pageInstanceId, deviceIdHash, lastEventId = null }) {
  return {
    page_instance_id: pageInstanceId,
    device_id_hash: deviceIdHash,
    surface: 'session',
    audit_reply_policy: 'reply_v1',
    supports_run_retry: true,
    last_event_id: lastEventId,
  };
}

/** 提交一轮的请求体。 */
export function buildTabbitRunBody({
  content,
  model,
  clientRunId,
  clientMessageId,
  parentMessageId = null,
  htmlContent,
  thinking,
}) {
  const inputPayload = {
    task_name: 'chat',
    content,
    parent_message_id: parentMessageId,
    selected_model: model,
    references: [],
    metadatas: { html_content: htmlContent ?? `<p>${escapeHtml(content)}</p>` },
    page_info_list: [],
    is_mobile: false,
    agent_mode: false,
  };
  if (typeof thinking === 'string' && thinking !== '') inputPayload.thinking = thinking;
  return {
    client_run_id: clientRunId,
    client_message_id: clientMessageId,
    agent_plan_mode_enabled: true,
    supports_user_input_cards: true,
    input_payload: inputPayload,
  };
}

/** 正文里的 HTML 转义（上游的 html_content 字段是渲染用的）。 */
export function escapeHtml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/* ------------------------------------------------------ 平台目录用的钩子 */

/** 平台目录用的鉴权头。 */
export function tabbitSpecHeaders(credential) {
  const extra = credential?.extra ?? {};
  return tabbitHeaders({
    token: credential?.token ?? '',
    userId: extra.userId ?? extra.uid ?? '',
    cookie: extra.cookie,
    // 没带这个标记时，按本机实际情况判断（只查一次）。
    isDefaultBrowser: extra.isDefaultBrowser === undefined ? tabbitIsDefaultBrowser() : extra.isDefaultBrowser === true,
    clientVersion: extra.clientVersion,
  });
}

/**
 * 当前已用百分比。
 *
 * 上游给的是**已用**百分比，而领取请求要把它原样回传（上游会校验这个数对不对）。
 */
export async function fetchTabbitUsagePercentage(credential, signal) {
  const extra = credential?.extra ?? {};
  const userId = extra.userId ?? extra.uid ?? '';
  const query = new URLSearchParams({ user_id: userId, timezone: 'Asia/Shanghai' });
  const payload = await tabbitRequest(
    `${TABBIT_CN_BASE}${TABBIT_USAGE_PATH}?${query.toString()}`,
    { method: 'GET', headers: tabbitSpecHeaders(credential) },
    'Tabbit 额度查询',
    { credential, signal },
  );
  const data = isRecord(payload?.data) ? payload.data : isRecord(payload) ? payload : {};
  const raw = data.usage_percentage ?? data.usage;
  const parsed = looseNumber(raw);
  const used = parsed === undefined ? 0 : Math.min(100, Math.max(0, parsed));
  return `${used.toFixed(2)}%`;
}

/** 签到状态：只读。 */
export async function resolveTabbitCheckinStatus(credential, signal) {
  const payload = await tabbitRequest(
    `${TABBIT_CN_BASE}${TABBIT_SIGN_IN_STATUS_PATH}`,
    { method: 'GET', headers: tabbitSpecHeaders(credential) },
    'Tabbit 签到状态',
    { credential, signal },
  );
  return parseTabbitCheckinStatus(payload);
}

/** 领取签到：请求体要带 request_no / scene_codes / usage_percentage。 */
export async function claimTabbitCheckin(credential, signal) {
  const usagePercentage = await fetchTabbitUsagePercentage(credential, signal);
  const body = {
    request_no: randomUUID(),
    scene_codes: ['daily_sign_in'],
    usage_percentage: usagePercentage,
  };
  const payload = await tabbitRequest(
    `${TABBIT_CN_BASE}${TABBIT_SIGN_IN_PATH}`,
    {
      method: 'POST',
      headers: tabbitSpecHeaders(credential),
      body: JSON.stringify(body),
    },
    'Tabbit 签到领取',
    { credential, signal },
  );
  return parseTabbitClaim(payload);
}

/** 额度：对外呈现的是**剩余**额度百分比。 */
export async function resolveTabbitUsage(credential, signal) {
  const usagePercentage = await fetchTabbitUsagePercentage(credential, signal);
  const consumed = looseNumber(usagePercentage) ?? 0;
  return {
    total: Math.round((100 - consumed) * 100) / 100,
    consumed: Math.round(consumed * 100) / 100,
    limit: 100,
    unit: 'percent',
  };
}

/**
 * 上游房间事件 → 标准 SSE 帧。
 *
 * 上游的事件名比较杂（快照、排队、工具、分片…），这里只留 DSH 关心的三种：
 * 思考过程（thinking）、正文增量（message_chunk）、本轮结束（done）。
 */
export function normalizeTabbitEvent(event) {
  const name = event?.event ?? '';
  const payload = safeJsonObject(event?.data);
  const body = isRecord(payload?.payload) ? payload.payload : {};

  if (name === 'assistant_message_delta') {
    const text = textOf(body.delta) || textOf(body.chunk_payload?.content);
    if (text === '') return undefined;
    return sseFrame('message_chunk', { content: text });
  }
  if (name === 'event_message_chunk') {
    if (body.chunk_type !== 'thinking') return undefined;
    const text = textOf(body.chunk_payload?.reasoning_content);
    if (text === '') return undefined;
    return sseFrame('thinking', { content: text });
  }
  if (name === 'run_completed') {
    return sseFrame('done', { status: textOf(body.status) || 'COMPLETED' });
  }
  if (name === 'run_failed' || name === 'run_error' || name === 'error') {
    const detail = textOf(body.message)
      || textOf(body.error)
      || textOf(payload?.detail?.message)
      || 'Tabbit 本轮执行失败';
    return sseFrame('error', { message: detail });
  }
  return undefined;
}

/** 拼一帧标准 SSE。 */
function sseFrame(event, data) {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

function textOf(value) {
  return typeof value === 'string' ? value : '';
}

function safeJsonObject(text) {
  if (typeof text !== 'string' || text === '') return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/* ------------------------------------------------------------------ 解析 */

/**
 * 签到状态。
 *
 * 响应形如 `{ results: [{ scene_code:"daily_sign_in", activity_open:true, signed_today:false }] }`。
 */
export function parseTabbitCheckinStatus(payload) {
  const entry = findSceneEntry(payload, 'daily_sign_in');
  if (entry === undefined) {
    return { enabled: false, checkedIn: false, credits: 0, message: '上游没有返回 daily_sign_in 场景' };
  }
  const activityOpen = looseBoolean(entry.activity_open) ?? true;
  const signedToday = looseBoolean(entry.signed_today) === true;
  return {
    enabled: activityOpen,
    checkedIn: signedToday,
    credits: 0,
    streakDays: looseNumber(entry.total_claim_days) ?? 0,
    rewardText: typeof entry.usage_reward_result === 'string' ? entry.usage_reward_result : '',
    message: activityOpen ? (signedToday ? '今日已签到' : '今日尚未签到') : '今日签到活动未开启',
  };
}

/**
 * 领取结果。
 *
 * `sign_in_result` 才是结论：success / already_signed / 其它。
 */
export function parseTabbitClaim(payload) {
  const entry = findSceneEntry(payload, 'daily_sign_in');
  if (entry === undefined) {
    return { claimed: false, code: -1, message: '上游没有返回 daily_sign_in 场景' };
  }
  const result = String(entry.sign_in_result ?? '').trim();
  const rawReward = String(entry.usage_reward_result ?? '').trim();
  const reward = rawReward.toLowerCase() === 'skipped' ? '' : rawReward;
  if (result === 'success') {
    return { claimed: true, code: 0, message: '签到成功', credit: parsePercent(reward), reward };
  }
  if (result === 'already_signed') {
    return { claimed: false, already: true, code: 0, message: '今日已签到', reward: '' };
  }
  if (result === '') {
    return { claimed: false, code: -1, message: '上游没有给出明确的签到结论' };
  }
  return { claimed: false, code: -1, message: `签到未成功: ${result}` };
}

/**
 * 额度（用量百分比）。
 *
 * 上游给的是 `usage_percentage`（已用百分比），插件对外呈现的是**剩余**额度。
 */
export function parseTabbitUsage(payload) {
  const data = isRecord(payload?.data) ? payload.data : isRecord(payload) ? payload : {};
  const raw = data.usage_percentage ?? data.usage;
  const used = looseNumber(raw);
  if (used === undefined) return { total: undefined, consumed: undefined, limit: 100, unavailable: true };
  const consumed = Math.min(100, Math.max(0, used));
  const remaining = Math.round((100 - consumed) * 100) / 100;
  return { total: remaining, consumed: Math.round(consumed * 100) / 100, limit: 100 };
}

/** 从结果数组里找某个场景。 */
export function findSceneEntry(payload, sceneCode) {
  const results = Array.isArray(payload?.results) ? payload.results : [];
  for (const entry of results) {
    if (isRecord(entry) && entry.scene_code === sceneCode) return entry;
  }
  return undefined;
}

/**
 * 模型目录。
 *
 * 上游的 `model_key` 是稳定 id（`mdl_…`），`display_name` 是给人看的名字；
 * **发消息时用的是 display_name**（实测：选 DeepSeek-V4.1-Flash-1214 时
 * 请求体里 `selected_model` 就是这个显示名，不是 model_key）。
 *
 * 所以 id 用 model_key（稳定、好记），另外把 display_name 带出来给请求体用。
 */
export function parseTabbitModels(payload) {
  const data = isRecord(payload?.data) ? payload.data : isRecord(payload) ? payload : {};
  const rows = Array.isArray(data.models) ? data.models : Array.isArray(payload?.models) ? payload.models : [];
  const models = [];
  for (const row of rows) {
    if (!isRecord(row)) continue;
    const key = firstString(row.model_key, row.model_id, row.id);
    if (key === undefined) continue;
    const displayName = firstString(row.display_name, row.name, row.label) ?? key;
    const model = { id: key, name: displayName, displayName };
    const accessType = firstString(row.model_access_type, row.access_type);
    if (accessType !== undefined) model.accessType = accessType;
    const multiplier = looseNumber(row.display_multiplier ?? row.multiplier);
    if (multiplier !== undefined) model.creditMultiplier = multiplier;
    const description = firstString(row.description, row.desc);
    if (description !== undefined) model.description = description;
    models.push(tabbitModelContext(model));
  }
  return models;
}

/**
 * 给模型补上上下文窗口与输出上限。
 *
 * 上游哪天开始给这两个字段，就以上游的为准；没给就用保守默认值。
 */
export function tabbitModelContext(model) {
  const contextWindow = Number.isFinite(model?.contextWindow) ? model.contextWindow : TABBIT_CONTEXT_WINDOW;
  const maxTokens = Number.isFinite(model?.maxTokens) ? model.maxTokens : TABBIT_MAX_OUTPUT_TOKENS;
  return { ...model, contextWindow, maxTokens };
}

function firstString(...values) {
  for (const value of values) {
    if (typeof value === 'string' && value.trim() !== '') return value.trim();
  }
  return undefined;
}

function parsePercent(text) {
  const parsed = looseNumber(String(text ?? '').replace('%', ''));
  return parsed === undefined ? 0 : parsed;
}

export function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function looseNumber(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim().replace('%', '');
  if (trimmed === '') return undefined;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : undefined;
}

export function looseBoolean(value) {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value === 1 ? true : value === 0 ? false : undefined;
  if (typeof value === 'string') {
    const text = value.trim().toLowerCase();
    if (text === 'true' || text === '1') return true;
    if (text === 'false' || text === '0') return false;
  }
  return undefined;
}
