/**
 * 智谱清言（chatglm.cn）网页版的最小实现。
 *
 * 这里的每条契约都来自上游实测与两个独立开源实现的交叉验证，不是猜的：
 * - 每日登录积分：POST /chatglm/member-api/member/daily_login_score，body {}
 *   status=0 表示本次领到，status=10001 表示今日已领（幂等，可以盲调）
 * - 积分余额：GET /chatglm/user-api/user/info → result.member_info.left_score
 * - 签名：X-Sign = md5(`${mangled}-${nonce}-8a1317a7468aa3ad86e997d08f3f31cb`)
 *   X-Timestamp 不是毫秒时间戳本身：倒数第二位被换成校验位
 *   （各位数字之和减去该位）% 10
 * - 设备号：JWT 的 device_id 声明，或页面 localStorage['chatglm-deid']
 * - 登录态：cookie chatglm_token（约 24 小时）/ chatglm_refresh_token（约 50 天），
 *   过期用 POST /chatglm/user-api/user/refresh 续期，续期会轮换 refresh token
 *
 * 业务状态放在 JSON 的 status 字段里，HTTP 码不总是有意义（未登录是 400 + 40003），
 * 所以这个平台不能直接用通用请求函数——它自己处理。
 */

import { createHash, randomUUID } from 'node:crypto';

import { ChatAdapterError } from '../adapters/base-chat.mjs';

export const QINGYAN_BASE = 'https://chatglm.cn';

/** 生产环境签名密钥；测试环境是另一个值，这里只支持生产站。 */
const SIGN_SECRET = '8a1317a7468aa3ad86e997d08f3f31cb';

const APP_NAME = 'chatglm';
const APP_PLATFORM = 'pc';
const APP_VERSION = '2.0.7';
const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/146.0.0.0 Safari/537.36';

export const QINGYAN_PATHS = {
  /** 每日登录积分领取（幂等：今日已领会回 10001）。 */
  dailyLogin: '/chatglm/member-api/member/daily_login_score',
  /** 积分活动是否开放；上游用它解释「今天有没有登录积分可领」。 */
  scoreActivityOpen: '/chatglm/member-api/member/score_activity_open',
  /** 用户信息；积分余额在 result.member_info.left_score。只读。 */
  userInfo: '/chatglm/user-api/user/info',
  /** 积分流水；每天的每日登录积分以「登录赠送」一条记录出现。只读。 */
  scoreRecord: '/chatglm/member-api/member/score_record',
  /** 令牌续期；用 refresh_token 当 Bearer 调，返回新的 access/refresh token。 */
  refresh: '/chatglm/user-api/user/refresh',
  /** 删除一条会话；对话侧每轮都会新建会话，用它清掉自己造的数据。 */
  conversationDelete: '/chatglm/backend-api/assistant/conversation/delete',
};

/** 上游业务状态：0 成功，10001 今日已领。 */
const STATUS_OK = 0;
const STATUS_ALREADY = 10001;

/**
 * 这些状态一律按「登录态不可用」处理：能续期就续期，不能就报错。
 *
 * 40001/40003 是未登录时的真实返回（不是 401），所以必须一起覆盖。
 */
const AUTH_STATUSES = new Set([401, 403, 40001, 40003, 40103]);

function numberOr(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number.parseFloat(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

function round2(value) {
  return Math.round(value * 100) / 100;
}

/** 去掉可能带的 "Bearer " 前缀。 */
export function stripBearer(value) {
  const text = typeof value === 'string' ? value.trim() : '';
  return text.toLowerCase().startsWith('bearer ') ? text.slice(7).trim() : text;
}

/**
 * X-Timestamp：毫秒时间戳，但倒数第二位被换成校验位。
 *
 * 校验位 =（各位数字之和 - 倒数第二位数字）% 10。
 * 上游用这个位做「是不是客户端算出来的」粗校验，所以不能直接发原始时间戳。
 */
export function mangledTimestamp(now = Date.now()) {
  const text = String(now);
  let sum = 0;
  for (const ch of text) sum += ch.charCodeAt(0) - 48;
  const penult = text.charCodeAt(text.length - 2) - 48;
  const checksum = (((sum - penult) % 10) + 10) % 10;
  return `${text.slice(0, -2)}${checksum}${text.slice(-1)}`;
}

/** X-Sign = md5(时间戳-随机串-密钥)。 */
export function signValue(timestamp, nonce) {
  return createHash('md5').update(`${timestamp}-${nonce}-${SIGN_SECRET}`, 'utf8').digest('hex');
}

/** 32 位十六进制随机串（上游用 uuid4 去横线）。 */
export function randomNonce() {
  return randomUUID().replace(/-/g, '');
}

/** 解析 JWT 载荷：只用来取 device_id 这类声明，不校验签名。 */
export function decodeJwtClaims(token) {
  const raw = stripBearer(token);
  const parts = raw.split('.');
  if (parts.length < 2) return {};
  try {
    const padded = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const parsed = JSON.parse(Buffer.from(padded, 'base64').toString('utf8'));
    return parsed !== null && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

/** 已知的设备号：用户填的优先，其次 JWT 声明。都没有就返回空串。 */
export function knownDeviceId(credential) {
  const extra = credential?.extra ?? {};
  const provided = typeof extra.deviceId === 'string' ? extra.deviceId.trim() : '';
  if (provided !== '') return provided;
  const claims = decodeJwtClaims(credential?.token ?? '');
  const claimed = typeof claims.device_id === 'string' ? claims.device_id.trim() : '';
  return claimed;
}

/**
 * 设备号：上游要求请求头里的设备号与令牌里的 device_id 一致。
 *
 * 实在拿不到就随机一个顶着用——上游多数时候只校验「有没有」，不校验「对不对」。
 */
export function deviceIdOf(credential) {
  return knownDeviceId(credential) || randomNonce();
}

/**
 * 解析用户在授权流程里粘贴的内容。
 *
 * 接受三种写法：
 * - `access_token`
 * - `access_token|refresh_token`
 * - `access_token|refresh_token|device_id`
 * 也接受 JSON：{"token":"…","refreshToken":"…","deviceId":"…"}
 */
export function parseQingyanGrant(value) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (text === '') return { token: '' };

  if (text.startsWith('{')) {
    try {
      const parsed = JSON.parse(text);
      const payload = { token: stripBearer(parsed?.token ?? parsed?.accessToken ?? '') };
      if (typeof parsed?.refreshToken === 'string' && parsed.refreshToken.trim() !== '') {
        payload.refreshToken = stripBearer(parsed.refreshToken);
      }
      if (typeof parsed?.deviceId === 'string' && parsed.deviceId.trim() !== '') {
        payload.deviceId = parsed.deviceId.trim();
      }
      return payload;
    } catch {
      // 不是 JSON 就按竖线分隔继续。
    }
  }

  const parts = text.split('|').map((part) => part.trim());
  const payload = { token: stripBearer(parts[0] ?? '') };
  if (parts.length > 1 && parts[1] !== '') payload.refreshToken = stripBearer(parts[1]);
  if (parts.length > 2 && parts[2] !== '') payload.deviceId = parts[2];
  return payload;
}

/** 完整的 JWT：三段 base64url，点号分隔。 */
const JWT_PATTERN = /eyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/;

/**
 * 从本地客户端的 cookie 库里捞登录态。
 *
 * 清言桌面客户端（Electron）把 chatglm_token / chatglm_refresh_token 存在
 * Chromium 的 cookie 库里，而且**值是明文**（encrypted_value 为空），
 * 所以不需要 DPAPI + AES-GCM 那套解密，直接读 SQLite 的 value 列就行。
 *
 * 插件不引入 SQLite 依赖：cookie 库是二进制文件，这里按字节扫，
 * 找到 cookie 名之后在后面的小窗口里找 JWT（eyJ 开头），
 * 取到就认，取不到就当作没有 —— 读不到不算失败，交给浏览器授权兜底。
 *
 * 注意：客户端运行时会独占这个文件，读不到很正常；
 * 同一套逻辑对 Trae / WorkBuddy 的本地登录态也是「尽力而为」。
 */
export function extractQingyanLocalCredential(text) {
  if (typeof text !== 'string' || text === '') return undefined;

  const refreshToken = findCookieValue(text, 'chatglm_refresh_token');
  const accessToken = findCookieValue(text, 'chatglm_token');
  if (refreshToken === undefined && accessToken === undefined) return undefined;

  const extra = {};
  if (refreshToken !== undefined) extra.refreshToken = refreshToken;
  return { token: accessToken ?? refreshToken, extra };
}

/**
 * 在 cookie 库里找某个 cookie 的值。
 *
 * SQLite 的记录里 name 与 value 是相邻的两列，所以找到名字之后
 * 往前几百字节里找 JWT 开头即可；窗口取 1 KiB，够放一个 400 字符的令牌。
 */
function findCookieValue(text, name) {
  let from = 0;
  for (;;) {
    const index = text.indexOf(name, from);
    if (index === -1) return undefined;
    const window = text.slice(index, index + 1024);
    const match = JWT_PATTERN.exec(window);
    if (match !== null) return match[0];
    from = index + name.length;
  }
}

/**
 * 清言的请求头。
 *
 * 签名必须每次请求重新算：时间戳和随机串都用一次就废。
 */
export function qingyanHeaders(credential, options = {}) {
  const timestamp = options.timestamp ?? mangledTimestamp();
  const nonce = options.nonce ?? randomNonce();
  const headers = {
    Accept: 'application/json, text/plain, */*',
    'Content-Type': 'application/json;charset=utf-8',
    'App-Name': APP_NAME,
    'X-App-Platform': APP_PLATFORM,
    'X-App-Version': APP_VERSION,
    'X-Device-Id': deviceIdOf(credential),
    'X-Timestamp': timestamp,
    'X-Nonce': nonce,
    'X-Sign': signValue(timestamp, nonce),
    Origin: QINGYAN_BASE,
    Referer: `${QINGYAN_BASE}/`,
    'User-Agent': USER_AGENT,
  };
  const token = stripBearer(credential?.token ?? '');
  if (token !== '') headers.Authorization = `Bearer ${token}`;
  return headers;
}

function isAuthFailure(httpStatus, payload) {
  if (httpStatus === 401 || httpStatus === 403) return true;
  return AUTH_STATUSES.has(Number(payload?.status ?? -1));
}

/**
 * 清言专用请求：业务状态在 JSON 里，HTTP 码不总是有意义。
 *
 * 遇到登录态失效会用 refresh_token 续期一次，把新令牌回写进凭据库，然后重试。
 */
export async function qingyanRequest(url, init, label, context = {}) {
  const credential = context.credential;
  const attempt = async (token) => {
    const headers = { ...(init?.headers ?? {}), ...qingyanHeaders({ ...(credential ?? {}), token }) };
    const response = await fetch(url, { ...init, headers });
    const text = await response.text().catch(() => '');
    let payload = {};
    try {
      payload = text === '' ? {} : JSON.parse(text);
    } catch {
      payload = {};
    }
    return { status: response.status, payload };
  };

  let result = await attempt(stripBearer(credential?.token ?? ''));
  if (isAuthFailure(result.status, result.payload)) {
    const refreshed = await refreshQingyanCredential(credential, context);
    if (refreshed !== undefined) result = await attempt(refreshed.token);
  }

  if (isAuthFailure(result.status, result.payload)) {
    throw new ChatAdapterError(`${label} 登录态已失效，请重新授权`, 'HTTP_401', 401);
  }

  const code = Number(result.payload?.status ?? STATUS_OK);
  if (code !== STATUS_OK && code !== STATUS_ALREADY) {
    const message = typeof result.payload?.message === 'string' ? result.payload.message : '';
    throw new ChatAdapterError(
      `${label} 返回 status=${code}${message === '' ? '' : `: ${message}`}`,
      `HTTP_${result.status}`,
      result.status,
    );
  }
  return result.payload;
}

/**
 * 用 refresh_token 续期，并把新令牌回写进凭据库。
 *
 * 回写是必须的：refresh_token 会被轮换，不写回就只剩一次机会。
 *
 * 候选刷新令牌优先取用户单独给的 refresh_token；没给就拿当前令牌顶一下 ——
 * 用户只粘了 refresh_token 的情况下，第一个请求必然 401（access 接口不认它），
 * 正好在这里换成真正的 access_token。两种粘法因此都能跑通。
 */
export async function refreshQingyanCredential(credential, context = {}) {
  const refreshToken = stripBearer(credential?.extra?.refreshToken ?? credential?.token ?? '');
  if (refreshToken === '') return undefined;
  try {
    const response = await fetch(`${QINGYAN_BASE}${QINGYAN_PATHS.refresh}`, {
      method: 'POST',
      headers: qingyanHeaders({ token: refreshToken }),
      body: '{}',
      signal: context.signal,
    });
    const text = await response.text().catch(() => '');
    const payload = text === '' ? {} : JSON.parse(text);
    const result = payload?.result ?? {};
    const token = stripBearer(result?.access_token ?? '');
    if (token === '') return undefined;
    const nextRefresh = stripBearer(result?.refresh_token ?? '') || refreshToken;
    const deviceId = knownDeviceId(credential);
    await context.commit?.(token, {
      refreshToken: nextRefresh,
      ...(deviceId === '' ? {} : { deviceId }),
    });
    return { token, refreshToken: nextRefresh };
  } catch {
    return undefined;
  }
}

/**
 * 积分余额：result.member_info.left_score。
 *
 * 单位就是「积分」，不要再除以 100。
 *
 * 依据是清言网页版自己的前端 bundle：它用 parseFloat(member_info.left_score)
 * 直接显示，并且把每日登录领到的 score 原样加到 left_score 上
 * （left_score = left_score + score）—— 两者是同一个单位。
 * 社区脚本里流传的「除以 100」是把 1/100 精度误当成「分」，会少显示 100 倍。
 */
export function parseQingyanBalance(payload) {
  const result = payload?.result ?? {};
  const member = result?.member_info ?? result ?? {};
  const raw = numberOr(member.left_score ?? member.true_left_score);
  if (raw === undefined) return { total: undefined };
  return { total: round2(raw) };
}

/**
 * 积分余额。
 *
 * 既是面板要显示的数字，也是**实测模型消耗**的基准：
 * 发一条消息前后各读一次，差值就是那条消息花掉的积分。
 */
export async function qingyanCreditBalance(credential, context = {}) {
  const payload = await qingyanRequest(
    `${QINGYAN_BASE}${QINGYAN_PATHS.userInfo}`,
    { method: 'GET' },
    '积分余额',
    { credential, signal: context.signal, commit: context.commit },
  );
  const total = parseQingyanBalance(payload).total;
  if (total === undefined) throw new ChatAdapterError('清言积分余额读取失败', 'NO_BALANCE');
  return total;
}

/** 积分活动是否开放：上游可能直接给布尔，也可能给 {open:true}。 */
export function parseQingyanActivity(payload) {
  const result = payload?.result;
  if (typeof result === 'boolean') return { enabled: result };
  if (result !== null && typeof result === 'object') {
    for (const key of ['open', 'is_open', 'enabled']) {
      if (typeof result[key] === 'boolean') return { enabled: result[key] };
    }
  }
  return { enabled: true };
}

/**
 * 今天是否已经在本插件里领过。
 *
 * 上游没有「今日是否已领」的只读接口（daily_login_score 本身就是领取动作），
 * 所以这里用模块级记忆：领过就记住，插件重启后重置。
 */
let claimedDay = '';

function localDay(now = Date.now()) {
  const date = new Date(now);
  return `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`;
}

export function markQingyanClaimed(now = Date.now()) {
  claimedDay = localDay(now);
}

export function qingyanCheckedIn(now = Date.now()) {
  return claimedDay !== '' && claimedDay === localDay(now);
}

/** 签到状态：只读接口，不改变上游状态。 */
export function parseQingyanStatus(payload, now = Date.now()) {
  // 积分流水形状：直接就能判断今天到账没有。
  if (Array.isArray(payload?.result?.list)) return parseQingyanLoginRecord(payload, now);
  const activity = parseQingyanActivity(payload);
  return { enabled: activity.enabled, checkedIn: qingyanCheckedIn(), credits: undefined };
}

/**
 * 今天有没有拿到每日登录积分。
 *
 * 上游每天 00:00 自动发一次「登录赠送」（200 分，积分流水里就是这个标题），
 * 并没有「今天领没领」的只读接口。所以用流水倒推：有一条今天的「登录赠送」
 * 就是已经到账。这比插件进程内的记忆可靠 —— 重启 DSH 之后状态依然正确。
 */
export function parseQingyanLoginRecord(payload, now = Date.now()) {
  const list = Array.isArray(payload?.result?.list) ? payload.result.list : [];
  const today = localDay(now);
  for (const row of list) {
    const title = typeof row?.title === 'string' ? row.title : '';
    if (!title.includes('登录赠送')) continue;
    const at = Number(row?.created_at);
    if (!Number.isFinite(at)) continue;
    if (localDay(at * 1000) !== today) continue;
    const score = numberOr(row?.score);
    return { enabled: true, checkedIn: true, credits: score === undefined ? undefined : round2(score) };
  }
  return { enabled: true, checkedIn: false, credits: undefined };
}

/**
 * 签到状态：读积分流水，只读，不领取。
 *
 * 上游没有「今日是否已领」的只读接口（daily_login_score 本身就是领取动作），
 * 而「登录赠送」每天 00:00 由服务器自动发，所以用流水记录来判定最准。
 */
export async function resolveQingyanCheckinStatus(credential, signal, context = {}) {
  const base =
    typeof context.statusUrl === 'string' && context.statusUrl !== ''
      ? context.statusUrl
      : `${QINGYAN_BASE}${QINGYAN_PATHS.scoreRecord}`;
  const url = base.includes('?') ? base : `${base}?page=1&page_size=20`;
  const payload = await context.request(url, { method: 'GET' }, '清言签到状态', {
    credential,
    signal,
    commit: context.commit,
  });
  return parseQingyanLoginRecord(payload);
}

/**
 * 领取结果。
 *
 * status=10001 表示今日已领：这不是失败，而是「已经领过了」。
 * 通用适配器按 code 判定成败，所以这里把 claimed / already 显式写清楚。
 */
export function parseQingyanClaim(payload) {
  const code = Number(payload?.status ?? STATUS_OK);
  if (code === STATUS_ALREADY) {
    markQingyanClaimed();
    return { claimed: false, already: true, code, message: '今日登录积分已领取' };
  }
  // score 与 left_score 同单位（见 parseQingyanBalance 的依据），原样用。
  const raw = numberOr(payload?.result?.score);
  const credit = raw === undefined ? undefined : round2(raw);
  markQingyanClaimed();
  return {
    claimed: true,
    already: false,
    code: 0,
    credit,
    message: credit === undefined ? '已领取' : `每日登录积分 +${credit}`,
  };
}
