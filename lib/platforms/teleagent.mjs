/**
 * TeleAgent（星辰超级智能体 / 中国电信天翼 AI）的产品常量与私有协议实现。
 *
 * 这个平台没有官方 OpenAI 兼容入口给第三方：推理请求必须带 **v1 云网关签名**，
 * 而积分与每日签到走的是另一组只认 `X-Token` 的业务接口（不需要签名）。
 * 两种鉴权都在这里实现，平台目录（catalog.mjs）只负责把它们拼起来。
 *
 * ── 签名算法（两轮嵌套 HMAC-SHA256，小写 hex）────────────────────────────
 *   K        = X-Token 里 JWT 的第 3 段（签名段）
 *   m1       = ["superagent-auth-v1", token, installId, tsSec, nonce].join("/")
 *   sig1     = hex(HMAC_SHA256(K, m1))
 *   bodyHash = hex(SHA256(实际发出的请求体字节))
 *   m2       = ["superagent-auth-v1", METHOD, signPath, tsSec, nonce,
 *               appVersion, bodyHash].join("\n")
 *   sig2     = hex(HMAC_SHA256(sig1, m2))  →  X-Superagent-Signature
 *
 * 几个踩过坑的点（都是网关真刀真枪返回过的）：
 * - 第一轮用 `/` 分隔，第二轮用 `\n`，两者不同；
 * - 密钥是 JWT 的签名段，不是渠道 key，也不是本地随机 sessionKey；
 * - 时间戳是**秒**（10 位）；用毫秒会得到 40103；
 * - 请求体只能序列化一次：签名覆盖的就是发出去的那串字节；
 * - 头里的版本号是 `v1`，签名消息里的常量是 `superagent-auth-v1`，两个字符串不同。
 *
 * 协议来源与交叉验证：liao96312/teleagent-proxy 的逆向文档，
 * 以及 MIT 协议的 dsh-connect-teleagent（npm）实现。
 */

import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

const home = homedir();
const dshHome = process.env.DSH_HOME ?? join(home, '.dsh');

/** 云网关根地址。请求路径 = 本常量 + 下面那些 path。 */
export const TELEAGENT_API_BASE = 'https://agent.teleai.com.cn/superCowork/sapi';

/** 推理路径。 */
export const TELEAGENT_INFER_PATH = '/api/v1/chat/completions';

/** 推理完整地址。 */
export const TELEAGENT_INFER_URL = `${TELEAGENT_API_BASE}${TELEAGENT_INFER_PATH}`;

/**
 * 参与签名消息的路径。
 *
 * 注意它**包含** `/superCowork/sapi` 前缀，和实际请求 URL 的 pathname 一致；
 * 签名里用错前缀会被网关拒（40104）。
 */
export const TELEAGENT_SIGN_PATH = `/superCowork/sapi${TELEAGENT_INFER_PATH}`;

/** 官方客户端内嵌的渠道 key：这不是用户凭据，公开在客户端二进制里。 */
export const TELEAGENT_CHANNEL_API_KEY = 'sk-qvp4m6h9g20uM6PgYP7E';

/** 实测客户端发的是 2.5.0（不是更早的 2.5.3）。 */
export const TELEAGENT_APP_VERSION = '2.5.0';

/** 请求头里的签名版本号；网关只认 `v1`。 */
export const TELEAGENT_SIGN_VERSION = 'v1';

/** 签名消息里的方案常量。和上面的版本号**不是**同一个字符串。 */
export const TELEAGENT_SIGN_SCHEME = 'superagent-auth-v1';

export const TELEAGENT_USER_AGENT = 'super-agent/1.0';
export const TELEAGENT_ROUTE_TARGET = 'ops-gateway';

/* ------------------------------------------------------------- 业务接口路径 */

/** 账号信息：用来验证登录态是否还有效。 */
export const TELEAGENT_USER_INFO_PATH = '/cowork/user_info';

/** 积分中心：余额、套餐。 */
export const TELEAGENT_USER_CENTER_PATH = '/user/portal/companyStore/userCenter';

/** 每日任务面板：今日是否已领、每日可领多少、累计多少天。 */
export const TELEAGENT_DAY_TASK_PATH = '/user/portal/companyStore/v2/checkDayTask';

/** 领取每日登录积分（官方客户端走的就是这个 GET）。 */
export const TELEAGENT_CHECK_TASK_PATH = '/user/portal/companyStore/checkTask';

/** 领取参数：daily_login。 */
export const TELEAGENT_DAILY_LOGIN_TYPE = 'daily_login';

/**
 * 模型档位。
 *
 * 网关**不提供**模型目录接口，这些是官方客户端实际发送的 model id
 * （providerID "NewApi"、modelID "chat-*"）。三档共享同一份预设上下文：
 * 100K 窗口、16384 输出。
 *
 * 别在这里编 DeepSeek / Qwen 之类的 id —— 客户端不认那些名字。
 */
export const TELEAGENT_MODELS = Object.freeze([
  { id: 'chat-nano', name: '轻量', contextWindow: 100_000, maxTokens: 16_384 },
  { id: 'chat-lite', name: '智能', contextWindow: 100_000, maxTokens: 16_384 },
  { id: 'chat-pro', name: '旗舰', contextWindow: 100_000, maxTokens: 16_384 },
]);

/* --------------------------------------------------------------- 本地文件 */

/** DSH 凭据库文件：其它插件（如 dsh-connect-teleagent）写下的 TeleAgent 登录态。 */
export const TELEAGENT_CREDENTIALS_FILE = join(dshHome, '.credentials.yaml');

/** Jet Hub 的账号池状态：指出当前启用的是哪个 TeleAgent 账号。 */
export const TELEAGENT_JET_HUB_STATE = join(dshHome, 'jet-hub', 'state.json');

/**
 * 本机设备身份（installId / deviceId）。
 *
 * installId 是**设备标识**，不是机密：换掉它等于换了一台新设备，
 * 会提高上游风控命中率。所以生成一次就持久化，之后一直复用。
 */
export const TELEAGENT_IDENTITY_FILE = join(dshHome, '.mst-tira-checkin-teleagent.json');

/** 进程内的设备身份缓存。 */
let identityCache;

/* ------------------------------------------------------------------ 签名 */

/**
 * 从 `<tenant>:<JWT>` 形状的 X-Token 里取出 HMAC 密钥。
 *
 * @param {string} token
 * @returns {string} JWT 的签名段
 */
export function teleagentSigningKey(token) {
  const jwt = token.includes(':') ? token.split(':').slice(1).join(':') : token;
  const parts = jwt.split('.');
  if (parts.length < 3 || typeof parts[2] !== 'string' || parts[2] === '') {
    throw new Error('TeleAgent 令牌格式不对（应为 <tenant>:<JWT>）');
  }
  return parts[2];
}

/**
 * 计算 v1 的 `X-Superagent-Signature`。
 *
 * @param {object} args
 * @param {string} args.token       完整 X-Token
 * @param {string} args.installId   稳定的 install UUID
 * @param {number} args.tsSec       unix 秒
 * @param {string} args.nonce       UUID，头与签名消息里用同一个
 * @param {string|Buffer} args.body **实际发出的请求体字节**
 * @param {string} [args.method]
 * @param {string} [args.signPath]
 * @param {string} [args.appVersion]
 * @returns {string} 64 位小写 hex
 */
export function computeTeleagentSignature({
  token,
  installId,
  tsSec,
  nonce,
  body,
  method = 'POST',
  signPath = TELEAGENT_SIGN_PATH,
  appVersion = TELEAGENT_APP_VERSION,
}) {
  const key = teleagentSigningKey(token);

  // 第一轮：`/` 分隔，密钥是 JWT 签名段。
  const m1 = [TELEAGENT_SIGN_SCHEME, token, installId, String(tsSec), nonce].join('/');
  const sig1 = createHmac('sha256', key).update(m1, 'utf8').digest('hex');

  // 第二轮：`\n` 分隔，密钥是第一轮算出的 hex 字符串本身。
  const bytes = Buffer.isBuffer(body) ? body : Buffer.from(String(body ?? ''), 'utf8');
  const bodyHash = createHash('sha256').update(bytes).digest('hex');
  const m2 = [TELEAGENT_SIGN_SCHEME, method.toUpperCase(), signPath, String(tsSec), nonce, appVersion, bodyHash].join('\n');
  return createHmac('sha256', sig1).update(m2, 'utf8').digest('hex');
}

/** 官方客户端那种形状的追踪 id（不参与签名校验，只是让请求看起来正常）。 */
export function teleagentTrackingId(prefix) {
  const alphabet = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
  let suffix = '';
  for (let i = 0; i < 14; i += 1) suffix += alphabet[randomBytes(1)[0] % 62];
  const ms = Date.now();
  const inv = (~ms) >>> 0;
  const hex = (inv.toString(16) + randomBytes(3).toString('hex')).slice(0, 12).padEnd(12, '0');
  return `${prefix}_${hex}${suffix}`;
}

/** UUIDv7，和客户端的 X-Request-Id 同形。 */
export function teleagentUuidV7() {
  const bytes = randomBytes(16);
  const ms = Date.now();
  bytes[0] = (ms / 2 ** 40) & 0xff;
  bytes[1] = (ms / 2 ** 32) & 0xff;
  bytes[2] = (ms / 2 ** 24) & 0xff;
  bytes[3] = (ms / 2 ** 16) & 0xff;
  bytes[4] = (ms / 2 ** 8) & 0xff;
  bytes[5] = ms & 0xff;
  bytes[6] = (bytes[6] & 0x0f) | 0x70;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * 推理请求的完整头集合。
 *
 * ⚠️ `body` 必须是**实际发送的那串字节**。网关会重算 body hash，
 * 这里重新序列化一遍就会对不上。
 */
export function buildTeleagentInferHeaders({ credential, body, method = 'POST', signPath = TELEAGENT_SIGN_PATH }) {
  const token = credential?.token;
  if (typeof token !== 'string' || token === '') throw new Error('TeleAgent 未配置凭据');
  const installId = credential?.installId ?? credential?.extra?.installId ?? '';
  if (installId === '') throw new Error('TeleAgent 缺少 installId（设备标识）');
  const deviceId = credential?.deviceId ?? credential?.extra?.deviceId ?? '';

  const tsSec = Math.floor(Date.now() / 1000);
  const nonce = randomUUID();
  const signature = computeTeleagentSignature({ token, installId, tsSec, nonce, body, method, signPath });
  const sessionId = teleagentTrackingId('ses');

  const headers = {
    Accept: 'text/event-stream',
    Authorization: `Bearer ${TELEAGENT_CHANNEL_API_KEY}`,
    'Cache-Control': 'no-cache',
    'Content-Type': 'application/json',
    'User-Agent': TELEAGENT_USER_AGENT,
    'X-App-Version': TELEAGENT_APP_VERSION,
    'X-Message-Id': teleagentTrackingId('msg'),
    'X-Request-Id': teleagentUuidV7(),
    'X-Route-Target': TELEAGENT_ROUTE_TARGET,
    'X-Session-Id': sessionId,
    'X-Superagent-Nonce': nonce,
    'X-Superagent-Sign-Version': TELEAGENT_SIGN_VERSION,
    'X-Superagent-Signature': signature,
    'X-Superagent-Timestamp': String(tsSec),
    'X-Teleai-Client-Type': 'desktop',
    'X-Teleai-Root-Session-Id': sessionId,
    'X-Teleai-Run-Unit-Type': 'agent_loop',
    'X-Teleai-Upstream-Request-Id': randomUUID(),
    'X-Token': token,
  };
  if (deviceId !== '') headers['X-Superagent-Device-Id'] = deviceId;
  headers['X-Superagent-Install-Id'] = installId;
  return headers;
}

/** 业务接口（积分 / 签到 / 账号）用的头：只要 X-Token，不需要签名。 */
export function buildTeleagentBusinessHeaders(credential) {
  const token = credential?.token;
  if (typeof token !== 'string' || token === '') throw new Error('TeleAgent 未配置凭据');
  const deviceId = credential?.deviceId ?? credential?.extra?.deviceId ?? '';
  const installId = credential?.installId ?? credential?.extra?.installId ?? '';
  const headers = {
    Accept: 'application/json',
    'User-Agent': TELEAGENT_USER_AGENT,
    'X-App-Version': TELEAGENT_APP_VERSION,
    'X-Route-Target': TELEAGENT_ROUTE_TARGET,
    'X-Superagent-Nonce': randomUUID(),
    'X-Superagent-Timestamp': String(Math.floor(Date.now() / 1000)),
    'X-Token': token,
  };
  if (deviceId !== '') headers['X-Superagent-Device-Id'] = deviceId;
  if (installId !== '') headers['X-Superagent-Install-Id'] = installId;
  return headers;
}

/* --------------------------------------------------------------- 请求封装 */

/**
 * 业务请求。
 *
 * 上游把业务状态放在 JSON 里（HTTP 200 + code != 200 表示出错），
 * 所以非 2xx 与 code 都要转成异常，调用方才不会把「登录态失效」当成正常数据。
 */
export async function teleagentRequest(url, init, label, context) {
  const signal = init?.signal ?? context?.signal;
  let response;
  try {
    response = await fetch(url, { ...init, signal: signal ?? AbortSignal.timeout(20_000) });
  } catch (error) {
    throw new Error(`${label} 请求失败: ${error?.message ?? error}`);
  }
  const text = await response.text().catch(() => '');
  if (!response.ok) {
    throw new Error(`${label} 返回 ${response.status}${text === '' ? '' : `: ${text.slice(0, 300)}`}`);
  }
  let payload;
  try {
    payload = text === '' ? {} : JSON.parse(text);
  } catch {
    throw new Error(`${label} 返回的不是 JSON: ${text.slice(0, 200)}`);
  }
  const code = payload?.code;
  if (typeof code === 'number' && code !== 200 && code !== 0) {
    throw new Error(`${label} 业务码 ${code}: ${payload?.msg ?? payload?.message ?? '无说明'}`);
  }
  return payload;
}

/** 业务接口的便捷入口：自动补全基础地址与请求头。 */
export async function teleagentGet(path, { credential, signal, label } = {}) {
  return teleagentRequest(
    `${TELEAGENT_API_BASE}${path}`,
    { method: 'GET', headers: buildTeleagentBusinessHeaders(credential) },
    label ?? `TeleAgent ${path}`,
    { credential, signal },
  );
}

/* ------------------------------------------------------------------ 解析 */

/** 积分余额。 */
export function parseTeleagentCredits(payload) {
  const data = isRecord(payload?.data) ? payload.data : isRecord(payload) ? payload : {};
  const balance = looseNumber(
    data.current_points_balance ?? data.currentPointsBalance ?? data.points_balance ?? data.balance ?? data.credit,
  );
  const plan = typeof data.plan_display_name === 'string' && data.plan_display_name !== '' ? data.plan_display_name : undefined;
  return {
    total: balance === undefined ? undefined : Math.round(balance * 100) / 100,
    plan,
  };
}

/**
 * 每日签到面板。
 *
 * 实测返回形状：
 * `{ code:200, data:{ daily_task:{ daily_claimable_points:100, total_claim_days:26,
 *   total_claimed_points:2600, claimed_today:true, button_text:"今日已领" } } }`
 */
export function parseTeleagentCheckinStatus(payload) {
  const data = isRecord(payload?.data) ? payload.data : isRecord(payload) ? payload : {};
  const task = isRecord(data.daily_task) ? data.daily_task : {};
  const activity = isRecord(data.activity) ? data.activity : {};
  return {
    enabled: true,
    checkedIn: looseBoolean(task.claimed_today) === true,
    credits: looseNumber(task.daily_claimable_points) ?? 0,
    streakDays: looseNumber(task.total_claim_days) ?? 0,
    totalCredits: looseNumber(task.total_claimed_points) ?? 0,
    buttonText: typeof task.button_text === 'string' ? task.button_text : '',
    activityTitle: typeof activity.activity_title === 'string' ? activity.activity_title : '',
  };
}

/**
 * 领取结果。
 *
 * 领取接口的返回体没有文档，所以领完再回读一次面板，以面板为准。
 */
export function parseTeleagentClaim(payload) {
  const data = isRecord(payload?.data) ? payload.data : isRecord(payload) ? payload : {};
  return {
    credit: looseNumber(data.credit ?? data.points ?? data.daily_claimable_points) ?? 0,
    streakDays: looseNumber(data.total_claim_days) ?? 0,
  };
}

/* ------------------------------------------------------ 平台目录用的钩子 */

/**
 * 平台目录用的鉴权头（业务接口：积分、签到、账号）。
 *
 * 凭据里没有 installId 时（例如从文本文件里兜底提取出来的令牌），
 * 这里现取本机设备标识补上 —— 少了它网关会拒签。
 */
export async function teleagentHeaders(credential) {
  const extra = credential?.extra ?? {};
  if ((extra.installId ?? '') === '') {
    const identity = await ensureTeleagentIdentity();
    return buildTeleagentBusinessHeaders({
      token: credential?.token,
      installId: identity.installId,
      deviceId: extra.deviceId ?? identity.deviceId,
    });
  }
  return buildTeleagentBusinessHeaders(credential);
}

/** 签到状态：只读，看今日是否已领。 */
export async function resolveTeleagentCheckinStatus(credential, signal) {
  const payload = await teleagentGet(TELEAGENT_DAY_TASK_PATH, {
    credential,
    signal,
    label: 'TeleAgent 签到状态',
  });
  return parseTeleagentCheckinStatus(payload);
}

/**
 * 领取每日登录积分。
 *
 * 领取接口的返回体没有文档，所以领完再回读一次面板，以面板为准。
 * 上游的领取是幂等的：今天已经领过时会原样返回，不会重复发放。
 */
export async function claimTeleagentCheckin(credential, signal) {
  await teleagentGet(`${TELEAGENT_CHECK_TASK_PATH}?type=${TELEAGENT_DAILY_LOGIN_TYPE}`, {
    credential,
    signal,
    label: 'TeleAgent 签到领取',
  });
  const status = await resolveTeleagentCheckinStatus(credential, signal);
  return {
    claimed: status.checkedIn === true,
    code: 0,
    message: status.checkedIn === true ? '领取成功' : '领取后仍未显示已签到',
    credit: status.credits,
    streakDays: status.streakDays,
  };
}

/* ------------------------------------------------------------------ 凭据 */

/** TeleAgent 的令牌是 `<tenant>:<JWT>`（至少是三段 JWT）。 */
export function looksLikeTeleagentToken(value) {
  if (typeof value !== 'string' || value.length < 40) return false;
  const jwt = value.includes(':') ? value.split(':').slice(1).join(':') : value;
  const parts = jwt.split('.');
  return parts.length === 3 && parts.every((part) => typeof part === 'string' && part.length > 0);
}

/**
 * 解析用户粘贴的登录材料。
 *
 * 接受四种写法：
 * 1. `token` —— 裸令牌（`<tenant>:<JWT>` 或纯 JWT）
 * 2. `token|device_id|install_id` —— 三段，后两段可省
 * 3. 完整回调地址 `https://agent.teleai.com.cn/.../cowork/auth?code=...`
 * 4. `teleai-cowork://auth?token=...` 这条 deeplink
 *
 * 只有 code 的回调地址是**死路**：官方桌面端用 `teleai-cowork://` 协议取走 token，
 * 地址栏里本来就没有。这里明确说明下一步该做什么，而不是报「没找到 token」。
 */
export function parseTeleagentGrant(raw) {
  const text = String(raw ?? '').trim();
  if (text === '') return undefined;

  // 多段写法优先：token|device_id|install_id
  if (text.includes('|') && !text.includes('://')) {
    const parts = text.split('|').map((part) => part.trim());
    const token = parts[0] ?? '';
    if (looksLikeTeleagentToken(token)) {
      return {
        token,
        deviceId: parts[1] ?? '',
        installId: parts[2] ?? '',
      };
    }
  }

  // 回调地址 / deeplink：从 query 里取 token。
  const queryMatch = /[?&]token=([^&\s]+)/.exec(text);
  if (queryMatch !== null) {
    const token = decodeURIComponent(queryMatch[1]);
    if (looksLikeTeleagentToken(token)) return { token, deviceId: '', installId: '' };
  }

  if (looksLikeTeleagentToken(text)) return { token: text, deviceId: '', installId: '' };

  if (/code=/.test(text)) {
    throw new Error(
      '这是一条授权 code，不是令牌：token 由官方桌面端的 teleai-cowork:// 协议取走，地址栏里本来就没有。'
      + '请在浏览器开发者工具的 Network 面板勾选「保留日志(Preserve log)」，重新完成一次授权，'
      + '找到 cowork/auth?code=… 那条请求：响应是 302 就看响应头 Location，是 HTML 就看它随后换 token 的响应体，'
      + '把里面的 token（或整条 teleai-cowork://auth?token=… 链接）粘到这里。',
    );
  }
  throw new Error('认不出 TeleAgent 登录令牌：应为 <tenant>:<JWT>，也可以用 | 附上 device_id 与 install_id');
}

/** 读本机设备身份；没有就生成一次并落盘。 */
export async function loadTeleagentIdentity() {
  try {
    const parsed = JSON.parse(await readFile(TELEAGENT_IDENTITY_FILE, 'utf8'));
    const installId = typeof parsed?.installId === 'string' ? parsed.installId : '';
    const deviceId = typeof parsed?.deviceId === 'string' ? parsed.deviceId : '';
    if (installId === '') return undefined;
    return { installId, deviceId };
  } catch {
    return undefined;
  }
}

/**
 * 取设备身份；没有就生成并持久化（installId 一旦生成就不再变）。
 *
 * 进程内缓存一份：同一个 installId 在一次运行里必须处处一致。
 */
export async function ensureTeleagentIdentity() {
  if (identityCache !== undefined) return identityCache;
  const existing = await loadTeleagentIdentity();
  if (existing !== undefined) {
    identityCache = existing;
    return identityCache;
  }
  const identity = { installId: randomUUID(), deviceId: randomBytes(6).toString('hex') };
  try {
    await mkdir(dirname(TELEAGENT_IDENTITY_FILE), { recursive: true });
    await writeFile(TELEAGENT_IDENTITY_FILE, `${JSON.stringify(identity, null, 2)}\n`, 'utf8');
  } catch {
    // 落盘失败就只在本次会话里用：能用，但重启后会换身份。
  }
  identityCache = identity;
  return identity;
}

/**
 * 从 DSH 凭据库里捞 TeleAgent 登录态。
 *
 * 其它插件（dsh-connect-teleagent / dsh-codearts-auth）把登录态写成
 * `TELEAGENT_ACCESS_TOKEN` / `TELEAGENT_ACCOUNT_<HEX>` 这类记录，
 * 装过它们就不用重新登录一次。
 */
export async function readTeleagentFromCredentialStore() {
  let text;
  try {
    text = await readFile(TELEAGENT_CREDENTIALS_FILE, 'utf8');
  } catch {
    return undefined;
  }
  const store = parseSimpleYaml(text);
  const records = isRecord(store?.records) ? store.records : {};

  const candidates = [];
  // Jet Hub 账号池里被启用的那个账号优先。
  const preferred = await enabledJetHubRef();
  if (preferred !== undefined && isRecord(records[preferred])) candidates.push(preferred);
  for (const key of Object.keys(records)) {
    if (/^TELEAGENT_(ACCESS_TOKEN|ACCOUNT_[0-9A-F]+)$/.test(key)) candidates.push(key);
  }
  for (const key of candidates) {
    const payload = records[key]?.payload;
    const parsed = parseTeleagentRecordPayload(payload);
    if (parsed !== undefined) return parsed;
  }

  const deviceId = typeof records?.TELEAGENT_DEVICE_ID?.payload === 'string' ? records.TELEAGENT_DEVICE_ID.payload : '';
  const installId = typeof records?.TELEAGENT_INSTALL_ID?.payload === 'string' ? records.TELEAGENT_INSTALL_ID.payload : '';
  if (deviceId !== '' || installId !== '') return { token: '', deviceId, installId };
  return undefined;
}

/** 记录内容既可能是裸令牌，也可能是 JSON 字符串。 */
function parseTeleagentRecordPayload(payload) {
  if (typeof payload !== 'string' || payload.trim() === '') return undefined;
  const text = payload.trim();
  if (text.startsWith('{')) {
    try {
      const obj = JSON.parse(text);
      const token = typeof obj?.token === 'string' ? obj.token : '';
      if (!looksLikeTeleagentToken(token)) return undefined;
      return {
        token,
        deviceId: typeof obj.device_id === 'string' ? obj.device_id : typeof obj.deviceId === 'string' ? obj.deviceId : '',
        installId: typeof obj.install_id === 'string' ? obj.install_id : typeof obj.installId === 'string' ? obj.installId : '',
        accountId: typeof obj.account_id === 'string' ? obj.account_id : '',
        nickname: typeof obj.nickname === 'string' ? obj.nickname : '',
      };
    } catch {
      return undefined;
    }
  }
  if (!looksLikeTeleagentToken(text)) return undefined;
  return { token: text, deviceId: '', installId: '', accountId: '', nickname: '' };
}

/** Jet Hub 状态文件里标记为启用的 TeleAgent 账号记录名。 */
async function enabledJetHubRef() {
  try {
    const state = JSON.parse(await readFile(TELEAGENT_JET_HUB_STATE, 'utf8'));
    const rows = Array.isArray(state?.accounts) ? state.accounts : [];
    const row = rows.find((item) => item?.provider === 'teleagent' && item?.enabled !== false)
      ?? rows.find((item) => item?.provider === 'teleagent');
    const ref = row?.credentialRef;
    return typeof ref === 'string' && /^TELEAGENT_/.test(ref) ? ref : undefined;
  } catch {
    return undefined;
  }
}

/**
 * 本机已保存的 TeleAgent 登录态（本地优先）。
 *
 * 读得到就复用；读不到返回 undefined，由浏览器授权那条路接管。
 */
export async function resolveTeleagentLocal() {
  const stored = await readTeleagentFromCredentialStore();
  if (stored === undefined || stored.token === '') return undefined;
  const identity = await ensureTeleagentIdentity();
  return {
    token: stored.token,
    source: 'local',
    extra: {
      installId: stored.installId !== '' ? stored.installId : identity.installId,
      deviceId: stored.deviceId !== '' ? stored.deviceId : identity.deviceId,
      accountId: stored.accountId ?? '',
      nickname: stored.nickname ?? '',
    },
  };
}

/**
 * 从任意文本里找 TeleAgent 令牌（给「文本文件」这条兜底路径用）。
 *
 * 只认 `<tenant>:<JWT>` 这种明确形状，不去猜 JWT 片段 ——
 * 凭据库里还躺着别的插件的 token，认错了等于拿错账号。
 */
export function extractTeleagentLocal(text) {
  if (typeof text !== 'string' || text === '') return undefined;
  const match = /[A-Za-z0-9_-]{2,}:eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/.exec(text);
  if (match === null) return undefined;
  return match[0];
}

/* -------------------------------------------------------------- 小工具 */

/**
 * 只支持「两层缩进 + 标量」的 YAML 子集解析。
 *
 * 凭据库文件就是这个形状，为此引入一个 YAML 依赖不值得。
 */
export function parseSimpleYaml(text) {
  const root = {};
  const stack = [{ indent: -1, value: root }];
  for (const rawLine of String(text ?? '').split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (trimmed === '' || trimmed.startsWith('#')) continue;
    const indent = rawLine.length - rawLine.trimStart().length;
    const match = /^([^:]+):\s*(.*)$/.exec(trimmed);
    if (match === null) continue;
    const key = match[1].trim().replace(/^["']|["']$/g, '');
    const value = match[2].trim();
    while (stack.length > 1 && indent <= stack[stack.length - 1].indent) stack.pop();
    const parent = stack[stack.length - 1].value;
    if (value === '' || value === '{}' || value === '[]') {
      const child = {};
      parent[key] = child;
      stack.push({ indent, value: child });
    } else {
      parent[key] = value.replace(/^["'](.*)["']$/s, '$1');
    }
  }
  return root;
}

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 积分余额是字符串（上游用它避免浮点误差），两种都要认。 */
function looseNumber(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (trimmed === '') return undefined;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : undefined;
}

/** true/false、1/0 和它们的字符串形态都认。 */
function looseBoolean(value) {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value === 1 ? true : value === 0 ? false : undefined;
  if (typeof value === 'string') {
    const text = value.trim().toLowerCase();
    if (text === 'true' || text === '1') return true;
    if (text === 'false' || text === '0') return false;
  }
  return undefined;
}
