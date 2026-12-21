/**
 * AutoClaw（智谱桌面 Agent）的积分查询。
 *
 * 数据来源（AutoClaw 2 客户端 `dist/main.cjs` 实测）：
 * - 资产服务通过托管网关 `identity_gateway` 暴露，
 *   路径 `/agent-assetmgr/api/v2/wallets/credits/summary`，查询 `biz_app_id=autoclaw`；
 * - 响应是信封形：`{ code: 0, data: { server_time, total_balance, paid, reward } }`，
 *   `code` 非 0 表示业务失败（未登录是 410000）；
 * - 网关实测：`https://autoglm-acceleration-api.zhipuai.cn` 与
 *   `https://autoglm-api.zhipuai.cn` 都能命中该路径（未带凭据返回 410000「用户未登录」）。
 *
 * 签到也是同一套网关：
 * - `GET /asset-operation/api/v2/checkin/card`；
 * - `POST /asset-operation/api/v2/checkin/claim`（body `{ client_request_id }`）。
 * 但这两个接口额外校验**客户端签名**（`zwork.zhipu_client_sign`：先用握手拿会话私钥，
 * 再对请求签名）。插件没有客户端那种密钥，实测无签名请求返回 400002
 * 「请求签名校验失败」。所以签到不在插件里冒充可用，面板如实说明原因；
 * 积分查询不受影响（资产接口只校验登录态）。
 */

import { execFile } from 'node:child_process';
import { createDecipheriv } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { promisify } from 'node:util';

import { ChatAdapterError } from '../adapters/base-chat.mjs';

export const AUTOCLAW_API_BASE = 'https://autoglm-acceleration-api.zhipuai.cn';
export const AUTOCLAW_CREDITS_SUMMARY_PATH = '/agent-assetmgr/api/v2/wallets/credits/summary';
export const AUTOCLAW_CHECKIN_CARD_PATH = '/asset-operation/api/v2/checkin/card';
export const AUTOCLAW_CHECKIN_CLAIM_PATH = '/asset-operation/api/v2/checkin/claim';

/**
 * 本地登录态。
 *
 * 客户端把凭据写在两处，格式都是 Chromium safeStorage：`v10` + 12 字节 nonce +
 * AES-256-GCM 密文 + 16 字节 tag；密钥在各自 `Local State` 的
 * `os_crypt.encrypted_key` 里，由 Windows DPAPI 保护。DPAPI 只能在 Windows 上
 * 调 PowerShell 解，AES-GCM 用 Node 内置 crypto。
 *
 * 两处都读的原因：客户端升级/换目录后，旧目录里的 access token 已经过期
 * （实测 `AutoClaw-official` 那份 exp 已过，上游回 `410000 用户未登录`），
 * 而实际在用的那份在 `AutoClaw\auth.json`（exp 仍在未来）。只读一处就会
 * 「本地读到了、上游却判定未登录」，面板显示没登录。
 */
const AUTOCLAW_HOMES = ['AutoClaw-official', 'AutoClaw'].map((name) =>
  join(process.env.APPDATA ?? join(homedir(), 'AppData', 'Roaming'), name),
);
export const AUTOCLAW_LOCAL_PATHS = AUTOCLAW_HOMES.map((home) => join(home, 'accounts'));

/** 去掉客户端存下来的 `Bearer ` 前缀 —— 上游要的是裸 token，再拼一层会变成 `Bearer Bearer …`。 */
function stripBearer(value) {
  return typeof value === 'string' ? value.replace(/^Bearer\s+/i, '') : '';
}

/** 从 JWT 里读 exp（毫秒），读不到返回 undefined。 */
function tokenExp(token) {
  const part = String(token).split('.')[1];
  if (part === undefined) return undefined;
  try {
    const payload = JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
    return typeof payload?.exp === 'number' ? payload.exp * 1000 : undefined;
  } catch {
    return undefined;
  }
}

function psKeyScript(homeName) {
  return [
    'Add-Type -AssemblyName System.Security',
    `$ls = Get-Content (Join-Path $env:APPDATA '${homeName}\\Local State') -Raw | ConvertFrom-Json`,
    '$k = [Convert]::FromBase64String($ls.os_crypt.encrypted_key)',
    '$blob = New-Object byte[] ($k.Length - 5)',
    '[Array]::Copy($k, 5, $blob, 0, $blob.Length)',
    "$key = [Security.Cryptography.ProtectedData]::Unprotect($blob, $null, 'CurrentUser')",
    '[Convert]::ToBase64String($key)',
  ].join('; ');
}

/** 每个客户端目录一把 DPAPI 密钥，解开一次就缓存。 */
const keyCache = new Map();

async function readSafeStorageKey(home) {
  if (process.platform !== 'win32') return undefined;
  if (keyCache.has(home)) return keyCache.get(home);
  let key = undefined;
  try {
    const { stdout } = await promisify(execFile)(
      'powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', psKeyScript(basename(home))],
      { windowsHide: true, timeout: 15000 },
    );
    const decoded = Buffer.from(stdout.trim(), 'base64');
    key = decoded.length === 32 ? decoded : undefined;
  } catch {
    key = undefined;
  }
  keyCache.set(home, key);
  return key;
}

function decryptSafeStorage(value, key) {
  // 既可能是 accounts/*.enc 的 Buffer，也可能是 auth.json 里 `enc:v10…` 的字符串。
  const buffer = typeof value === 'string' ? Buffer.from(value.startsWith('enc:') ? value.slice(4) : value, 'base64') : value;
  if (buffer.length < 3 + 12 + 16) return undefined;
  if (buffer.subarray(0, 3).toString('latin1') !== 'v10') return undefined;
  const nonce = buffer.subarray(3, 15);
  const tag = buffer.subarray(buffer.length - 16);
  const ciphertext = buffer.subarray(15, buffer.length - 16);
  const decipher = createDecipheriv('aes-256-gcm', key, nonce);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
}

/** 把一份登录态里的 access token 收进候选池（统一去掉 `Bearer ` 前缀）。 */
function pushCandidate(candidates, parsed, updated) {
  if (parsed === null || typeof parsed !== 'object') return;
  const token = stripBearer(parsed.accessToken ?? parsed.token);
  if (token === '') return;
  candidates.push({ token, exp: tokenExp(token), updated });
}

/**
 * 从本机 AutoClaw 登录态里读 access token（多账号 / 多目录时取未过期的那一份）。
 * 解不出来就返回 undefined，交给浏览器授权兜底。
 *
 * 优先取 exp 还在未来的令牌：旧目录里的 access token 可能已经过期，那种情况下
 * 「读到了」不等于「能用」。全部过期时退回 updatedAt 最新的，让面板至少显示一个
 * 明确原因，而不是静默当作未配置。
 */
export async function extractAutoclawLocal() {
  const candidates = [];

  for (const home of AUTOCLAW_HOMES) {
    const key = await readSafeStorageKey(home);
    if (key === undefined) continue;

    // 形态一：accounts/<hash>/account-credentials.enc（safeStorage 密文）。
    let accounts = [];
    try {
      accounts = (await readdir(join(home, 'accounts'), { withFileTypes: true })).filter((entry) => entry.isDirectory());
    } catch {
      accounts = [];
    }
    for (const account of accounts) {
      try {
        const buffer = await readFile(join(home, 'accounts', account.name, 'account-credentials.enc'));
        const plain = decryptSafeStorage(buffer, key);
        if (plain === undefined) continue;
        const parsed = JSON.parse(plain);
        pushCandidate(candidates, parsed, Date.parse(parsed?.updatedAt) || 0);
      } catch {
        // 单个账号解不开就换下一个。
      }
    }

    // 形态二：auth.json / token-cache.json（token 是 `enc:v10…` 密文字符串）。
    for (const fileName of ['auth.json', 'token-cache.json']) {
      try {
        const parsed = JSON.parse(await readFile(join(home, fileName), 'utf8'));
        const encrypted = typeof parsed.token === 'string' ? parsed.token : typeof parsed.accessToken === 'string' ? parsed.accessToken : undefined;
        const plain = typeof encrypted === 'string' ? decryptSafeStorage(encrypted, key) : undefined;
        if (plain === undefined || plain === '') continue;
        pushCandidate(candidates, { token: plain }, Date.parse(parsed?.updatedAt) || 0);
      } catch {
        // 这份读不到就试下一份。
      }
    }
  }

  if (candidates.length === 0) return undefined;
  const now = Date.now();
  const live = candidates.filter((candidate) => candidate.exp === undefined || candidate.exp > now);
  const pool = live.length > 0 ? live : candidates;
  const best = pool.reduce((a, b) => (b.updated > a.updated ? b : a), pool[0]);
  return { token: best.token, source: 'autoclaw-local' };
}

/** 面板上显示的「为什么不能签到」——比留空更有用。 */
export const AUTOCLAW_CHECKIN_UNAVAILABLE_REASON =
  'AutoClaw 签到接口要求客户端签名（无签名请求返回 400002），插件无法伪造，请在 AutoClaw 客户端内签到；积分查询不受影响。';

/** 资产接口只要登录态，不需要客户端签名。 */
export function autoclawHeaders(credential) {
  return {
    authorization: `Bearer ${credential.token}`,
    accept: 'application/json',
  };
}

/**
 * 统一请求：把信封里的业务码翻成异常。
 *
 * 410000 = 未登录 / 登录态失效；650301~650304 是签到域的拒绝码。
 */
export async function autoclawRequest(url, init, label, context) {
  const credential = context?.credential;
  if (credential === undefined || typeof credential.token !== 'string' || credential.token === '') {
    throw new ChatAdapterError(`${label} 未配置 AutoClaw 登录态`, 'NO_CREDENTIAL');
  }

  const headers = {
    ...(init?.headers ?? {}),
    ...autoclawHeaders(credential),
  };

  let response;
  try {
    response = await fetch(url, { ...init, headers });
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

  if (response.status === 401 || response.status === 403) {
    throw new ChatAdapterError(`${label} 登录态已失效，请重新登录 AutoClaw`, 'AUTH', response.status);
  }
  if (!response.ok) {
    throw new ChatAdapterError(`${label} 返回 ${response.status}: ${text.slice(0, 200)}`, `HTTP_${response.status}`, response.status);
  }

  const code = typeof payload?.code === 'number' ? payload.code : undefined;
  if (code !== undefined && code !== 0) {
    const message = typeof payload?.msg === 'string' ? payload.msg : String(code);
    const kind = code === 410000 ? 'AUTH' : `UPSTREAM_${code}`;
    throw new ChatAdapterError(`${label}: ${message}`, kind);
  }
  return payload;
}

function numberOr(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/**
 * 积分汇总 → 插件用量形状。
 *
 * `paid` / `reward` 各带 `balance` / `used_amount` / `initial_amount`，
 * 总额直接取信封的 `total_balance`（客户端也是这么算的）。
 */
export function parseAutoclawUsage(payload) {
  const data = payload?.data ?? {};
  const total = numberOr(data.total_balance);
  const paid = data.paid !== null && typeof data.paid === 'object' ? data.paid : undefined;
  const reward = data.reward !== null && typeof data.reward === 'object' ? data.reward : undefined;
  const paidBalance = numberOr(paid?.balance);
  const rewardBalance = numberOr(reward?.balance);
  const consumed =
    (numberOr(paid?.used_amount) ?? 0) + (numberOr(reward?.used_amount) ?? 0) || undefined;

  return {
    total: total ?? (paidBalance !== undefined || rewardBalance !== undefined ? (paidBalance ?? 0) + (rewardBalance ?? 0) : undefined),
    unit: 'credits',
    consumed,
    balance: {
      total: total,
      cash: paidBalance,
      gift: rewardBalance,
    },
  };
}

/** 签到卡片：`claim_status` 为 claimed/processing 时视为今日已签。 */
export function parseAutoclawCheckinStatus(payload) {
  const data = payload?.data ?? {};
  const status = typeof data.claim_status === 'string' ? data.claim_status : '';
  const checkedIn = status === 'claimed' || status === 'processing';
  const claimable = numberOr(data.total_claimable_amount);
  const claimed = numberOr(data.claimed_amount);
  const daily = data.daily !== null && typeof data.daily === 'object' ? data.daily : undefined;
  const dailyAmount = numberOr(daily?.amount);

  return {
    enabled: data.card_visible !== false,
    checkedIn,
    credits: checkedIn ? claimed ?? dailyAmount : claimable ?? dailyAmount,
  };
}

/** 领取签到（保留实现；实际受客户端签名限制，catalog 里不开放）。 */
export async function claimAutoclawCheckin(credential, signal, context) {
  const body = JSON.stringify({ client_request_id: crypto.randomUUID() });
  const payload = await context.request(
    context.claimUrl,
    { method: 'POST', headers: { 'content-type': 'application/json' }, body, signal },
    'AutoClaw 签到领取',
    { credential, signal, commit: context.commit },
  );
  const data = payload?.data ?? {};
  const result = data.result ?? {};
  return {
    claimed: result.ok === true ? true : false,
    message: typeof result.failure === 'string' ? result.failure : '',
  };
}
