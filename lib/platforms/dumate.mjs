/**
 * DuMate（百度搭子 / 千帆桌面版）的产品常量与私有协议实现。
 *
 * DuMate 是百度千帆的桌面客户端（内部名 `qianfan-desktop-app`，Electron）。
 * 它的积分与签到不在对话网关上，而在 **BCE 控制台**（console.bce.baidu.com）：
 * 客户端登录百度账号后，用控制台的会话 cookie 调 `/api/dumate/points/*`。
 * 这套接口不签名，只认 **cookie + csrftoken 头**：
 *
 * - `Cookie`        —— console.bce.baidu.com 的完整 cookie（关键的登录态是 `BDUSS`）
 * - `csrftoken`     —— **取值就是 `bce-user-info` 这条 cookie 的值**（去引号），作为请求头回传
 *   （这是上游 `extractCsrfToken` 的实现，不是猜测）
 * - 其余是描述客户端形状的头（`X-Dumate-Client-Type: desktop` 等），不参与鉴权
 *
 * ── 积分协议（2026-12，从客户端前端产物实测提取）──────────────────────────
 * - 可用积分：`GET api/dumate/points/quota_overview?timezone=<IANA>&clientType=desktop`
 *   → `result.totalPoints` / `result.usedPoints`（都是**字符串**，避免浮点误差）
 *   → 可用 = totalPoints − usedPoints；套餐在 `result.subscription[]`（status=active）
 * - 每日登录签到：`GET api/dumate/points/loginBonusInfo`
 *   → `result.hasIssued`（今天领了没有）、`result.signInDays`（YYYY-MM-DD 列表）、
 *     `result.totalTimes` / `result.totalPoints`（累计次数 / 累计签到积分）
 *   → 领取：`POST api/dumate/points/loginBonus`，空对象 `{}`；领取额由服务端定
 *     （当前版本 500/天，桌面端弹的 toast 写死了这个数，别把它当协议事实）
 * - 响应外层是 `{code, message, result}`，`code === 0` 才算成功；
 *   部分老接口用 `success: true`，两种都认。
 * - 登录态失效的表现：HTTP 302 跳 `login.bce.baidu.com`，或 HTTP 401。
 */

import { createDecipheriv } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

const home = homedir();
const appData = process.env.APPDATA ?? join(home, 'AppData', 'Roaming');

/** BCE 控制台根地址：积分与签到都从这里走。 */
export const DUMATE_CONSOLE_BASE = 'https://console.bce.baidu.com';

/** 可用积分总览。 */
export const DUMATE_QUOTA_OVERVIEW_PATH = '/api/dumate/points/quota_overview';

/** 每日登录签到：状态查询。 */
export const DUMATE_LOGIN_BONUS_INFO_PATH = '/api/dumate/points/loginBonusInfo';

/** 每日登录签到：领取。 */
export const DUMATE_LOGIN_BONUS_PATH = '/api/dumate/points/loginBonus';

/** 用户信息（登录态自检用）。 */
export const DUMATE_USER_INFO_PATH = '/api/dumate/user/info';

/** 桌面客户端版本号：只进描述性请求头，让请求看起来像客户端发的。 */
export const DUMATE_APP_VERSION = '1.0.103';

/** 登录态失效时控制台会 302 跳到这里。 */
export const DUMATE_LOGIN_HOST = 'login.bce.baidu.com';

export const DUMATE_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 '
  + '(KHTML, like Gecko) Chrome/149.0.0.0 Safari/537.36';

/**
 * DuMate 桌面客户端的数据目录。
 *
 * Electron 的 userData 落在 `%APPDATA%/<产品名>`；产品名是 DuMate，
 * 但保险起见把内部名 qianfan-desktop-app 也排进来。
 */
export function dumateDataDirs() {
  return [join(appData, 'DuMate'), join(appData, 'qianfan-desktop-app')];
}

/** 本地登录态候选路径（auth.json 加密 cookie + 它的密钥文件）。 */
export function dumateLocalPaths() {
  return dumateDataDirs().flatMap((dir) => [join(dir, 'auth.json'), join(dir, '.cookie-key')]);
}

/* ---------------------------------------------------------------- 凭据解析 */

/** 从 cookie 头文本里解析出 name → value。 */
export function parseDumateCookieMap(text) {
  const map = {};
  for (const pair of String(text ?? '').split(';')) {
    const trimmed = pair.trim();
    if (trimmed === '') continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const name = trimmed.slice(0, eq).trim();
    const value = trimmed.slice(eq + 1).trim();
    if (name === '') continue;
    map[name] = value;
  }
  return map;
}

/** BDUSS 是百度账号的登录态，没有它其它都免谈。 */
export function looksLikeBduss(value) {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{24,}$/.test(value.trim());
}

/** csrf 的取值规则与上游一致：bce-user-info 的值，去掉首尾引号。 */
function stripQuotes(value) {
  return String(value ?? '').replace(/^["']|["']+$/g, '');
}

/**
 * 校验粘贴的 cookie 并抽出 csrftoken。
 *
 * 粘贴路径**原样保留**用户给的 cookie 串（DevTools 复制出来的就是合法请求头），
 * 只做两件事：确认 BDUSS 在里面、把 bce-user-info 的值抽出来当 csrftoken。
 * 只有散件（BDUSS 值 + csrftoken 值）才需要拼。
 */
export function buildDumateCredential({ cookie, bduss, csrftoken } = {}) {
  if (looksLikeBduss(bduss)) {
    const csrf = stripQuotes(csrftoken ?? '');
    return {
      token: `BDUSS=${bduss.trim()}${csrf === '' ? '' : `; bce-user-info=${csrf}`}`,
      ...(csrf === '' ? {} : { extra: { csrftoken: csrf } }),
    };
  }
  const text = String(cookie ?? '').trim();
  const map = parseDumateCookieMap(text);
  if (!looksLikeBduss(map.BDUSS)) {
    throw new Error('DuMate 登录态里没有 BDUSS（百度账号的会话 cookie），请复制完整 cookie');
  }
  const csrf = stripQuotes(map['bce-user-info'] ?? csrftoken ?? '');
  return {
    token: text,
    ...(csrf === '' ? {} : { extra: { csrftoken: csrf } }),
  };
}

/**
 * 解析用户粘贴的登录材料。
 *
 * 接受三种写法：
 * 1. 整串 cookie（含 `BDUSS=`；推荐把 console.bce.baidu.com 的 cookie 全量复制，
 *    这样 `bce-user-info` 也在里面，POST 才不会撞 CSRF）
 * 2. `BDUSS 值|csrftoken 值`（两段裸值，用 `|` 分隔）
 * 3. 带 `Cookie:` 前缀的整行粘贴
 */
export function parseDumateGrant(raw) {
  const text = String(raw ?? '').trim();
  if (text === '') return undefined;

  // "Cookie: xxx" 这种整行粘贴：把前缀去掉。
  const marker = text.toLowerCase().indexOf('cookie:');
  const body = marker >= 0 ? text.slice(marker + 7).trim() : text;

  const segments = body.split('|').map((part) => part.trim()).filter((part) => part !== '');
  if (segments.length >= 2) {
    // 全带等号：按 cookie 片段拼回去。
    if (segments.every((part) => part.includes('='))) {
      return buildDumateCredential({ cookie: segments.join('; ') });
    }
    // 两段裸值：BDUSS 值 + csrftoken 值。
    if (segments.length === 2 && looksLikeBduss(segments[0]) && !segments[1].includes('=')) {
      return buildDumateCredential({ bduss: segments[0], csrftoken: segments[1] });
    }
  }

  if (looksLikeBduss(body)) {
    return buildDumateCredential({ bduss: body });
  }

  if (/BDUSS\s*=/i.test(body)) {
    return buildDumateCredential({ cookie: body.split(/\r?\n/)[0].trim() });
  }

  throw new Error(
    '认不出 DuMate 登录态：请整串复制 console.bce.baidu.com 的 cookie'
    + '（开发者工具 → Application → Cookies，需含 BDUSS 与 bce-user-info），'
    + '或按 `BDUSS 值|csrftoken 值` 粘贴。',
  );
}

/** 从任意文本里捞 DuMate 登录态（「文本文件」兜底路径用）。 */
export function extractDumateLocal(text) {
  if (typeof text !== 'string' || text === '') return undefined;
  const bduss = /(?:^|[\s;"])BDUSS\s*=\s*([A-Za-z0-9_-]{24,})/.exec(text);
  if (bduss === null) return undefined;
  const csrf = /(?:^|[\s;"])bce-user-info\s*=\s*("?)([^"';\s]{8,})\1/.exec(text);
  try {
    return buildDumateCredential({
      cookie: `BDUSS=${bduss[1]}`,
      csrftoken: csrf === null ? '' : csrf[2],
    });
  } catch {
    return undefined;
  }
}

/* ------------------------------------------------------- 本地客户端登录态 */

/**
 * 读 DuMate 桌面客户端落盘的登录态。
 *
 * 客户端把会话 cookie 数组用 AES-256-GCM 加密后存进 userData 的 `auth.json`
 * （electron-store），密钥是**明文**放在同目录 `.cookie-key` 的 32 字节
 * —— 这与上游 `lib/crypto/cookie.js` 的约定一致（base64(iv(12)||tag(16)||密文)）。
 * 两个文件都在本机用户目录里，插件能直接读，不需要驱动客户端。
 *
 * 读不到（客户端没装/没登录过）返回 undefined，由浏览器授权接管，不算失败。
 */
export async function resolveDumateLocal() {
  for (const dir of dumateDataDirs()) {
    const resolved = await readDumateAuthStore(dir).catch(() => undefined);
    if (resolved !== undefined) {
      return { ...resolved, source: 'local' };
    }
  }
  return undefined;
}

/** 读一个数据目录：auth.json + .cookie-key → 凭据。 */
async function readDumateAuthStore(dir) {
  let rawStore;
  let key;
  try {
    [rawStore, key] = await Promise.all([readFile(join(dir, 'auth.json'), 'utf8'), readFile(join(dir, '.cookie-key'))]);
  } catch {
    return undefined;
  }
  if (key.length !== 32) return undefined;

  let store;
  try {
    store = JSON.parse(rawStore);
  } catch {
    return undefined;
  }
  const encoded = typeof store?.cookies === 'string' ? store.cookies : typeof store?.cookies?.value === 'string' ? store.cookies.value : '';
  if (encoded === '') return undefined;

  const cookies = decryptDumateCookieBlob(encoded, key);
  if (cookies === undefined) return undefined;
  return dumateCredentialFromCookies(cookies, 'console.bce.baidu.com');
}

/** AES-256-GCM 解密客户端的 cookie 载荷（格式见文件头注释）。 */
export function decryptDumateCookieBlob(encoded, key) {
  try {
    const blob = Buffer.from(String(encoded ?? ''), 'base64');
    if (blob.length <= 12 + 16 || key?.length !== 32) return undefined;
    const iv = blob.subarray(0, 12);
    const tag = blob.subarray(12, 28);
    const ciphertext = blob.subarray(28);
    const decipher = createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
    const parsed = JSON.parse(plaintext);
    return Array.isArray(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

/**
 * 从 cookie 对象数组拼出「发往 console.bce.baidu.com」的凭据。
 *
 * 域名匹配与取值规则照抄上游 `buildCookieHeader` / `extractCsrfToken`：
 * - cookie 的 domain 是 host 的后缀（前导点忽略）才算命中；
 * - 值里带特殊字符的要用双引号包起来；
 * - csrftoken = bce-user-info 的值。
 */
export function dumateCredentialFromCookies(cookies, hostname = 'console.bce.baidu.com') {
  const rows = Array.isArray(cookies) ? cookies : [];
  const nowSec = Date.now() / 1000;
  const matched = rows.filter((row) => {
    if (typeof row?.name !== 'string' || row.name === '' || typeof row?.value !== 'string') return false;
    if (typeof row.expirationDate === 'number' && row.expirationDate <= nowSec) return false;
    const domain = String(row.domain ?? '').replace(/^\./, '');
    if (domain === '') return true;
    return hostname === domain || hostname.endsWith(`.${domain}`);
  });
  const header = matched
    .map((row) => {
      let value = stripQuotes(row.value);
      if (/[:|;=\s]/.test(value)) value = `"${value}"`;
      return `${row.name}=${value}`;
    })
    .join('; ');
  const csrfRow = matched.find((row) => row.name === 'bce-user-info');
  const csrf = csrfRow === undefined ? '' : stripQuotes(csrfRow.value);
  if (!/BDUSS=/.test(header)) return undefined;
  return {
    token: header,
    ...(csrf === '' ? {} : { extra: { csrftoken: csrf } }),
  };
}

/* ------------------------------------------------------------------ 请求头 */

/**
 * 完整请求头：cookie + csrftoken + 客户端形状。
 *
 * `csrftoken` 头的取值就是 `bce-user-info` cookie 的值 —— 上游
 * `bceConsoleRequest` 对每个请求都这么带，POST 少了它会被 CSRF 拦下。
 */
export function buildDumateHeaders(credential) {
  const extra = credential?.extra ?? {};
  const cookie = credential?.token ?? '';
  if (cookie === '') throw new Error('DuMate 未配置凭据');
  const csrf = extra.csrftoken ?? extractCsrfFromCookie(cookie);
  return {
    Accept: 'application/json',
    'Content-Type': 'application/json',
    Cookie: cookie,
    Origin: DUMATE_CONSOLE_BASE,
    Referer: `${DUMATE_CONSOLE_BASE}/`,
    'User-Agent': DUMATE_USER_AGENT,
    'X-Dumate-Client-Type': 'desktop',
    'dumate-version': DUMATE_APP_VERSION,
    'X-Requested-With': 'XMLHttpRequest',
    ...(csrf === '' ? {} : { csrftoken: csrf }),
  };
}

/** 平台目录用的鉴权头。 */
export function dumateHeaders(credential) {
  return buildDumateHeaders(credential);
}

/** 从 cookie 头文本里抠 csrftoken（bce-user-info）。 */
export function extractCsrfFromCookie(cookieText) {
  const value = parseDumateCookieMap(cookieText)['bce-user-info'];
  return value === undefined ? '' : stripQuotes(value);
}

/* ---------------------------------------------------------------- 请求封装 */

/**
 * 控制台请求。
 *
 * 上游把业务状态放在 JSON 里（HTTP 200 + code != 0 表示出错），
 * 登录态失效表现为 302 跳登录页或 401 —— 都要转成异常，调用方才不会把
 * 「登录态失效」当成正常数据。
 */
export async function dumateRequest(url, init = {}, label = 'DuMate', context = {}) {
  const signal = init?.signal ?? context?.signal;
  let response;
  try {
    response = await fetch(url, { ...init, signal: signal ?? AbortSignal.timeout(20_000) });
  } catch (error) {
    throw new Error(`${label} 请求失败: ${error?.message ?? error}`);
  }

  // 30x 跳到登录页 = 登录态失效；跳别处按普通错误处理。
  if (response.status === 301 || response.status === 302) {
    const location = response.headers.get('location') ?? '';
    if (location !== '' && new URL(location, DUMATE_CONSOLE_BASE).hostname === DUMATE_LOGIN_HOST) {
      throw new Error('DuMate 登录态已失效，请在插件面板里重新登录');
    }
    throw new Error(`${label} 返回重定向 ${response.status}: ${location.slice(0, 200)}`);
  }

  const text = await response.text().catch(() => '');
  if (response.status === 401) {
    throw new Error('DuMate 登录态已失效，请在插件面板里重新登录');
  }
  if (response.status === 403) {
    throw new Error(
      'DuMate 请求被拒绝（403）：多半是 cookie 里缺 bce-user-info（csrftoken），请整串重新复制 console.bce.baidu.com 的 cookie',
    );
  }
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
  const success = payload?.success;
  const failed =
    (typeof code === 'number' && code !== 0 && code !== 200)
    || (typeof success === 'boolean' && success === false);
  if (failed) {
    throw new Error(`${label} 业务码 ${code}${success === false ? '（success=false）' : ''}: ${payload?.message ?? payload?.msg ?? '无说明'}`);
  }
  return payload;
}

/** 控制台 GET 的便捷入口。 */
async function dumateGet(path, { credential, signal, label } = {}) {
  return dumateRequest(
    `${DUMATE_CONSOLE_BASE}${path}`,
    { method: 'GET', headers: buildDumateHeaders(credential) },
    label ?? `DuMate ${path}`,
    { credential, signal },
  );
}

/** 控制台 POST 的便捷入口。 */
async function dumatePost(path, body, { credential, signal, label } = {}) {
  return dumateRequest(
    `${DUMATE_CONSOLE_BASE}${path}`,
    { method: 'POST', headers: buildDumateHeaders(credential), body: JSON.stringify(body ?? {}) },
    label ?? `DuMate ${path}`,
    { credential, signal },
  );
}

/** 外层响应 → result；code=200（老网关）也算成功。 */
export function dumateResultOf(payload) {
  if (payload === null || typeof payload !== 'object') return undefined;
  if (typeof payload.success === 'boolean' && payload.success === false) return undefined;
  if (typeof payload.code === 'number' && payload.code !== 0 && payload.code !== 200) return undefined;
  return payload.result !== undefined ? payload.result : payload.data;
}

/* -------------------------------------------------------------------- 解析 */

/**
 * 每日登录签到状态。
 *
 * `hasIssued` 是上游给的字段；`signInDays` 是已领日期列表（YYYY-MM-DD），
 * 两者互为校验 —— hasIssued 没给时按「今天在不在列表里」判断。
 */
export function parseDumateCheckinStatus(payload) {
  const result = dumateResultOf(payload) ?? {};
  const checkedIn = looseBoolean(result.hasIssued) === true || todayInSignInDays(result.signInDays);
  return {
    enabled: true,
    checkedIn,
    credits: looseNumber(result.points ?? result.amount ?? result.todayPoints ?? result.reward),
    streakDays: looseNumber(result.totalTimes) ?? 0,
    totalCredits: looseNumber(result.totalPoints) ?? 0,
    signInDays: Array.isArray(result.signInDays) ? result.signInDays.filter((day) => typeof day === 'string') : [],
    message: checkedIn ? '今日已签到' : '今日尚未签到',
  };
}

/** 签到状态：只读。 */
export async function resolveDumateCheckinStatus(credential, signal) {
  const payload = await dumateGet(DUMATE_LOGIN_BONUS_INFO_PATH, {
    credential,
    signal,
    label: 'DuMate 签到状态',
  });
  return parseDumateCheckinStatus(payload);
}

/** 领取结果：领完回读一次状态，以上游的 hasIssued 为准。 */
export function parseDumateClaim(payload) {
  const result = dumateResultOf(payload);
  const credit = looseNumber(
    typeof result === 'object' && result !== null
      ? (result.rewardCount ?? result.points ?? result.amount)
      : undefined,
  );
  return {
    // claimed 与 code 由 resolveDumateCheckin 依据回读结果给出；这里只透传数字。
    ...(credit === undefined ? {} : { credit }),
  };
}

/**
 * 领取每日登录积分。
 *
 * 领取接口没有公开文档，返回体形状可能只是 `{code:0}`；所以领取后回读
 * loginBonusInfo 确认，与 TeleAgent 的领取同一套做法。
 * 上游对「今天已领」表现为业务码非 0 —— 命中「已领」类文案时回读确认，
 * 确认已领就按幂等成功处理（already），不算失败。
 */
export async function claimDumateCheckin(credential, signal) {
  let claimError;
  let claimCredit;
  try {
    const payload = await dumatePost(DUMATE_LOGIN_BONUS_PATH, {}, { credential, signal, label: 'DuMate 签到领取' });
    claimCredit = parseDumateClaim(payload).credit;
  } catch (error) {
    claimError = String(error?.message ?? error);
    if (!/已(领|签|发放|领取)|重复|already|issued/i.test(claimError)) {
      return { claimed: false, code: -1, message: claimError };
    }
  }

  let status;
  try {
    status = await resolveDumateCheckinStatus(credential, signal);
  } catch (error) {
    // 领取请求成功但回读失败：以上游领取响应为准算成功。
    if (claimError === undefined) return { claimed: true, code: 0, message: '领取成功（状态回读失败）' };
    return { claimed: false, code: -1, message: claimError };
  }

  if (status.checkedIn !== true) {
    return { claimed: false, code: -1, message: claimError ?? '领取后仍未显示已签到' };
  }
  const credit = status.credits ?? claimCredit;
  if (claimError !== undefined) {
    // 领取请求被上游挡回（今天已领），回读也确认到账：幂等成功。
    return { claimed: false, already: true, code: 0, message: '今日已签到', credit, streakDays: status.streakDays };
  }
  return {
    claimed: true,
    code: 0,
    message: '领取成功',
    credit,
    streakDays: status.streakDays,
  };
}

/* -------------------------------------------------------------------- 用量 */

/** 可用积分：quota_overview 的可用数 = totalPoints − usedPoints。 */
export function parseDumateUsage(payload) {
  const result = dumateResultOf(payload) ?? {};
  const totalPoints = looseNumber(result.totalPoints);
  const usedPoints = looseNumber(result.usedPoints) ?? 0;
  if (totalPoints === undefined) return { total: undefined, unavailable: true };
  const total = Math.max(0, Math.round((totalPoints - usedPoints) * 100) / 100);
  return {
    total,
    consumed: usedPoints,
    plan: dumatePlanName(result.subscription),
  };
}

/**
 * 可用积分查询。
 *
 * `timezone` 参与服务端的过期展示，客户端发的是本机 IANA 时区名；
 * `ignoreLoginBonus=true` 与桌面端一致（签到状态单独走 loginBonusInfo）。
 */
export async function resolveDumateUsage(credential, signal, context = {}) {
  const query = new URLSearchParams({
    timezone: context.timezone ?? localTimezone(),
    clientType: 'desktop',
    ignoreLoginBonus: 'true',
  });
  const url = `${context.url ?? `${DUMATE_CONSOLE_BASE}${DUMATE_QUOTA_OVERVIEW_PATH}`}?${query.toString()}`;
  const payload = await dumateRequest(url, { method: 'GET', headers: buildDumateHeaders(credential) }, 'DuMate 积分余额', {
    credential,
    signal,
  });
  return parseDumateUsage(payload);
}

/* ------------------------------------------------------------------- 计划 */

const DUMATE_PLAN_LABELS = Object.freeze({
  plan_pro: 'Pro 版',
  plan_max: 'Max 版',
  plan_team: '团队版',
  plan_experience: '体验版',
  plan_point: '积分增量包',
});

/** 从订阅数组里找当前生效的套餐名；免费版不标。 */
export function dumatePlanName(subscription) {
  const rows = Array.isArray(subscription) ? subscription : [];
  const active = rows.find((row) => row?.status === 'active');
  if (active === undefined) return undefined;
  const label = DUMATE_PLAN_LABELS[active.packageType];
  return label ?? (typeof active.packageType === 'string' && active.packageType !== '' ? active.packageType : undefined);
}

/* ----------------------------------------------------------------- 小工具 */

/** 本机 IANA 时区名；拿不到就按北京时间。 */
export function localTimezone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Shanghai';
  } catch {
    return 'Asia/Shanghai';
  }
}

/** 本机日期（YYYY-MM-DD），与客户端签到列表的口径一致。 */
export function localDateStamp(now = new Date()) {
  const pad = (value) => String(value).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/** signInDays 里有没有今天。 */
function todayInSignInDays(days) {
  if (!Array.isArray(days)) return false;
  const today = localDateStamp();
  return days.some((day) => typeof day === 'string' && day.slice(0, 10) === today);
}

function looseNumber(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (typeof value !== 'string') return undefined;
  const parsed = Number(value.trim());
  return Number.isFinite(parsed) ? parsed : undefined;
}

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
