/**
 * 浏览器登录态自动读取。
 *
 * 「开页面 → 粘 token」之所以要人动手，是因为这些平台不给第三方 OAuth 回调。
 * 但登录完成后，令牌就躺在浏览器自己的 cookie 里（chatglm_token / BDUSS /
 * xhx_token 等）。Chrome / Edge 的 cookie 用操作系统的 DPAPI 保护，插件能解
 * ——和给清言桌面客户端读 cookie 是同一套技术。读到就直接提交，不再要人翻
 * 开发者工具。
 *
 * 只读、不写浏览器任何东西：复制一份 cookie 库到临时目录再解，浏览器开着也不
 * 影响（运行中的 Chrome 会锁住原文件）。
 */

import { execFile } from 'node:child_process';
import { createDecipheriv, createHash } from 'node:crypto';
import { copyFile, readFile, readdir, rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';

const exec = promisify(execFile);

/** Chrome / Edge 的用户数据目录与 cookie 库路径。 */
const PROFILES = [
  { label: 'chrome', home: (local) => join(local, 'Google', 'Chrome', 'User Data') },
  { label: 'edge', home: (local) => join(local, 'Microsoft', 'Edge', 'User Data') },
  // 本机实际在用的 Chromium 系浏览器。
  { label: 'tabbit', home: (local) => join(local, 'Tabbit Browser', 'User Data') },
];

const SCRYPT_PREFIX_V10 = 'v10';
const SCRYPT_PREFIX_V20 = 'v20';

let keyCache;

/** 用 DPAPI 解 Local State 里的 os_crypt 主密钥（每个浏览器目录一次）。 */
async function readOscryptKey(userDataDir) {
  const localState = join(userDataDir, 'Local State');
  let text;
  try {
    text = await readFile(localState, 'utf8');
  } catch {
    return undefined;
  }
  let encryptedKey;
  try {
    encryptedKey = JSON.parse(text)?.os_crypt?.encrypted_key;
  } catch {
    return undefined;
  }
  if (typeof encryptedKey !== 'string' || encryptedKey === '') return undefined;
  const base64 = encryptedKey.startsWith('dpapi-key:') ? encryptedKey.slice('dpapi-key:'.length) : encryptedKey;
  const ps = [
    'Add-Type -AssemblyName System.Security',
    `$k = [Convert]::FromBase64String('${base64}')`,
    '$blob = New-Object byte[] ($k.Length - 5)',
    '[Array]::Copy($k, 5, $blob, 0, $blob.Length)',
    "[Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Unprotect($blob, $null, 'CurrentUser'))",
  ].join('; ');
  try {
    const { stdout } = await exec('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', ps], {
      windowsHide: true,
      timeout: 20000,
      maxBuffer: 1 << 22,
    });
    const key = Buffer.from(stdout.trim(), 'base64');
    return key.length === 32 ? key : undefined;
  } catch {
    return undefined;
  }
}

/**
 * AES-GCM 解一条 cookie 的 encrypted_value（Chrome v10 / v20）。
 *
 * cookie 库 schema v24+ 起，明文 = SHA256(host_key)（32 字节）+ 实际值，
 * 直接拿去当 token 会带上不可打印字节（甚至让 fetch 在 ByteString 转换时抛错）。
 * 先按 host 校验并剥掉这 32 字节；旧版库的明文就是值本身，原样返回。
 */
export function decryptCookie(value, key, host) {
  if (value.length < 3 + 12 + 16) return undefined;
  const prefix = value.subarray(0, 3).toString('latin1');
  if (prefix !== SCRYPT_PREFIX_V10 && prefix !== SCRYPT_PREFIX_V20) return undefined;
  // v20 是 app-bound 加密，密钥不在 Local State 里，插件解不了，跳过。
  if (prefix === SCRYPT_PREFIX_V20) return undefined;
  const nonce = value.subarray(3, 15);
  const tag = value.subarray(value.length - 16);
  const ciphertext = value.subarray(15, value.length - 16);
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, nonce);
    decipher.setAuthTag(tag);
    let plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    // 新版库把 host 摘要放在前面：只有和本 cookie 的 host_key 完全一致时才剥掉。
    if (host !== undefined && plain.length > 32) {
      const digest = createHash('sha256').update(String(host)).digest();
      if (plain.subarray(0, 32).equals(digest)) plain = plain.subarray(32);
    }
    return plain.toString('utf8');
  } catch {
    return undefined;
  }
}

/** 读一个 cookie 库，返回 { host -> { name -> value } }。库被锁就先复制一份。 */
async function readCookieDb(file, key) {
  let db = file;
  let cleanup;
  try {
    await readFile(db);
  } catch {
    return undefined;
  }
  // 浏览器开着时 SQLite 库被独占：复制到临时目录再读。
  try {
    const tmp = join(tmpdir(), `mst-tira-cookies-${process.pid}-${Math.random().toString(36).slice(2)}.db`);
    await copyFile(db, tmp);
    db = tmp;
    cleanup = () => rm(tmp, { force: true });
  } catch {
    // 复制失败就直接读原文件（读不到就返回空）。
  }

  let rows = [];
  try {
    const { DatabaseSync } = await import('node:sqlite');
    const handle = new DatabaseSync(db, { readOnly: true });
    try {
      rows = handle.prepare('SELECT host_key, name, encrypted_value FROM cookies').all();
    } finally {
      handle.close();
    }
  } catch {
    rows = [];
  } finally {
    await cleanup?.();
  }

  const byHost = {};
  for (const row of rows) {
    if (row === null || typeof row !== 'object') continue;
    // node:sqlite 把 BLOB 列返回成 Uint8Array（不是 Buffer），三种形式都要认。
    const value = row.encrypted_value;
    let buf;
    if (Buffer.isBuffer(value)) buf = value;
    else if (value instanceof Uint8Array) buf = Buffer.from(value);
    else if (typeof value === 'string') buf = Buffer.from(value, 'base64');
    else continue;
    const plain = decryptCookie(buf, key, row.host_key);
    if (plain === undefined) continue;
    const host = String(row.host_key ?? '');
    const name = String(row.name ?? '');
    if (host === '' || name === '') continue;
    byHost[host] ??= {};
    byHost[host][name] = plain;
  }
  return byHost;
}

/**
 * 读浏览器 Local Storage 里某个站点的令牌。
 *
 * cookie 库运行中被浏览器独占锁住时读不了（实测 Tabbit 如此），但 Local Storage
 * 的 leveldb 通常可读 —— 不少站点把令牌存在 localStorage 而不是 cookie。逐 origin
 * 在 leveldb 原文里找站点串，取其后一段按 UTF-16LE 解，捞 JWT。
 *
 * @returns {Promise<Record<string,string>>} host -> 令牌（best-effort，取第一个）
 */
export async function readBrowserLocalStorage(hosts = []) {
  const wanted = hosts.map((h) => h.replace(/^https?:\/\//, '').replace(/\/.*$/, ''));
  const local = process.env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local');
  const out = {};
  for (const profile of PROFILES) {
    const userDataDir = profile.home(local);
    const lsDir = join(userDataDir, 'Default', 'Local Storage', 'leveldb');
    let names;
    try {
      names = await readdir(lsDir);
    } catch {
      continue;
    }
    for (const name of names) {
      if (!/\.(log|ldb)$/u.test(name)) continue;
      let buf;
      try {
        buf = await readFile(join(lsDir, name));
      } catch {
        continue;
      }
      const latin = buf.toString('latin1');
      for (const host of wanted) {
        if (out[host] !== undefined) continue;
        const needle = `https://${host}`;
        let idx = latin.indexOf(needle);
        while (idx !== -1) {
          const slice = buf.subarray(idx, Math.min(buf.length, idx + 8192));
          const utf16 = slice.toString('utf16le');
          const match = utf16.match(/eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}/);
          if (match !== null) {
            out[host] = match[0];
            break;
          }
          idx = latin.indexOf(needle, idx + 1);
        }
      }
    }
  }
  return out;
}

/**
 * 读浏览器里某个站点的 cookie。
 *
 * @param {string[]} hosts 只关心这些 host（含子域匹配）
 * @returns {Promise<Record<string,string> | undefined>} host -> cookie 名 -> 值
 */
export async function readBrowserCookies(hosts = []) {
  if (!Array.isArray(hosts) || hosts.length === 0) return undefined;
  const wanted = hosts.map((h) => h.replace(/^https?:\/\//, '').replace(/\/.*$/, '').toLowerCase());
  const local = process.env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local');
  const out = {};

  for (const profile of PROFILES) {
    const userDataDir = profile.home(local);
    let names;
    try {
      names = await readdir(userDataDir);
    } catch {
      continue;
    }
    // Default + Profile 1..N
    const cookieDirs = names.filter((name) => name === 'Default' || /^Profile \d+$/u.test(name));
    for (const dirName of cookieDirs) {
      const key = keyCache?.get(`${profile.label}:${dirName}`);
      // `Local State` 在浏览器 User Data 根目录（所有 profile 共用），不在 profile 子目录里。
      const keyResolved = key !== undefined ? key : await readOscryptKey(userDataDir);
      if (keyResolved === undefined) {
        keyCache ??= new Map();
        keyCache.set(`${profile.label}:${dirName}`, undefined);
        continue;
      }
      keyCache ??= new Map();
      keyCache.set(`${profile.label}:${dirName}`, keyResolved);

      const db = join(userDataDir, dirName, 'Network', 'Cookies');
      const byHost = await readCookieDb(db, keyResolved);
      if (byHost === undefined) continue;
      for (const [host, cookies] of Object.entries(byHost)) {
        const bare = host.replace(/^\./u, '').toLowerCase();
        if (!wanted.some((w) => bare === w || bare.endsWith(`.${w}`))) continue;
        out[host] ??= {};
        Object.assign(out[host], cookies);
      }
    }
  }

  return Object.keys(out).length > 0 ? out : undefined;
}
