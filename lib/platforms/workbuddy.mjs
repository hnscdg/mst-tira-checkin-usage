/**
 * WorkBuddy 私有接口的最小实现，借鉴 dsh-connect-workbuddy 的实测契约：
 * - 凭据读它自己的 vault（~/.dsh/workbuddy-vault/<region>/<accountId>.json）
 * - 签到状态 / 领取 / 积分走 www.codebuddy.cn 的 /v2/billing/meter/*
 * - 请求头按它的 balanced 形状补齐，避免被网关当成裸 HTTP 客户端
 *
 * 不复制整条账号池/刷新链；只做本插件需要的只读状态、领取和积分快照。
 */

import { createHash } from 'node:crypto';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

const dshHome = process.env.DSH_HOME ?? join(homedir(), '.dsh');
const VAULT = join(dshHome, 'workbuddy-vault');
const BILLING = 'https://www.codebuddy.cn';
const CHAT = 'https://copilot.tencent.com';
const UA = 'WorkBuddy/5.8.3 WorkBuddy/5.8.3 CLI/2.161.0';
const SALT_PATH = join(dshHome, '.workbuddy-device.json');

function numberOr(value, fallback = 0) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number.parseFloat(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}

/** vault 里一个账号的文档；只认 dsh-connect-workbuddy 写的版本 1 形状。 */
function readVaultDocument(text) {
  if (typeof text !== 'string' || text === '') return undefined;
  try {
    const doc = JSON.parse(text);
    if (doc?.version !== 1 || doc?.auth === undefined || doc?.account === undefined) return undefined;
    const auth = doc.auth;
    const account = doc.account;
    const token = typeof auth.accessToken === 'string' ? auth.accessToken : '';
    if (token === '') return undefined;
    return {
      accessToken: token,
      refreshToken: typeof auth.refreshToken === 'string' ? auth.refreshToken : '',
      expiresAtMs: numberOr(auth.expiresAt, 0) * 1000,
      refreshExpiresAtMs: numberOr(auth.refreshExpiresAt, 0) * 1000,
      lastRefreshAtMs: numberOr(auth.lastRefreshTime, 0) * 1000,
      domain: typeof auth.domain === 'string' && auth.domain !== '' ? auth.domain : 'www.codebuddy.cn',
      uid: typeof account.uid === 'string' ? account.uid : '',
      uin: typeof account.uin === 'string' ? account.uin : '',
      nickname: typeof account.nickname === 'string' ? account.nickname : '',
      accountId: typeof doc.accountId === 'string' ? doc.accountId : '',
      refreshedAtMs: numberOr(doc.refreshedAtMs, 0),
      filePath: undefined,
    };
  } catch {
    return undefined;
  }
}

async function readVaultFile(path) {
  try {
    const credential = readVaultDocument(await readFile(path, 'utf8'));
    if (credential !== undefined) credential.filePath = path;
    return credential;
  } catch {
    return undefined;
  }
}

/** 选最近刷新过的 CN 账号；没有 CN 时退回 global。 */
export async function resolveWorkBuddyVaultCredential() {
  let best;
  for (const region of ['cn', 'global']) {
    let entries;
    try {
      entries = await readdir(join(VAULT, region));
    } catch {
      continue;
    }
    for (const name of entries) {
      if (!/^[0-9a-f]{24}\.json$/u.test(name)) continue;
      const credential = await readVaultFile(join(VAULT, region, name));
      if (credential === undefined) continue;
      if (best === undefined || credential.refreshedAtMs > best.refreshedAtMs) best = credential;
    }
    if (best !== undefined) break;
  }
  if (best === undefined) return undefined;

  // token 临近过期时尝试刷新一次；刷新成功就写回 vault，保持与另一个插件一致。
  if (best.expiresAtMs > 0 && best.expiresAtMs - Date.now() < 60_000) {
    const refreshed = await refreshWorkBuddyToken(best);
    if (refreshed !== undefined) best = refreshed;
  }
  return {
    token: best.accessToken,
    source: 'local',
    extra: best,
  };
}

async function refreshWorkBuddyToken(credential) {
  if (credential.refreshToken === '') return undefined;
  try {
    const response = await fetch(`${CHAT}/v2/plugin/auth/token/refresh`, {
      method: 'POST',
      headers: {
        Accept: 'application/json, text/plain, */*',
        'X-Requested-With': 'XMLHttpRequest',
        Origin: BILLING,
        Referer: `${BILLING}/`,
        'User-Agent': UA,
        'X-Refresh-Token': credential.refreshToken,
        'X-Auth-Refresh-Source': 'workbuddy',
      },
      signal: AbortSignal.timeout(10_000),
    });
    const payload = await response.json();
    if (!response.ok || payload?.code !== 0) return undefined;
    const data = payload.data ?? {};
    const accessToken = typeof data.accessToken === 'string' ? data.accessToken : '';
    if (accessToken === '') return undefined;
    const now = Date.now();
    const next = {
      ...credential,
      accessToken,
      refreshToken: typeof data.refreshToken === 'string' && data.refreshToken !== '' ? data.refreshToken : credential.refreshToken,
      expiresAtMs: typeof data.expiresIn === 'number' ? now + data.expiresIn * 1000 : credential.expiresAtMs,
      refreshExpiresAtMs: typeof data.refreshExpiresIn === 'number' ? now + data.refreshExpiresIn * 1000 : credential.refreshExpiresAtMs,
      lastRefreshAtMs: now,
      refreshedAtMs: now,
      domain: typeof data.domain === 'string' && data.domain !== '' ? data.domain : credential.domain,
    };
    if (credential.filePath !== undefined) {
      const document = {
        version: 1,
        accountId: next.accountId,
        refreshedAtMs: next.refreshedAtMs,
        auth: {
          accessToken: next.accessToken,
          refreshToken: next.refreshToken,
          expiresAt: Math.floor(next.expiresAtMs / 1000),
          refreshExpiresAt: Math.floor(next.refreshExpiresAtMs / 1000),
          lastRefreshTime: Math.floor(next.lastRefreshAtMs / 1000),
          domain: next.domain,
        },
        account: {
          uid: next.uid,
          uin: next.uin,
          nickname: next.nickname,
        },
      };
      await writeFile(credential.filePath, `${JSON.stringify(document, null, 2)}\n`, 'utf8').catch(() => {});
    }
    return next;
  } catch {
    return undefined;
  }
}

/** 从本机设备盐派生一对稳定的设备 id，和 dsh-connect-workbuddy 同算法。 */
async function deviceIdentity(uid) {
  if (uid === '') return {};
  try {
    const salt = JSON.parse(await readFile(SALT_PATH, 'utf8'))?.salt;
    if (typeof salt !== 'string' || salt === '') return {};
    const derive = (purpose) => createHash('sha256')
      .update(`dsh-connect-workbuddy/device/v1\0${salt}\0${purpose}\0${uid}`, 'utf8')
      .digest('hex')
      .slice(0, 36);
    return { 'X-Machine-ID': derive('machine'), 'X-Session-ID': derive('session') };
  } catch {
    return {};
  }
}

/** 与 dsh-connect-workbuddy 的 balanced 档对齐的 billing 请求头。 */
export async function workBuddyHeaders(credential) {
  const extra = credential?.extra ?? {};
  const domain = extra.domain ?? 'www.codebuddy.cn';
  const origin = domain.startsWith('http') ? domain.replace(/\/$/u, '') : `https://${domain}`;
  return {
    Authorization: `Bearer ${credential.token}`,
    Accept: 'application/json',
    'Content-Type': 'application/json',
    'User-Agent': UA,
    'X-Requested-With': 'XMLHttpRequest',
    'X-CodeBuddy-Request': '1',
    'Accept-Language': 'zh-CN',
    Origin: origin,
    Referer: `${origin}/`,
    'X-User-Id': extra.uid ?? '',
    'X-Domain': domain,
    'X-Agent-Purpose': 'conversation',
    'X-IDE-Name': 'WorkBuddy',
    'X-IDE-Type': 'WorkBuddy',
    'X-IDE-Version': '5.8.3',
    'X-Product': 'WorkBuddy',
    ...await deviceIdentity(extra.uid ?? ''),
  };
}

/** 签到状态：只认 code 0，字段与 dsh-connect-workbuddy 实测一致。 */
export function parseWorkBuddyCheckinStatus(payload) {
  const data = payload?.data ?? {};
  return {
    enabled: data.active === true,
    checkedIn: data.today_checked_in === true,
    credits: numberOr(data.today_credit ?? data.daily_credit, 0),
    streakDays: numberOr(data.streak_days, 0),
  };
}

/** 领取结果；上游 code 非 0 由通用适配器的 code 判定处理。 */
export function parseWorkBuddyClaim(payload) {
  const data = payload?.data ?? {};
  return {
    credit: numberOr(data.credit, 0),
    streakDays: numberOr(data.streak_days, 0),
  };
}

function formatLocal(date) {
  const pad = (value) => String(value).padStart(2, '0');
  return [
    date.getFullYear(),
    pad(date.getMonth() + 1),
    pad(date.getDate()),
  ].join('-') + ' ' + [pad(date.getHours()), pad(date.getMinutes()), pad(date.getSeconds())].join(':');
}

/** 积分包查询的请求体：与 dsh-connect-workbuddy 的窗口一致。 */
export function workBuddyUsageBody() {
  const now = new Date();
  const end = new Date(now.getTime() + 3_185_136_000_000);
  return JSON.stringify({
    PageNumber: 1,
    PageSize: 100,
    ProductCode: 'p_tcaca',
    Status: [0, 3],
    PackageEndTimeRangeBegin: formatLocal(now),
    PackageEndTimeRangeEnd: formatLocal(end),
  });
}

/** 积分：只累加未过期且还有剩余的权益包。 */
export function parseWorkBuddyUsage(payload) {
  const data = payload?.data?.Response?.Data ?? {};
  const accounts = Array.isArray(data.Accounts) ? data.Accounts : [];
  const now = Date.now();
  let total = 0;
  let limit = 0;
  let consumed = 0;
  for (const row of accounts) {
    if (row === null || typeof row !== 'object') continue;
    const precise = (key) => {
      const raw = row[`${key}Precise`];
      if (typeof raw === 'string' && raw.trim() !== '') {
        const parsed = Number.parseFloat(raw);
        if (Number.isFinite(parsed)) return parsed;
      }
      return numberOr(row[key], 0);
    };
    const monthly = numberOr(row.CapacityType, 0) === 4;
    const size = precise('CycleCapacitySize') || precise('CapacitySize');
    const remainField = row.CycleCapacityRemain !== undefined || row.CycleCapacityRemainPrecise !== undefined
      ? 'CycleCapacityRemain'
      : 'CapacityRemain';
    const remain = Math.max(0, precise(remainField));
    const expiry = Date.parse(typeof row.ExpiredTime === 'string' ? row.ExpiredTime : '');
    const cycleEnd = Date.parse(typeof row.CycleEndTime === 'string' ? row.CycleEndTime : '');
    const expiryMs = monthly ? undefined : (Number.isNaN(expiry) ? undefined : expiry) ?? (Number.isNaN(cycleEnd) ? undefined : cycleEnd);
    if (!monthly && (remain <= 0 || (expiryMs !== undefined && expiryMs <= now))) continue;
    const used = Math.max(0, size - remain);
    total += remain;
    limit += size;
    consumed += used;
  }
  return { total, limit, consumed };
}
