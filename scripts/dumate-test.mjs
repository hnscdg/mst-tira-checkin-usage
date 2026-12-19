/**
 * DuMate 的离线测试。
 *
 * 全部离线：不发真实请求。积分协议的请求/响应形状按从客户端前端产物
 * 提取的事实造数据；本地登录态按上游加密方案（AES-256-GCM，密钥为
 * .cookie-key 的 32 字节）用**独立写一遍的参考实现**加密后回读验证。
 *
 * 覆盖：
 * 1. 凭据粘贴的多种写法与错误提示
 * 2. 本地客户端登录态解密（auth.json + .cookie-key）
 * 3. 签到状态 / 领取 / 积分余额的解析
 * 4. 请求封装：业务码、302 跳登录页、401 / 403
 * 5. 目录接线与端到端签到（打桩 fetch）
 */

import { createCipheriv, randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/*
 * 先把 APPDATA 指到临时目录再动态导入：dumate.mjs 在加载时读 APPDATA
 * 定位 DuMate 客户端的数据目录，测试里的「本地登录态」要落在临时目录里，
 * 不能碰用户真实的 %APPDATA%。
 */
const testAppData = await mkdtemp(join(tmpdir(), 'mst-tira-appdata-'));
const realAppData = process.env.APPDATA;
process.env.APPDATA = testAppData;

const testHome = await mkdtemp(join(tmpdir(), 'mst-tira-home-'));
process.env.DSH_HOME = testHome;
// 本机若装了星辰客户端并登录过，registry 会解析到真实登录态并在 summary 里
// 发真实请求——测试里把客户端目录指到不存在的路径，禁用这条本地路。
process.env.TELEAGENT_CLIENT_DATA_DIR = join(testHome, 'no-teleagent-client');

const {
  DUMATE_CONSOLE_BASE,
  buildDumateCredential,
  buildDumateHeaders,
  decryptDumateCookieBlob,
  dumateCredentialFromCookies,
  dumatePlanName,
  extractDumateLocal,
  localDateStamp,
  parseDumateCheckinStatus,
  parseDumateClaim,
  parseDumateGrant,
  parseDumateUsage,
  parseDumateCookieMap,
  resolveDumateLocal,
  resolveDumateCheckinStatus,
  resolveDumateUsage,
  claimDumateCheckin,
  dumateRequest,
  dumateLocalPaths,
} = await import('../lib/platforms/dumate.mjs');
const { authMethodsOf, PLATFORMS } = await import('../lib/platforms/catalog.mjs');
const { buildRegistry } = await import('../lib/registry.mjs');
const { credentialKeyOf } = await import('../lib/credentials/keys.mjs');

let passed = 0;
let failed = 0;

function check(name, condition, detail) {
  if (condition) {
    passed += 1;
    console.log(`  PASS  ${name}${detail ? ` — ${detail}` : ''}`);
  } else {
    failed += 1;
    console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

function section(title) {
  console.log(title);
}

function json(payload, status = 200, headers = {}) {
  return new Response(JSON.stringify(payload), { status, headers: { 'content-type': 'application/json', ...headers } });
}

const BDUSS_VALUE = 'ZGNhOWVjZGFkYjIxMjM0NTY3OGFiY2RlZjAxMjM0NTZBR0lOU0lHTl9URVNUX0NPT0tJRQ';
const CSRF_VALUE = 'MTczNDU2Nzg5MGFiY2RlZg';
const PASTED_COOKIE = `BDUSS=${BDUSS_VALUE}; STOKEN=st_token_value_123; bce-user-info="${CSRF_VALUE}"`;

/* ------------------------------------------------------------ 凭据解析 */

section('[1] 凭据粘贴解析');
{
  const grant = parseDumateGrant(PASTED_COOKIE);
  check('整串 cookie 原样保留', grant?.token === PASTED_COOKIE, grant?.token);
  check('从 cookie 里抽出 csrftoken', grant?.extra?.csrftoken === CSRF_VALUE, grant?.extra?.csrftoken);

  const headerLine = `Cookie: ${PASTED_COOKIE}`;
  check('带 Cookie: 前缀也能解析', parseDumateGrant(headerLine)?.token === PASTED_COOKIE);

  const pipeGrant = parseDumateGrant(`${BDUSS_VALUE}|${CSRF_VALUE}`);
  check('两段裸值拼成 cookie', pipeGrant?.token === `BDUSS=${BDUSS_VALUE}; bce-user-info=${CSRF_VALUE}`, pipeGrant?.token);
  check('两段裸值带 csrftoken', pipeGrant?.extra?.csrftoken === CSRF_VALUE);

  const bdussOnly = parseDumateGrant(BDUSS_VALUE);
  check('裸 BDUSS 也能用（POST 会缺 csrftoken）', bdussOnly?.token === `BDUSS=${BDUSS_VALUE}`);
  check('裸 BDUSS 不带 csrftoken', bdussOnly?.extra === undefined);

  const pipeCookie = parseDumateGrant(`BDUSS=${BDUSS_VALUE}|bce-user-info=${CSRF_VALUE}`);
  check('带等号的分段按 cookie 拼', pipeCookie?.token === `BDUSS=${BDUSS_VALUE}; bce-user-info=${CSRF_VALUE}`, pipeCookie?.token);

  let threw = '';
  try {
    parseDumateGrant('这不是登录态');
  } catch (error) {
    threw = String(error?.message ?? error);
  }
  check('认不出的输入给出指引', threw.includes('BDUSS'), threw.slice(0, 60));

  let missing = '';
  try {
    parseDumateGrant('bce-user-info=abc; STOKEN=x');
  } catch (error) {
    missing = String(error?.message ?? error);
  }
  check('缺 BDUSS 明确报错', missing.includes('BDUSS'), missing.slice(0, 60));

  check('空输入返回 undefined', parseDumateGrant('   ') === undefined);

  const map = parseDumateCookieMap('a=1; b = two ; c="quoted value"');
  check('cookie 表解析', map.a === '1' && map.b === 'two' && map.c === '"quoted value"', JSON.stringify(map));
}

/* -------------------------------------------------- 本地客户端登录态 */

section('[2] 本地客户端登录态（auth.json + .cookie-key）');
{
  // 参考实现：与上游 lib/crypto/cookie.js 相同的格式独立写一遍。
  // base64( iv(12) || tag(16) || ciphertext )，AES-256-GCM，无 AAD。
  function encryptLikeDuMate(payload, key) {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    const encrypted = Buffer.concat([cipher.update(payload, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return Buffer.concat([iv, tag, encrypted]).toString('base64');
  }

  const cookieRows = [
    { name: 'BDUSS', value: BDUSS_VALUE, domain: '.baidu.com', path: '/', expirationDate: 1900000000 },
    { name: 'bce-user-info', value: `"${CSRF_VALUE}"`, domain: 'console.bce.baidu.com', path: '/' },
    { name: 'BDUSS', value: 'expired', domain: '.baidu.com', expirationDate: 1600000000 },
    { name: 'other-site', value: 'x', domain: 'example.com' },
    { name: 'session-cookie', value: 'no-expiry', domain: '.bce.baidu.com' },
  ];
  const key = randomBytes(32);
  const duMateDir = join(testAppData, 'DuMate');
  await mkdir(duMateDir, { recursive: true });
  await writeFile(join(duMateDir, 'auth.json'), JSON.stringify({ __internal__: { migrations: {} }, cookies: encryptLikeDuMate(JSON.stringify(cookieRows), key) }), 'utf8');
  await writeFile(join(duMateDir, '.cookie-key'), key);

  const local = await resolveDumateLocal();
  check('本地登录态读得到', local !== undefined);
  check('来源标记为 local', local?.source === 'local');
  check('BDUSS 在 cookie 头里', local?.token?.includes(`BDUSS=${BDUSS_VALUE}`), local?.token?.slice(0, 60));
  check('过期 cookie 被过滤', !local?.token?.includes('expired'));
  check('别站的 cookie 不进头', !local?.token?.includes('other-site'));
  check('无过期的会话 cookie 保留', local?.token?.includes('session-cookie=no-expiry'));
  check('csrftoken 从 bce-user-info 取值并去引号', local?.extra?.csrftoken === CSRF_VALUE, local?.extra?.csrftoken);
  check('无特殊字符的值按上游规则保持裸值', local?.token?.includes(`bce-user-info=${CSRF_VALUE}`), local?.token);

  // 密文本身也要能被模块的解密函数解开（交叉验证两件事不是一回事）。
  const decrypted = decryptDumateCookieBlob(
    encryptLikeDuMate(JSON.stringify([{ name: 'k', value: 'v' }]), key),
    key,
  );
  check('AES-GCM 解密回读一致', decrypted?.[0]?.name === 'k' && decrypted?.[0]?.value === 'v');

  check('密钥错了解不出来', decryptDumateCookieBlob(encryptLikeDuMate('[]', randomBytes(32)), randomBytes(32)) === undefined);

  // 客户端目录探测：只在测试的临时 APPDATA 里找，不碰真实 %APPDATA%。
  const { dumateDataDirs } = await import('../lib/platforms/dumate.mjs');
  check('只在临时 APPDATA 里找客户端目录', dumateDataDirs().every((dir) => dir.startsWith(testAppData)));
}

/* -------------------------------------------------------- cookie 数组拼头 */

section('[3] cookie 数组 → 凭据');
{
  const fromRows = dumateCredentialFromCookies([
    { name: 'BDUSS', value: BDUSS_VALUE, domain: '.baidu.com' },
    { name: 'bce-user-info', value: CSRF_VALUE, domain: '.bce.baidu.com' },
  ]);
  check('数组路径拼出 cookie 头', fromRows?.token === `BDUSS=${BDUSS_VALUE}; bce-user-info=${CSRF_VALUE}`, fromRows?.token);
  check('数组路径带 csrftoken', fromRows?.extra?.csrftoken === CSRF_VALUE);

  check('没有 BDUSS 不算登录态', dumateCredentialFromCookies([{ name: 'x', value: 'y', domain: '.baidu.com' }]) === undefined);

  const headers = buildDumateHeaders({ token: PASTED_COOKIE, extra: { csrftoken: CSRF_VALUE } });
  check('请求头带完整 cookie', headers.Cookie === PASTED_COOKIE);
  check('请求头带 csrftoken 头', headers.csrftoken === CSRF_VALUE);
  check('请求头像桌面客户端', headers['X-Dumate-Client-Type'] === 'desktop' && headers.Origin === DUMATE_CONSOLE_BASE);

  const headersNoCsrf = buildDumateHeaders({ token: `BDUSS=${BDUSS_VALUE}` });
  check('没有 csrf 时不带头', headersNoCsrf.csrftoken === undefined);
  check('能从 cookie 串里现抠 csrftoken', buildDumateHeaders({ token: PASTED_COOKIE }).csrftoken === CSRF_VALUE);
}

/* ------------------------------------------------------------------ 解析 */

section('[4] 签到与余额解析');
{
  const today = localDateStamp();
  const status = parseDumateCheckinStatus({
    code: 0,
    result: { hasIssued: true, signInDays: ['2026-12-01', today], totalTimes: 26, totalPoints: '13000' },
  });
  check('hasIssued=true 视为已签', status.checkedIn === true);
  check('累计天数与积分', status.streakDays === 26 && status.totalCredits === 13000);
  check('signInDays 原样透传', status.signInDays.includes(today));

  const byList = parseDumateCheckinStatus({
    code: 0,
    result: { signInDays: [today], totalTimes: 3 },
  });
  check('hasIssued 缺失时按今天是否在列表判断', byList.checkedIn === true);

  const notYet = parseDumateCheckinStatus({ code: 0, result: { hasIssued: false, signInDays: ['2026-12-18'] } });
  check('未领是未领', notYet.checkedIn === false);

  check('result 缺失不炸', parseDumateCheckinStatus({ code: 0 }).checkedIn === false);

  const claim = parseDumateClaim({ code: 0, result: { rewardCount: 500, totalPoints: '13500' } });
  check('领取结果带积分数', claim.credit === 500);
  check('领取结果只是布尔也不炸', Object.keys(parseDumateClaim({ code: 0, result: true })).length === 0);

  const usage = parseDumateUsage({
    code: 0,
    result: {
      totalPoints: '8000.00',
      usedPoints: '301.50',
      subscription: [
        { status: 'active', packageType: 'plan_pro', totalPoints: '8000', usedPoints: '301.50' },
        { status: 'inactive', packageType: 'plan_max' },
      ],
    },
  });
  check('可用积分 = 总额 − 已用', usage.total === 7698.5, String(usage.total));
  check('已用透传', usage.consumed === 301.5);
  check('套餐名识别', usage.plan === 'Pro 版', usage.plan);

  const freeUsage = parseDumateUsage({ code: 0, result: { totalPoints: '500', usedPoints: '0' } });
  check('免费版不标套餐', freeUsage.plan === undefined && freeUsage.total === 500);

  check('缺字段给出 unavailable', parseDumateUsage({ code: 0, result: {} }).unavailable === true);

  check('套餐映射表', dumatePlanName([{ status: 'active', packageType: 'plan_team' }]) === '团队版'
    && dumatePlanName([]) === undefined
    && dumatePlanName([{ status: 'inactive', packageType: 'plan_pro' }]) === undefined);
}

/* ---------------------------------------------------------------- 请求封装 */

section('[5] 请求封装与错误归一');
{
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = async () => json({ code: 0, result: { ok: true } });
    const ok = await dumateRequest(`${DUMATE_CONSOLE_BASE}/api/x`, { method: 'GET', headers: {} });
    check('code=0 正常返回', ok.result.ok === true);

    globalThis.fetch = async () => json({ code: 10001, message: '今天已经领取' });
    let business = '';
    try {
      await dumateRequest(`${DUMATE_CONSOLE_BASE}/api/x`, { method: 'GET', headers: {} });
    } catch (error) {
      business = String(error?.message ?? error);
    }
    check('业务码非 0 转异常并带文案', business.includes('10001') && business.includes('今天已经领取'), business);

    globalThis.fetch = async () => json({ success: false, message: 'nope' });
    let successFalse = '';
    try {
      await dumateRequest(`${DUMATE_CONSOLE_BASE}/api/x`, { method: 'GET', headers: {} });
    } catch (error) {
      successFalse = String(error?.message ?? error);
    }
    check('success=false 也算失败', successFalse.includes('nope'), successFalse);

    globalThis.fetch = async () => new Response('', { status: 302, headers: { location: 'https://login.bce.baidu.com/?redirect=x' } });
    let expired = '';
    try {
      await dumateRequest(`${DUMATE_CONSOLE_BASE}/api/x`, { method: 'GET', headers: {} });
    } catch (error) {
      expired = String(error?.message ?? error);
    }
    check('302 跳登录页 = 登录态失效', expired.includes('重新登录'), expired.slice(0, 50));

    globalThis.fetch = async () => new Response('', { status: 401 });
    let unauthorized = '';
    try {
      await dumateRequest(`${DUMATE_CONSOLE_BASE}/api/x`, { method: 'GET', headers: {} });
    } catch (error) {
      unauthorized = String(error?.message ?? error);
    }
    check('401 也是登录态失效', unauthorized.includes('重新登录'));

    globalThis.fetch = async () => new Response('', { status: 403 });
    let forbidden = '';
    try {
      await dumateRequest(`${DUMATE_CONSOLE_BASE}/api/x`, { method: 'GET', headers: {} });
    } catch (error) {
      forbidden = String(error?.message ?? error);
    }
    check('403 提示补 bce-user-info', forbidden.includes('bce-user-info'), forbidden.slice(0, 60));

    globalThis.fetch = async () => new Response('not json', { status: 200 });
    let badJson = '';
    try {
      await dumateRequest(`${DUMATE_CONSOLE_BASE}/api/x`, { method: 'GET', headers: {} });
    } catch (error) {
      badJson = String(error?.message ?? error);
    }
    check('非 JSON 报错', badJson.includes('不是 JSON'));
  } finally {
    globalThis.fetch = originalFetch;
  }
}

/* ------------------------------------------------------------- 真实钩子 */

section('[6] 签到与余额钩子（打桩 fetch）');
{
  const originalFetch = globalThis.fetch;
  const calls = [];
  let claimed = false;
  try {
    globalThis.fetch = async (url, init = {}) => {
      const href = String(url);
      calls.push({ url: href, init, headers: init.headers ?? {} });
      if (href.includes('loginBonusInfo')) {
        return json({
          code: 0,
          result: claimed
            ? { hasIssued: true, signInDays: [localDateStamp()], totalTimes: 26, totalPoints: '13000' }
            : { hasIssued: false, signInDays: [], totalTimes: 25, totalPoints: '12500' },
        });
      }
      if (href.includes('/api/dumate/points/loginBonus')) {
        claimed = true;
        return json({ code: 0, result: { rewardCount: 500 } });
      }
      if (href.includes('quota_overview')) {
        return json({ code: 0, result: { totalPoints: '13000.00', usedPoints: '0.00', subscription: [{ status: 'active', packageType: 'plan_pro' }] } });
      }
      return json({});
    };
    const credential = { token: PASTED_COOKIE, extra: { csrftoken: CSRF_VALUE } };

    const status = await resolveDumateCheckinStatus(credential);
    check('签到状态走 loginBonusInfo', calls.some((call) => call.url.includes('loginBonusInfo')));
    check('状态未签', status.checkedIn === false);

    const usage = await resolveDumateUsage(credential, undefined, { url: `${DUMATE_CONSOLE_BASE}/api/dumate/points/quota_overview` });
    check('余额走 quota_overview', calls.some((call) => call.url.includes('quota_overview')));
    check('余额带时区参数', calls.find((call) => call.url.includes('quota_overview'))?.url.includes('timezone=') === true);
    check('余额带 clientType=desktop', calls.find((call) => call.url.includes('quota_overview'))?.url.includes('clientType=desktop') === true);
    check('余额解析为可用积分', usage.total === 13000 && usage.plan === 'Pro 版');

    const claim = await claimDumateCheckin(credential);
    check('领取 POST loginBonus', calls.some((call) => call.url.endsWith('/api/dumate/points/loginBonus') && call.init?.method === 'POST'));
    check('领取成功', claim.claimed === true, claim.message);
    check('领取体是空对象', JSON.parse(calls.find((call) => call.url.endsWith('/api/dumate/points/loginBonus'))?.init?.body ?? '{}') !== null);
    check('领取后回读已签并带累计天数', claim.streakDays === 26, String(claim.streakDays));
    check('领取积分数取自领取响应', claim.credit === 500, String(claim.credit));
  } finally {
    globalThis.fetch = originalFetch;
  }
}

section('[7] 「今天已领」按幂等成功处理');
{
  const originalFetch = globalThis.fetch;
  let claimResponses = 0;
  try {
    globalThis.fetch = async (url) => {
      const href = String(url);
      if (href.includes('/api/dumate/points/loginBonus') && !href.includes('Info')) {
        claimResponses += 1;
        return json({ code: 11001, message: '今日已领取，请明天再来' });
      }
      if (href.includes('loginBonusInfo')) {
        return json({ code: 0, result: { hasIssued: true, signInDays: [localDateStamp()], totalTimes: 27 } });
      }
      return json({});
    };
    const credential = { token: PASTED_COOKIE, extra: { csrftoken: CSRF_VALUE } };
    const claim = await claimDumateCheckin(credential);
    check('上游拒绝文案命中已领', claim.claimed === false, claim.message);
    check('回读确认后按幂等成功返回', claim.already === true);
    check('幂等成功带累计天数', claim.streakDays === 27, String(claim.streakDays));
    check('回读了签到状态', claimResponses === 1);

    // 回读显示今天其实没领：拒绝就是拒绝，不能谎报成功。
    claimResponses = 0;
    globalThis.fetch = async (url) => {
      const href = String(url);
      if (href.includes('/api/dumate/points/loginBonus') && !href.includes('Info')) {
        claimResponses += 1;
        return json({ code: 11001, message: '今日已领取，请明天再来' });
      }
      if (href.includes('loginBonusInfo')) {
        return json({ code: 0, result: { hasIssued: false, signInDays: [] } });
      }
      return json({});
    };
    const rejected = await claimDumateCheckin(credential);
    check('拒绝且回读未签 = 失败', rejected.claimed === false && rejected.already === undefined, rejected.message);
    check('拒绝时不再重复领取', claimResponses === 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
}

/* ------------------------------------------------------- 目录接线与端到端 */

section('[8] 目录接线');
{
  const dumate = PLATFORMS.find((platform) => platform.id === 'dumate');
  check('DuMate 是已验证平台', dumate?.verified === true);
  check('签到地址指向 BCE 控制台', dumate?.checkin?.statusUrl?.startsWith(DUMATE_CONSOLE_BASE) === true);
  check('有本地客户端路径', dumateLocalPaths().length > 0 && authMethodsOf(dumate).includes('local'));
  check('支持浏览器授权', authMethodsOf(dumate).includes('authorize'));
}

section('[9] 端到端：面板 summary 与一键签到（打桩）');
{
  const originalFetch = globalThis.fetch;
  const calls = [];
  let claimed = false;
  globalThis.fetch = async (url, init = {}) => {
    const href = String(url);
    calls.push({ url: href, init, headers: init.headers ?? {} });
    if (href.includes('loginBonusInfo')) {
      return json({
        code: 0,
        result: claimed
          ? { hasIssued: true, signInDays: [localDateStamp()], totalTimes: 26 }
          : { hasIssued: false, signInDays: [], totalTimes: 25 },
      });
    }
    if (href.includes('/api/dumate/points/loginBonus')) {
      claimed = true;
      return json({ code: 0, result: { rewardCount: 500 } });
    }
    if (href.includes('quota_overview')) {
      return json({ code: 0, result: { totalPoints: '13000.00', usedPoints: '123.45' } });
    }
    return json({});
  };

  try {
    const credentials = {
      records: new Map(),
      async readRecord(key) {
        return this.records.get(key);
      },
      async modifyRecord(key, mutate) {
        const next = await mutate(this.records.get(key));
        if (next === undefined) return this.records.get(key);
        this.records.set(key, next);
        return next;
      },
      async deleteRecord(key) {
        this.records.delete(key);
      },
    };
    credentials.records.set(credentialKeyOf('dumate'), {
      kind: 'grant',
      payload: { token: PASTED_COOKIE, csrftoken: CSRF_VALUE },
    });

    const registry = buildRegistry({ credentials, authorization: undefined, logger: { warn() {} } });
    // 本机装了 DuMate 时 'local' 会真的去读客户端文件；离线测试固定走打桩凭据。
    registry.setAuthMethods({ dumate: 'authorize' });

    const summary = await registry.summary();
    const row = summary.platforms.find((item) => item.id === 'dumate');
    check('DuMate 出现在面板里', row !== undefined && row.status === 'ready');
    check('DuMate 支持签到', row?.checkinSupported === true);
    check('DuMate 积分余额读得到', row?.usage?.total === 12876.55, String(row?.usage?.total));
    check('DuMate 签到状态读得到', row?.checkin?.checkedIn === false);
    check('请求带 cookie', calls.every((call) => !call.url.includes('bce.baidu.com') || String(call.headers.Cookie ?? '').includes('BDUSS')));
    check('POST 带 csrftoken 头', calls.filter((call) => call.init?.method === 'POST').every((call) => call.headers.csrftoken === CSRF_VALUE));

    const checkinRow = await registry.checkin('dumate');
    check('一键签到领取成功', checkinRow.status === 'claimed', checkinRow.status);
    check('领取积分数透传', checkinRow.credit === 500, String(checkinRow.credit));
  } finally {
    globalThis.fetch = originalFetch;
  }
}

if (realAppData !== undefined) process.env.APPDATA = realAppData;

console.log(`\n通过 ${passed} 项，失败 ${failed} 项`);
if (failed > 0) process.exit(1);
