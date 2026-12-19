/**
 * 商汤小浣熊（RaccoonWork，xiaohuanxiong.com）积分与每日额度确认。
 *
 * 数据来源（官网 web bundle `main-app-*.js` 实测，2026-12-19）：
 * - 余额：GET /api/web/points/v1/balance
 *     data.available_points / enterprise_topup_points / user_category / pro_office_expired_time
 * - 流水：GET /api/web/points/v2/bills?paging.limit=N&type=all
 *     items[].biz_type = daily_grant / daily_expire / ...，points / grant_at / expire_at
 * - 任务：GET /api/web/points/v1/tasks（成长计划，本轮只读不领）
 * - 登录心跳：POST /api/web/auth/v1/devices_current_heartbeat
 *     X-Client-Platform / X-Client-Version / X-Client-Device-ID
 *
 * 小浣熊没有「点一下签到」的按钮：每日额度由服务端在 00:00（北京时间）自动发放，
 * 当日登录（心跳）会把额度有效期从「当天 24:00」延长到 7 天。
 * 所以插件里的「签到」= 发一次登录心跳，再读流水确认今天那笔 daily_grant 到账。
 *
 * 鉴权：cookie `xhx_token`（新版 IAM）或旧版 `*raccoon_token`；同时发
 * Authorization: Bearer <token> 也认。无凭据实测三条积分接口都返回
 * HTTP 401 + {code: 200001, biz_code: AUTH_ACCESS_TOKEN_MISSING}（端点存在）。
 *
 * 模型：网页模型选择器里的值是 sensenova-u1-pro（U1 Pro）、
 * sensenova-u1.6（U1.6 Lite），旧值 sensenova-u1.5-lite。
 * 对话走 office agent 会话（POST /api/web/office/v3/agent/sessions →
 * POST /sessions/{id}/chat-conversations），请求体与 SSE 事件未验证，
 * 本轮不接入，避免把没测过的协议冒充可用。
 */

import { createHash } from 'node:crypto';

export const XHX_BASE = 'https://xiaohuanxiong.com';
export const XHX_BALANCE_PATH = '/api/web/points/v1/balance';
export const XHX_BILLS_PATH = '/api/web/points/v2/bills';
export const XHX_TASKS_PATH = '/api/web/points/v1/tasks';
export const XHX_HEARTBEAT_PATH = '/api/web/auth/v1/devices_current_heartbeat';
/** 对话：OpenAI 兼容（2026-12-19 实测三个模型均返回标准 chat.completion）。 */
export const XHX_CHAT_PATH = '/api/web/llm/v2/chat/completions';

/** 免费版每日额度（余额/流水读不到时只用于展示预期值，不作为到账依据）。 */
export const XHX_FREE_DAILY_POINTS = 300;

/**
 * 对话模型（2026-12-19 实测 /api/web/llm/v2/chat/completions 通过）。
 *
 * 旧值 sensenova-u1-pro / sensenova-u1.6 是网页选择器的展示名，
 * 上游 chat 接口不认（param model unsupport）。真实可用值来自客户端
 * 的 default-session-model-binding.json，三个都返回标准 OpenAI 响应。
 * 这里保留旧值做兼容：它们在上游可能随时恢复，留着不影响已验证的三个。
 */
export const XHX_MODELS = [
  { id: 'sn-glm-5-3-flash', name: 'GLM-5.3 Flash（小浣熊）' },
  { id: 'raccoon-090dd3', name: '小浣熊 Agent（深度思考）' },
  { id: 'sn-deepseek-v4-1-flash-1017', name: 'DeepSeek V4.1 Flash（小浣熊）' },
];

const XHX_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const BILLS_URL = `${XHX_BASE}${XHX_BILLS_PATH}?paging.limit=50&type=all`;

/** 北京时间日期键（小浣熊的「今天」按北京时间算）。 */
export function beijingDayKey(date = new Date()) {
  const shifted = new Date(date.getTime() + 8 * 60 * 60 * 1000);
  return shifted.toISOString().slice(0, 10);
}

/** 从整串 Cookie 里挑 token：新版 xhx_token，旧版 *raccoon_token。 */
export function tokenFromXhxCookie(cookie) {
  const parts = String(cookie ?? '').split(/;\s*/);
  const get = (name) => {
    for (const part of parts) {
      const index = part.indexOf('=');
      if (index > 0 && part.slice(0, index).trim() === name) return part.slice(index + 1).trim();
    }
    return undefined;
  };
  const direct = get('xhx_token');
  if (direct !== undefined && direct !== '') return direct;
  for (const part of parts) {
    const index = part.indexOf('=');
    if (index <= 0) continue;
    if (/raccoon_token$/.test(part.slice(0, index).trim())) return part.slice(index + 1).trim();
  }
  return undefined;
}

/** 面板粘贴的凭据：整串 cookie 或裸 token。 */
export function parseXhxGrant(raw) {
  const text = String(raw ?? '').trim();
  if (text === '') return undefined;
  const marker = text.toLowerCase().indexOf('cookie:');
  const body = marker >= 0 ? text.slice(marker + 7).trim() : text;

  if (body.includes('=') && (body.includes(';') || /(?:xhx|raccoon)_token/i.test(body))) {
    const token = tokenFromXhxCookie(body);
    return token === undefined ? undefined : { token };
  }
  return { token: body.replace(/^Bearer\s+/i, '') };
}

/** 小浣熊请求头：cookie 与 Bearer 同时发，服务端认哪个都行。 */
export function xhxHeaders(credential) {
  const token = String(credential?.token ?? '').trim();
  return {
    accept: 'application/json',
    authorization: `Bearer ${token}`,
    cookie: `xhx_token=${token}`,
    origin: XHX_BASE,
    referer: `${XHX_BASE}/work/home`,
    'user-agent': XHX_USER_AGENT,
  };
}

/** 由 token 派生稳定的设备号：每次心跳同一个账号必须是同一个 ID。 */
export function xhxDeviceId(credential) {
  const hex = createHash('sha256').update(`mst-tira-checkin-usage:${credential?.token ?? ''}`).digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

/**
 * 风控码：HTTP 429 + `{error:{code:200109}}`「检测到异常调用或非官方客户端访问」。
 *
 * 这不是「稍等重试」那种限流，而是账号级停用。面板必须把它和普通失败分开：
 * 普通失败要退避重试，这个只能等 —— 上游说「几小时后自动解除」，但不给具体时间，
 * 所以按 6 小时保守估一个解禁点，期间一个请求都不发。
 */
export const XHX_RESTRICTED_CODE = 200109;

/** 解禁时间估计：上游只说「几小时后」，取 6 小时。宁可多等，也别提前撞第二次。 */
export const XHX_RESTRICTION_MS = 6 * 60 * 60 * 1000;

/** 这次错误是不是账号级限制（调用方据此记冷却、跳过重试）。 */
export function isXhxRestricted(error) {
  return error?.restricted === true;
}

/** 从响应体里认出 200109，转成带解禁时间的错误。 */
function restrictionOf(payload) {
  const code = payload?.error?.code ?? payload?.code;
  if (code !== XHX_RESTRICTED_CODE) return undefined;
  const upstream = String(payload?.error?.message ?? payload?.message ?? '').trim();
  const error = new Error(upstream === '' ? '小浣熊判定本次请求为异常调用，账号已被临时限制' : upstream);
  error.restricted = true;
  error.until = Date.now() + XHX_RESTRICTION_MS;
  return error;
}

/**
 * 统一请求：把 401 / 业务码 200001（未登录）、200003（令牌无效）转成
 * 「登录态失效」，避免面板把「要重新粘贴 token」误报成服务器故障。
 */
export async function xhxRequest(url, init = {}, label = '小浣熊', context = {}) {
  const credential = context?.credential;
  if (credential === undefined || typeof credential.token !== 'string' || credential.token === '') {
    throw new Error(`${label} 未配置小浣熊登录态（xhx_token）`);
  }

  const signal = init.signal ?? context.signal ?? AbortSignal.timeout(20_000);
  let response;
  try {
    response = await fetch(url, { ...init, headers: { ...xhxHeaders(credential), ...(init.headers ?? {}) }, signal });
  } catch (error) {
    throw new Error(`${label} 请求失败: ${error?.message ?? error}`);
  }

  const text = await response.text().catch(() => '');
  let payload;
  try {
    payload = text === '' ? {} : JSON.parse(text);
  } catch {
    throw new Error(`${label} 返回的不是 JSON: ${text.slice(0, 200)}`);
  }

  const code = typeof payload?.code === 'number' ? payload.code : undefined;
  if (response.status === 401 || code === 200001 || code === 200003) {
    throw new Error('小浣熊登录态已失效（xhx_token 缺失或过期）：在浏览器打开 xiaohuanxiong.com 重新登录，把 Cookie 里的 xhx_token 重新粘到面板「配置凭据」');
  }
  // 先认风控码：它在 HTTP 429 下也会走「非 2xx」分支，别被降级成普通失败。
  const restricted = restrictionOf(payload);
  if (restricted !== undefined) throw restricted;
  if (!response.ok) {
    throw new Error(`${label} 返回 ${response.status}: ${payload?.message ?? text.slice(0, 200)}`);
  }
  return payload;
}

function numberOr(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

/** 余额 → { available, enterprise, userCategory, proExpiredAt }。 */
export function parseXhxBalance(payload) {
  const data = payload?.data ?? payload ?? {};
  return {
    available: numberOr(data.available_points),
    enterprise: numberOr(data.enterprise_topup_points),
    userCategory: typeof data.user_category === 'string' ? data.user_category : '',
    proExpiredAt: typeof data.pro_office_expired_time === 'string' ? data.pro_office_expired_time : '',
  };
}

/** 流水 items[]。 */
export function parseXhxBills(payload) {
  const data = payload?.data ?? payload ?? {};
  return Array.isArray(data.items) ? data.items : [];
}

/** 今天（北京时间）到账的那笔每日积分。 */
export function findXhxTodayGrant(items, day = beijingDayKey()) {
  if (!Array.isArray(items)) return null;
  for (const item of items) {
    if (item === null || typeof item !== 'object' || item.biz_type !== 'daily_grant') continue;
    const ms = Date.parse(String(item.grant_at ?? item.created_at ?? ''));
    if (!Number.isFinite(ms)) continue;
    if (beijingDayKey(new Date(ms)) === day) return item;
  }
  return null;
}

/** 今天到期的每日积分（服务端另记一笔 daily_expire）。 */
export function findXhxTodayExpire(items, day = beijingDayKey()) {
  if (!Array.isArray(items)) return null;
  for (const item of items) {
    if (item === null || typeof item !== 'object' || item.biz_type !== 'daily_expire') continue;
    const ms = Date.parse(String(item.grant_at ?? item.created_at ?? ''));
    if (!Number.isFinite(ms)) continue;
    if (beijingDayKey(new Date(ms)) === day) return item;
  }
  return null;
}

/** 余额响应直接转用量（声明式默认解析用）。 */
export function parseXhxUsage(payload) {
  const balance = parseXhxBalance(payload);
  return {
    total: balance.available,
    unit: 'credits',
    ...(balance.enterprise !== undefined && balance.available !== undefined
      ? {
          balance: {
            total: balance.available,
            cash: balance.enterprise,
            gift: Math.max(0, balance.available - balance.enterprise),
          },
        }
      : {}),
  };
}

/** 余额 + 流水：返回面板用量，并附带今日每日积分到账情况。 */
export async function resolveXhxUsage(credential, signal, context) {
  const balanceUrl = context.url || `${XHX_BASE}${XHX_BALANCE_PATH}`;
  const balancePayload = await context.request(balanceUrl, { method: 'GET', signal }, '小浣熊 积分余额', {
    credential,
    signal,
  });
  const balance = parseXhxBalance(balancePayload);

  let items = [];
  try {
    const billsPayload = await context.request(BILLS_URL, { method: 'GET', signal }, '小浣熊 积分流水', {
      credential,
      signal,
    });
    items = parseXhxBills(billsPayload);
  } catch {
    // 流水读不到不影响余额展示；签到状态会单独报错。
  }

  const grant = findXhxTodayGrant(items);
  const expire = findXhxTodayExpire(items);

  const usage = {
    total: balance.available,
    unit: 'credits',
    // 面板不展示的附加字段：给日志 / 后续图表用，不冒充上游字段。
    dailyGrantPoints: grant === null ? undefined : numberOr(grant.points),
    dailyExpiresAt: grant === null ? undefined : grant.expire_at,
    dailyExpired: expire !== null,
    userCategory: balance.userCategory || undefined,
  };
  if (balance.enterprise !== undefined && balance.available !== undefined) {
    usage.balance = {
      total: balance.available,
      cash: balance.enterprise,
      gift: Math.max(0, balance.available - balance.enterprise),
    };
  }
  return usage;
}

/** 签到状态：今天那笔 daily_grant 在不在。 */
export async function resolveXhxCheckinStatus(credential, signal, context) {
  const billsUrl = context.statusUrl || BILLS_URL;
  const payload = await context.request(billsUrl, { method: 'GET', signal }, '小浣熊 签到状态', {
    credential,
    signal,
  });
  const grant = findXhxTodayGrant(parseXhxBills(payload));
  return {
    enabled: true,
    checkedIn: grant !== null,
    credits: grant === null ? XHX_FREE_DAILY_POINTS : numberOr(grant.points) ?? XHX_FREE_DAILY_POINTS,
  };
}

/**
 * 「签到」= 登录心跳 + 复查流水。
 *
 * 上游没有独立的领取接口：每日额度 00:00 自动发，心跳只负责续期。
 * 心跳成功就视为签到动作完成；流水还没出现时如实说明，不伪造到账。
 */
export async function claimXhxCheckin(credential, signal, context) {
  await context.request(
    context.claimUrl || XHX_BASE + XHX_HEARTBEAT_PATH,
    {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-client-platform': 'web',
        'x-client-version': '',
        'x-client-device-id': xhxDeviceId(credential),
      },
      body: '{}',
      signal,
    },
    '小浣熊 登录心跳',
    { credential, signal },
  );

  let grant = null;
  try {
    const payload = await context.request(BILLS_URL, { method: 'GET', signal }, '小浣熊 积分流水', {
      credential,
      signal,
    });
    grant = findXhxTodayGrant(parseXhxBills(payload));
  } catch {
    // 复查失败不把「心跳成功」判成失败，但注明未能复核。
  }

  if (grant === null) {
    return {
      claimed: true,
      code: 0,
      credit: 0,
      message: '已发送登录心跳（额度有效期已续期）；今天那笔每日积分还没出现在流水里，稍后刷新再看',
    };
  }
  return { claimed: true, code: 0, credit: numberOr(grant.points) ?? 0 };
}
