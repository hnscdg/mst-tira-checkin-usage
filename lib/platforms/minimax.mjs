/**
 * MiniMax Code 的签到与积分。
 *
 * 数据来源（本机实测，MiniMax Code 3.1.27 客户端）：
 * - 生产站点 `https://code.minimax.cn`（客户端 `VITE_BUSINESS_ORIGIN`）；
 * - 签到：GET `/minimax-cloud/api/v1/signin/status`，POST `/minimax-cloud/api/v1/signin/claim`（body `{}`）；
 * - 积分明细：GET `/minimax-cloud/api/v1/credit/details`。
 *
 * 请求必须带客户端同款签名头，否则服务端直接返回 `{"error":"invalid signature"}`：
 * - `token`：Code 客户端登录态（OAuth access token）；
 * - `x-timestamp`：秒级时间戳；
 * - `x-signature`：`md5(秒级时间戳 + 固定盐 + 请求体)`；
 * - `yy`：`md5(encodeURIComponent(路径?查询) + "_" + 请求体 + md5(毫秒时间戳) + "ooui")`。
 *
 * 这套头是客户端拦截器里写死的（asar 内 `axios.interceptors.request`），
 * 已用本机登录态实测：签名通过（服务端从 `invalid signature` 变为 401 登录态失效）。
 */

import { createHash } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { ChatAdapterError } from '../adapters/base-chat.mjs';

export const MINIMAX_CODE_BASE = 'https://code.minimax.cn';
export const MINIMAX_SIGNIN_STATUS_PATH = '/minimax-cloud/api/v1/signin/status';
export const MINIMAX_SIGNIN_CLAIM_PATH = '/minimax-cloud/api/v1/signin/claim';
export const MINIMAX_CREDIT_DETAILS_PATH = '/minimax-cloud/api/v1/credit/details';
/** Code 客户端用它拉模型目录（返回 models[]，含 model_id / display_name / context_limit）。 */
export const MINIMAX_CONFIG_PATH = '/minimax-cloud/api/v1/config';

/** 客户端拦截器里的固定盐（asar 内明文）。 */
const SIGN_SALT = 'I*7Cf%WZ#S&%1RlZJ&C2';
const YY_SUFFIX = 'ooui';

/** Code 客户端把登录态落在 OAuth 记录里；多区域时优先国内。 */
const MINIMAX_AUTH_DIR = join(homedir(), '.minimax', 'auth');

function md5(text) {
  return createHash('md5').update(text).digest('hex');
}

/**
 * 生成客户端同款签名头。
 *
 * `pathname` 不带查询串，`query` 是实际发出的查询串（不带 `?`）；
 * `body` 必须与真正发出的字节完全一致（GET 为空串）。
 */
export function minimaxSigningHeaders(token, { pathname, query = '', body = '', now = Date.now() } = {}) {
  const seconds = Math.floor(now / 1000);
  const signedPath = query === '' ? pathname : `${pathname}?${query}`;
  return {
    // 客户端对 `/minimax-cloud/*` 用的是 OAuth access token 的 Bearer 认证；
    // 早期实现误用了 `token` 头，服务端一律 401（已用本机登录态实测）。
    authorization: `Bearer ${token}`,
    'x-timestamp': String(seconds),
    'x-signature': md5(`${seconds}${SIGN_SALT}${body}`),
    yy: md5(`${encodeURIComponent(signedPath)}_${body}${md5(String(now))}${YY_SUFFIX}`),
    accept: 'application/json',
    'content-type': 'application/json',
  };
}

/**
 * 从本机 MiniMax Code 登录态里读 access token。
 *
 * `auth.json` 的 records 形如 `com.minimax.mcode.oauth.prod.cn`；
 * `auth-state.json` 里的 `expiresAtMs` 过期时不再返回，交给浏览器授权兜底。
 */
export async function extractMinimaxLocal() {
  // 目录层级是 `auth/<env>/<region>/<product>/auth.json`（实测 prod/cn/mcode-public），
  // 递归找带 auth.json 的目录，避免写死层数。
  const candidates = [];
  const walk = async (dir, depth) => {
    if (depth > 4) return;
    let entries = [];
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    if (entries.some((entry) => entry.isFile() && entry.name === 'auth.json')) {
      candidates.push(dir);
      return;
    }
    for (const entry of entries) {
      if (entry.isDirectory() && entry.name !== 'refresh') await walk(join(dir, entry.name), depth + 1);
    }
  };
  await walk(MINIMAX_AUTH_DIR, 0);

  // 国内区优先（路径里含 cn 的排前面），其余按目录顺序。
  candidates.sort((left, right) => (left.includes('/cn/') || left.includes('\\cn\\') ? -1 : right.includes('/cn/') || right.includes('\\cn\\') ? 1 : 0));

  for (const dir of candidates) {
    try {
      const raw = JSON.parse(await readFile(join(dir, 'auth.json'), 'utf8'));
      const records = raw?.records && typeof raw.records === 'object' ? Object.values(raw.records) : [];
      const record = records.find((item) => item !== null && typeof item === 'object' && typeof item.accessToken === 'string' && item.accessToken !== '');
      if (record === undefined) continue;

      let expiresAtMs;
      try {
        const state = JSON.parse(await readFile(join(dir, 'auth-state.json'), 'utf8'));
        if (typeof state?.expiresAtMs === 'number') expiresAtMs = state.expiresAtMs;
      } catch {
        // 没有状态文件就不校验过期，交给上游 401 兜底。
      }
      if (typeof expiresAtMs === 'number' && expiresAtMs > 0 && expiresAtMs < Date.now()) continue;

      return { token: record.accessToken, expiresAtMs, source: 'minimax-code-local' };
    } catch {
      // 读不到就换下一个目录。
    }
  }
  return undefined;
}

/** 统一请求：签名、401 与业务错误都转成带 code 的异常。 */
export async function minimaxRequest(url, init, label, context) {
  const credential = context?.credential;
  if (credential === undefined || typeof credential.token !== 'string' || credential.token === '') {
    throw new ChatAdapterError(`${label} 未配置 MiniMax Code 登录态`, 'NO_CREDENTIAL');
  }

  const parsed = new URL(url);

  // 客户端每条业务请求都带这些桌面参数；缺 timezone_offset 时服务端直接回
  // 1406010011「invalid timezone_id」。签名基于最终查询串，所以先补参数再签名。
  if (parsed.hostname === 'code.minimax.cn') {
    if (!parsed.searchParams.has('client')) parsed.searchParams.set('client', 'desktop');
    if (!parsed.searchParams.has('timezone_offset')) {
      parsed.searchParams.set('timezone_offset', String(-new Date().getTimezoneOffset() * 60));
    }
    if (!parsed.searchParams.has('unix')) parsed.searchParams.set('unix', String(Date.now()));
  }

  const target = parsed.toString();
  const query = parsed.search.startsWith('?') ? parsed.search.slice(1) : parsed.search;
  const body = typeof init?.body === 'string' ? init.body : '';
  const headers = {
    ...(init?.headers ?? {}),
    ...minimaxSigningHeaders(credential.token, { pathname: parsed.pathname, query, body }),
  };

  let response;
  try {
    response = await fetch(target, { ...init, headers });
  } catch (error) {
    throw new ChatAdapterError(`${label} 请求失败: ${error?.message ?? error}`, 'NETWORK');
  }

  const text = await response.text().catch(() => '');
  let payload = {};
  try {
    payload = text === '' ? {} : JSON.parse(text);
  } catch {
    throw new ChatAdapterError(`${label} 返回的不是 JSON: ${text.slice(0, 200)}`, 'BAD_JSON');
  }

  if (response.status === 401) {
    throw new ChatAdapterError(`${label} 登录态已失效，请重新登录 MiniMax Code`, 'AUTH', 401);
  }
  if (!response.ok) {
    const hint = typeof payload?.error === 'string' ? payload.error : text.slice(0, 200);
    throw new ChatAdapterError(`${label} 返回 ${response.status}: ${hint}`, `HTTP_${response.status}`, response.status);
  }
  if (typeof payload?.error === 'string' && payload.error !== '') {
    throw new ChatAdapterError(`${label}: ${payload.error}`, 'UPSTREAM');
  }

  const statusCode = payload?.base_resp?.status_code;
  if (typeof statusCode === 'number' && statusCode !== 0) {
    throw new ChatAdapterError(`${label}: ${payload.base_resp.status_msg ?? statusCode}`, `UPSTREAM_${statusCode}`);
  }
  return payload;
}

/**
 * 签到面板 → 今日状态。
 *
 * panel.days[]：`day_no`、`points`、`bonus_points`、`is_today`、
 * `status`（1 未到 / 2 可领 / 3 已领 / 4 停用）。
 */
export function parseMinimaxCheckinStatus(payload) {
  const panel = payload?.data ?? {};
  const days = Array.isArray(panel.days) ? panel.days : [];
  const today = days.find((day) => day?.is_today === true);
  const checkedIn = today?.status === 3;
  const points = typeof today?.points === 'number' ? today.points : undefined;
  const bonus = typeof today?.bonus_points === 'number' ? today.bonus_points : undefined;
  const credits = points === undefined ? undefined : points + (bonus ?? 0);

  let streak = 0;
  for (const day of days) {
    if (day?.status === 3) streak += 1;
  }

  return {
    enabled: days.length > 0,
    checkedIn,
    credits,
    streak,
    claimable: today?.status === 2,
  };
}

/**
 * 领取签到。`claim_result`：1 本次领取成功 / 2 今日已领（幂等）。
 */
export async function claimMinimaxCheckin(credential, signal, context) {
  const body = '{}';
  const payload = await context.request(
    context.claimUrl,
    { method: 'POST', headers: { 'content-type': 'application/json' }, body, signal },
    'MiniMax Code 签到领取',
    { credential, signal, commit: context.commit },
  );

  const data = payload?.data ?? {};
  const result = data.claim_result;
  return {
    claimed: result === 1,
    already: result === 2,
    credit: typeof data.points === 'number' ? data.points : undefined,
    message: '',
  };
}

/**
 * Code 客户端的模型目录 → 插件模型表。
 *
 * 实测返回：`models: [{ model_id, display_name, context_limit,
 * context_window_options, supported_variants, effort_options }]`。
 * 这里只取插件需要的字段；没有 model_id 的行跳过。
 */
export function parseMinimaxModels(payload) {
  const rows = Array.isArray(payload?.models) ? payload.models : [];
  const models = [];
  for (const row of rows) {
    if (row === null || typeof row !== 'object') continue;
    const id = typeof row.model_id === 'string' ? row.model_id.trim() : '';
    if (id === '') continue;
    const name = typeof row.display_name === 'string' && row.display_name.trim() !== '' ? row.display_name.trim() : id;
    const contextWindow = typeof row.context_limit === 'number' && row.context_limit > 0 ? row.context_limit : undefined;
    models.push({ id, name, ...(contextWindow === undefined ? {} : { contextWindow }) });
  }
  return models;
}

/**
 * 积分明细 → 余额。
 *
 * 实测返回（`credit/details`）：`{ details: [{ credit_type, granted_amount,
 * remaining_amount, consumed_amount, granted_at_ms, expire_at_ms }] }`，
 * 金额是字符串小数。余额 = 各笔 `remaining_amount` 之和，消耗 = 各笔
 * `consumed_amount` 之和；没有可用字段时 total 留空，不报假数。
 */
function amountOf(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') {
    const parsed = Number.parseFloat(value);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  return undefined;
}

export function parseMinimaxUsage(payload) {
  const details = Array.isArray(payload?.details) ? payload.details : [];
  let remaining = 0;
  let consumed = 0;
  let hasRemaining = false;

  for (const item of details) {
    if (item === null || typeof item !== 'object') continue;
    const left = amountOf(item.remaining_amount);
    const used = amountOf(item.consumed_amount);
    if (left !== undefined) {
      remaining += left;
      hasRemaining = true;
    }
    if (used !== undefined) consumed += used;
  }

  return {
    total: hasRemaining ? remaining : details.length === 0 ? 0 : undefined,
    unit: 'credits',
    consumed: consumed > 0 ? consumed : undefined,
    detailCount: details.length,
    totalCount: typeof payload?.total_count === 'number' ? payload.total_count : details.length,
  };
}
