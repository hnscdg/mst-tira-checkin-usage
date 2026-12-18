/**
 * Tabbit 的本机登录态读取。
 *
 * Tabbit 是 Chromium 套壳浏览器，登录态是一个 HttpOnly 的 JWT cookie，
 * 只存在浏览器自己的 cookie 库里。早期版本还能直接读库解密，但新版 Chromium
 * 改成了「应用绑定加密」（`v20` 前缀），密钥绑在应用身份上，插件解不开 ——
 * 实测 `Local State` 里的 `os_crypt.encrypted_key` 解出来是 "APPB" 开头，
 * 而且浏览器运行时 cookie 库文件被独占锁着。
 *
 * 所以本模块走**官方通道**：Tabbit 自带 LocalAgent 的 `tabbit-cli`，
 * 它能驱动本机那个已经登录的浏览器，用 Playwright 读出 HttpOnly cookie。
 * 用户什么都不用做 —— 装了 Tabbit、登录过，就自动能用。
 *
 * 三级回退：
 * 1. 本机缓存（短 TTL，避免每次请求都起一次浏览器）
 * 2. 官方 CLI 提取
 * 3. 用户手工粘贴（在面板里，走浏览器授权那条路）
 *
 * 另一个用途：判断本机是不是真的把 Tabbit 设成了默认浏览器 ——
 * Pro 模型的解锁标记只在这个前提成立时才标 1。
 */

import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

/** 上游真正会看的几个 cookie。 */
export const TABBIT_WANTED_COOKIES = ['token', 'user_id', 'managed', 'NEXT_LOCALE', 'SAPISID'];

/** 客户端版本号，进 `x-req-ctx` 头；与浏览器上报的一致。 */
export const TABBIT_CLIENT_VERSION = '2.0.50(10200050)';

/** 本机缓存的有效期：登录态本身能放两天，但没必要一直用旧的。 */
const CACHE_TTL_MS = 6 * 60 * 60 * 1000;

/** 用 token + user_id 拼出上游要的那几个 cookie。 */
export function buildTabbitCookie({ token, userId, raw = '' }) {
  const values = parseCookieMap(raw);
  values.token = token;
  if (userId !== '') {
    values.user_id = userId;
    values.SAPISID = userId;
  }
  values.managed = values.managed ?? 'tab_browser';
  values.NEXT_LOCALE = values.NEXT_LOCALE ?? 'zh';
  return TABBIT_WANTED_COOKIES
    .filter((name) => values[name] !== undefined && values[name] !== '')
    .map((name) => `${name}=${values[name]}`)
    .join('; ');
}

/** 解析 cookie 串。 */
export function parseCookieMap(raw) {
  const values = {};
  for (const part of String(raw ?? '').split(';')) {
    const trimmed = part.trim();
    if (trimmed === '' || !trimmed.includes('=')) continue;
    const index = trimmed.indexOf('=');
    const name = trimmed.slice(0, index).trim();
    const value = trimmed.slice(index + 1).trim();
    if (name !== '' && value !== '') values[name] = value;
  }
  return values;
}

/* ----------------------------------------------------------- 官方 CLI */

/** Tabbit 自带 LocalAgent 的 CLI 可能装在哪。 */
export function tabbitCliPaths() {
  const local = process.env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local');
  const roaming = process.env.APPDATA ?? join(homedir(), 'AppData', 'Roaming');
  return [
    join(local, 'Tabbit', 'LocalAgent', 'bin', 'tabbit-cli.exe'),
    join(local, 'Tabbit Browser', 'LocalAgent', 'bin', 'tabbit-cli.exe'),
    join(roaming, 'Tabbit', 'LocalAgent', 'bin', 'tabbit-cli.exe'),
  ];
}

/** 本机能用的 CLI 路径；没有就返回 undefined。 */
export function findTabbitCli() {
  for (const path of tabbitCliPaths()) {
    try {
      if (existsSync(path)) return path;
    } catch {
      // 路径不可访问就跳过。
    }
  }
  return undefined;
}

/**
 * CLI 失败后的冷却时间。
 *
 * 面板每次刷新都会问一遍凭据，而 CLI 失败（没装 Tabbit、浏览器没开）
 * 可能要等十几秒才返回。不冷却的话，面板会一直卡在这儿。
 */
const FAILURE_COOLDOWN_MS = 3 * 60 * 1000;

/** 上一次 CLI 失败的时间；冷却期内不再重试。 */
let lastFailureAt = 0;

/**
 * 让官方 CLI 读 cookie 的脚本。
 *
 * 跑在 CLI 提供的 Playwright 环境里：`page.context().cookies()` 能拿到
 * HttpOnly 的 `token`（`document.cookie` 拿不到）。
 */
const EXTRACT_SCRIPT = `const cookies = await page.context().cookies('https://web.tabbit.com/');
const map = {};
for (const c of cookies) map[c.name] = c.value;
let version = '';
try {
  const info = await page.evaluate(() => {
    const fn = window.chrome && window.chrome.tabInstance && window.chrome.tabInstance.getDeviceInfo;
    if (typeof fn !== 'function') return null;
    return fn();
  });
  if (info && typeof info.tabbitVersion === 'string') version = info.tabbitVersion;
} catch (e) {}
return { cookies: map, version };
`;

/**
 * 跑一次 CLI，把 stdout 收回来。
 *
 * 脚本从 stdin 喂进去 —— 命令行参数会出现在进程列表里，不该带凭据。
 */
function runCli(cli, args, stdin, timeoutMs) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(cli, args, { windowsHide: true });
    } catch (error) {
      reject(error);
      return;
    }
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch {
        // 已经退出了。
      }
      reject(new Error('Tabbit CLI 超时'));
    }, timeoutMs);

    child.stdout?.setEncoding('utf8');
    child.stderr?.setEncoding('utf8');
    child.stdout?.on('data', (chunk) => { stdout += chunk; });
    child.stderr?.on('data', (chunk) => { stderr += chunk; });
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve({ stdout, stderr });
      else reject(new Error(`Tabbit CLI 退出码 ${code}: ${stderr.slice(0, 200)}`));
    });
    if (stdin !== undefined) {
      child.stdin?.write(stdin);
      child.stdin?.end();
    }
  });
}

/**
 * 从 CLI 的输出里取出脚本的返回值。
 *
 * CLI 正常时把结果作为一行 JSON 打在 stdout 上；结果太大时它会改成
 * 「写文件 + 给路径」，两种都得认。
 */
export function parseTabbitCliOutput(stdout) {
  const text = String(stdout ?? '');
  const lines = text.split(/\r?\n/).filter((line) => line.trim().startsWith('{'));
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    let parsed;
    try {
      parsed = JSON.parse(lines[index]);
    } catch {
      continue;
    }
    const value = parsed?.result?.value;
    if (value !== undefined && value !== null) return value;
    if (parsed?.result?.status === 'succeeded') return parsed.result;
  }
  return undefined;
}

/** CLI 输出里指向的结果文件（结果太大时的兜底）。 */
function cliResultPath(stdout) {
  const text = String(stdout ?? '');
  const lines = text.split(/\r?\n/).filter((line) => line.trim().startsWith('{'));
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const parsed = safeJson(lines[index]);
    if (parsed?.nextAction?.type === 'read_file' && typeof parsed.nextAction.path === 'string') {
      return parsed.nextAction.path;
    }
  }
  return undefined;
}

/**
 * 用官方 CLI 从本机 Tabbit 浏览器里取登录态。
 *
 * @returns {Promise<{cookies: Record<string,string>, version: string} | undefined>}
 */
export async function fetchTabbitCookiesViaCli({ timeoutMs = 60_000 } = {}) {
  if (Date.now() - lastFailureAt < FAILURE_COOLDOWN_MS) return undefined;
  const cli = findTabbitCli();
  if (cli === undefined) {
    lastFailureAt = Date.now();
    return undefined;
  }

  const task = `MST Tabbit Checkin ${randomUUID().slice(0, 8)}`;
  const requestId = `mst-${randomUUID().slice(0, 8)}`;
  try {
    const { stdout } = await runCli(
      cli,
      ['nodejs', '--task', task, '--request-id', requestId, '--timeout-ms', String(Math.min(timeoutMs, 120_000))],
      EXTRACT_SCRIPT,
      timeoutMs + 20_000,
    );
    let value = parseTabbitCliOutput(stdout);
    if (value === undefined) {
      const file = cliResultPath(stdout);
      if (file !== undefined) {
        try {
          value = safeJson(await readFile(file, 'utf8'))?.result?.value;
        } catch {
          value = undefined;
        }
      }
    }
    if (value === undefined || typeof value !== 'object' || value === null) {
      lastFailureAt = Date.now();
      return undefined;
    }
    const cookies = value.cookies && typeof value.cookies === 'object' ? value.cookies : {};
    if (typeof cookies.token !== 'string' || cookies.token === '') {
      lastFailureAt = Date.now();
      return undefined;
    }
    return { cookies, version: typeof value.version === 'string' ? value.version : '' };
  } catch {
    lastFailureAt = Date.now();
    return undefined;
  } finally {
    // 关掉 CLI 自建的标签页，别在用户浏览器里留痕。
    try {
      await runCli(cli, ['finish', '--task', task, '--discard'], undefined, 20_000);
    } catch {
      // 收尾失败无所谓。
    }
  }
}

/* ----------------------------------------------------------- 本机缓存 */

/** 缓存文件位置。 */
export function tabbitCredentialCachePath() {
  const dshHome = process.env.DSH_HOME ?? join(homedir(), '.dsh');
  return join(dshHome, '.mst-tira-checkin-tabbit.json');
}

/** 读缓存；过期或损坏都当作没有。 */
async function readTabbitCache() {
  try {
    const raw = safeJson(await readFile(tabbitCredentialCachePath(), 'utf8'));
    if (raw === undefined) return undefined;
    if (typeof raw.token !== 'string' || raw.token === '') return undefined;
    const savedAt = Number(raw.savedAt);
    if (!Number.isFinite(savedAt) || Date.now() - savedAt > CACHE_TTL_MS) return undefined;
    return raw;
  } catch {
    return undefined;
  }
}

/** 写缓存。 */
async function writeTabbitCache(entry) {
  try {
    const path = tabbitCredentialCachePath();
    await mkdir(join(path, '..'), { recursive: true });
    await writeFile(path, JSON.stringify(entry, null, 2), 'utf8');
  } catch {
    // 缓存写不进去不影响主流程。
  }
}

/** 丢弃缓存（登录态失效时用）。 */
export async function invalidateTabbitLocalCache() {
  try {
    const { rm } = await import('node:fs/promises');
    await rm(tabbitCredentialCachePath(), { force: true });
  } catch {
    // 删不掉就等 TTL 过期。
  }
}

/* ----------------------------------------------------------- 默认浏览器 */

/** 默认浏览器判定缓存：问一次注册表就够。 */
let defaultBrowserCache;

/**
 * 本机是不是把 Tabbit 设成了系统默认浏览器（结果缓存）。
 *
 * 读 Windows 的 `UserChoice`：先拿到 http/https 的 ProgId，
 * 再看这个 ProgId 的打开命令是不是指向 Tabbit。
 *
 * 查不到就返回 false —— 宁可不去解锁 Pro，也不谎报。
 */
export function tabbitIsDefaultBrowser() {
  if (defaultBrowserCache === undefined) defaultBrowserCache = isTabbitDefaultBrowser();
  return defaultBrowserCache;
}

export function isTabbitDefaultBrowser() {
  if (process.platform !== 'win32') return false;
  const userChoice = regQuery(
    'HKCU\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\{http,https}\\UserChoice',
  );
  if (userChoice === undefined) return false;
  const match = /ProgId\s+REG_SZ\s+(\S+)/i.exec(userChoice);
  if (match === null) return false;
  const command = regQuery(`HKCU\\Software\\Classes\\${match[1]}\\shell\\open\\command`);
  if (command === undefined) return false;
  return /tabbit/i.test(command);
}

/** 读注册表一项；读不到返回 undefined。 */
function regQuery(path) {
  try {
    return execFileSync('reg', ['query', path, '/ve'], { encoding: 'utf8', timeout: 8000, windowsHide: true });
  } catch {
    return undefined;
  }
}

/** 解析 JSON；失败返回 undefined。 */
function safeJson(text) {
  try {
    return JSON.parse(String(text ?? ''));
  } catch {
    return undefined;
  }
}

/* ----------------------------------------------------------- 入口 */

/**
 * 面板上「本地客户端」这条路径要列出的文件。
 *
 * 列出来是为了让界面知道「本地这条路会去哪儿找」，
 * 也是 `local` 这个获取方式能出现在下拉框里的前提。
 */
export function tabbitLocalPaths() {
  return [...tabbitCliPaths(), tabbitCredentialCachePath()];
}

/**
 * 本机已保存的 Tabbit 登录态。
 *
 * @returns {Promise<{token: string, source: string, extra: object} | undefined>}
 */
export async function resolveTabbitLocal() {
  if (process.platform !== 'win32') return undefined;

  const cached = await readTabbitCache();
  if (cached !== undefined) {
    return {
      token: cached.token,
      source: 'local',
      extra: {
        userId: typeof cached.userId === 'string' ? cached.userId : '',
        cookie: typeof cached.cookie === 'string' ? cached.cookie : '',
        clientVersion: typeof cached.clientVersion === 'string' ? cached.clientVersion : TABBIT_CLIENT_VERSION,
        isDefaultBrowser: cached.isDefaultBrowser === true,
        via: 'cli-cache',
      },
    };
  }

  const extracted = await fetchTabbitCookiesViaCli();
  if (extracted === undefined) return undefined;

  const cookies = extracted.cookies ?? {};
  const token = typeof cookies.token === 'string' ? cookies.token : '';
  if (token === '') return undefined;
  const userId = typeof cookies.user_id === 'string' ? cookies.user_id : '';
  const cookie = buildTabbitCookie({ token, userId });
  const clientVersion = extracted.version === '' ? TABBIT_CLIENT_VERSION : extracted.version;
  const isDefaultBrowser = tabbitIsDefaultBrowser();

  await writeTabbitCache({ token, userId, cookie, clientVersion, isDefaultBrowser, savedAt: Date.now() });

  return {
    token,
    source: 'local',
    extra: { userId, cookie, clientVersion, isDefaultBrowser, via: 'cli' },
  };
}
