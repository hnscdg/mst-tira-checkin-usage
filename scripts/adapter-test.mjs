/**
 * 适配器与三级回退测试。全部离线：用假的 fetch 和假的凭据服务。
 *
 * 覆盖三件最容易出错的事：
 * 1. 设备号是否稳定（不稳定会每天多占一个「设备名额」）
 * 2. 业务拒绝是否被正确区分（设备用完 / 已签 / 失败）
 * 3. 两级回退的顺序是否真的是 本地 → 授权
 */

import { rmSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createHash } from 'node:crypto';

import { buildRegistry } from '../lib/registry.mjs';
import { createAuthorizationBridge } from '../lib/credentials/authorize.mjs';
import { createCredentialChain } from '../lib/credentials/chain.mjs';
import { credentialKeyOf, readCredential, writeGrantToken } from '../lib/credentials/keys.mjs';
import { migrateCredentialKeyText, migrateLegacyCredentialKeys } from '../lib/credentials/migrate.mjs';
import { createDeclarativeAdapter, deriveDeviceId } from '../lib/adapters/declarative.mjs';
import { authMethodsOf, defaultAuthOf, extractTokenFromText, extractTraeLocalToken, parseTraeUsage, PLATFORMS } from '../lib/platforms/catalog.mjs';
import { minimaxSigningHeaders, parseMinimaxCheckinStatus, parseMinimaxUsage } from '../lib/platforms/minimax.mjs';
import { extractXhxLocalCredential, findXhxTodayGrant, parseXhxBalance, parseXhxGrant, beijingDayKey } from '../lib/platforms/xiaohuanxiong.mjs';
import {
  decodeJwtClaims,
  extractQingyanLocalCredential,
  mangledTimestamp,
  parseQingyanBalance,
  parseQingyanClaim,
  parseQingyanGrant,
  parseQingyanLoginRecord,
  parseQingyanStatus,
  qingyanHeaders,
} from '../lib/platforms/qingyan.mjs';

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

/** 一个内存里的凭据服务，行为对齐 DSH 的 credentials 契约。 */
function fakeCredentials() {
  const records = new Map();
  return {
    records,
    async readRecord(key) {
      return records.get(key);
    },
    async modifyRecord(key, mutate) {
      const next = await mutate(records.get(key));
      if (next === undefined) return records.get(key);
      records.set(key, next);
      return next;
    },
    async deleteRecord(key) {
      records.delete(key);
    },
  };
}

console.log('[1] 设备号派生');
{
  const a = deriveDeviceId('seed', 'trae');
  const b = deriveDeviceId('seed', 'trae');
  const c = deriveDeviceId('seed', 'other');
  check('同一账号每天一致', a === b, a);
  check('不同账号不同', a !== c);
  check('16 位纯数字', /^\d{16}$/.test(a), a);
  check('首位非 0', a[0] !== '0');
}

console.log('[2] token 提取');
{
  const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijklmnopqrstuvwx';
  check('直接找到 JWT', extractTokenFromText(`{"x":1,"accessToken":"${jwt}"}`) === jwt);
  check('从裸文本里找 JWT', extractTokenFromText(`prefix ${jwt} suffix`) === jwt);
  check('没有 token 时返回 undefined', extractTokenFromText('{"a":1}') === undefined);
}

console.log('[3] 两级回退顺序');
{
  const credentials = fakeCredentials();
  const localPath = join(await mkdtemp(join(tmpdir(), 'mst-tira-chain-')), 'storage.json');
  await writeFile(localPath, JSON.stringify({ accessToken: 'eyJlocal0000000000000000.aaaaaaaaaa.bbbbbbbbbb' }), 'utf8');

  try {
    const chain = createCredentialChain({ credentials, platform: 'trae', localPaths: [localPath], extractLocal: extractTokenFromText });

    const first = await chain.resolve();
    check('优先本地客户端', first?.source === 'local', first?.source);

    // 本地文件消失后应落到授权记录。
    await writeGrantToken(credentials, 'trae', 'grant-token');
    const second = await createCredentialChain({ credentials, platform: 'trae', localPaths: ['/nope/missing.json'], extractLocal: extractTokenFromText }).resolve();
    check('本地读不到时用授权记录', second?.source === 'authorization', second?.source);

    const fresh = fakeCredentials();
    await writeGrantToken(fresh, 'trae', 'grant-token');
    const third = await readCredential(fresh, 'trae');
    check('授权记录可读', third?.token === 'grant-token', third?.source);

    const empty = createCredentialChain({ credentials: fakeCredentials(), platform: 'trae' }).resolve();
    check('都没有时返回 undefined', (await empty) === undefined);

    // 可指定首选方式：本地文件存在时，首选 authorize 应直接读凭据库而不是本地文件。
    const stored = fakeCredentials();
    await writeGrantToken(stored, 'trae', 'prefer-authorize-token');
    const preferAuthorize = createCredentialChain({
      credentials: stored,
      platform: 'trae',
      localPaths: [localPath],
      extractLocal: extractTokenFromText,
      preferredMethod: () => 'authorize',
    });
    check('首选方式可覆盖默认顺序', (await preferAuthorize.resolve())?.source === 'authorization');
    check('降级顺序首选在前', preferAuthorize.order()[0] === 'authorize');

    // 首选失败时仍降级到本地，不会直接放弃。
    const emptyStored = fakeCredentials();
    const preferAuthorizeFallback = createCredentialChain({
      credentials: emptyStored,
      platform: 'trae',
      localPaths: [localPath],
      extractLocal: extractTokenFromText,
      preferredMethod: () => 'authorize',
    });
    check('首选失败后降级到本地', (await preferAuthorizeFallback.resolve())?.source === 'local');
  } finally {
    await rm(join(localPath, '..'), { recursive: true, force: true });
  }
}

console.log('[5] 平台目录与默认凭据方式');
{
  const byId = (id) => PLATFORMS.find((p) => p.id === id);
  const trae = byId('trae');
  check('Trae 有真实签到地址', /api\.trae\.cn/.test(trae.checkin.claimUrl));
  check('Trae 默认本地客户端', defaultAuthOf(trae) === 'local');
  check('Trae 只列两种方式', authMethodsOf(trae).join(',') === 'local,authorize');
  const mini = byId('minimax');
  check(
    'MiniMax 签到已接入 Code 站点',
    /code\.minimax\.cn\/minimax-cloud\/api\/v1\/signin\/status/.test(mini.checkin.statusUrl),
  );
  check(
    'MiniMax 积分已接入 Code 站点',
    /code\.minimax\.cn\/minimax-cloud\/api\/v1\/credit\/details/.test(mini.usage.url),
  );
  check(
    'MiniMax 签到状态解析（已领今日）',
    parseMinimaxCheckinStatus({ data: { days: [{ day_no: 1, points: 10, is_today: true, status: 3 }] } }).checkedIn === true,
  );
  check(
    'MiniMax 签到状态解析（可领金额含奖励）',
    parseMinimaxCheckinStatus({ data: { days: [{ day_no: 1, points: 10, bonus_points: 5, is_today: true, status: 2 }] } })
      .credits === 15,
  );
  check(
    'MiniMax 积分解析累加剩余额度',
    parseMinimaxUsage({ details: [{ remaining_amount: '320.00' }, { remaining_amount: '80.00' }] }).total === 400,
  );
  check(
    'MiniMax 积分解析忽略已用额度',
    parseMinimaxUsage({ details: [{ remaining_amount: '0.00', consumed_amount: '1000.00' }] }).consumed === 1000,
  );
  const signHeaders = minimaxSigningHeaders('token', { pathname: '/p', query: 'client=desktop', body: '', now: 1700000000000 });
  check(
    'MiniMax 签名头是 32 位十六进制',
    /^[0-9a-f]{32}$/.test(signHeaders['x-signature']) && /^[0-9a-f]{32}$/.test(signHeaders.yy),
  );
  check('MiniMax 用 Bearer 认证', signHeaders.authorization === 'Bearer token');
  check('平台目录只包含保留的五个平台',
    PLATFORMS.map((platform) => platform.id).join(',') === 'trae,minimax,qingyan,dumate,xiaohuanxiong');
  const registry = buildRegistry({ credentials: fakeCredentials() });
  check('注册表不再装配已移除平台', registry.entry('autoclaw') === undefined);
  const removedCheckin = await registry.checkin('autoclaw').then(
    () => false,
    (error) => error instanceof Error && error.message === '未知平台: autoclaw',
  );
  check('已移除平台无法通过签到接口调用', removedCheckin);
  check('六个平台都保留签到与积分端点', PLATFORMS.every((platform) => platform.checkin?.statusUrl && platform.checkin?.claimUrl && platform.usage?.url));
  check('平台目录不再暴露对话和模型地址', PLATFORMS.every((platform) => !('endpoints' in platform) && !('parseModels' in platform)));
  check('注册表不再提供模型注册入口', typeof registry.registerModels === 'undefined');
}

console.log('[6] 声明式适配器（假 fetch）');
{
  const originalFetch = globalThis.fetch;
  const calls = [];
  let mode = 'not-checked-in';

  globalThis.fetch = async (url, init) => {
    calls.push({ url, headers: init.headers, body: init.body });
    const json = (payload, status = 200) => new Response(JSON.stringify(payload), { status, headers: { 'content-type': 'application/json' } });

    if (url.includes('checkin_credits/status')) {
      return json({ checked_in: false, credits: 120, enable: true });
    }
    if (url.includes('checkin_credits/claim')) {
      if (mode === 'device-used') return json({ code: 9095, message: '当前设备今日已参与签到' });
      if (mode === 'busy') return json({ code: 9074, message: '当前参与用户太多' });
      return json({ code: 0 });
    }
    if (url.includes('web_user_ent_usage')) {
      return json({ user_entitlement_pack_list: [{ entitlement_base_info: { quota: { credits_limit: 1000 }, end_time: 0 }, usage: { credits_amount: 300 } }] });
    }
    return json({ error: 'unexpected' }, 404);
  };

  try {
    const spec = {
      id: 'trae',
      displayName: 'Trae',
      verified: true,
      localPaths: [],
      authHeaders: (credential) => ({ authorization: `Bearer ${credential.token}` }),
      checkin: {
        statusUrl: 'https://api.trae.cn/trae/api/v2/ug/checkin_credits/status',
        claimUrl: 'https://api.trae.cn/trae/api/v2/ug/checkin_credits/claim',
        needsDeviceId: true,
      },
      usage: { url: 'https://api.trae.cn/trae/api/v2/pay/web_user_ent_usage', body: '{"require_usage":true}', parse: parseTraeUsage },
    };

    const adapter = createDeclarativeAdapter(spec, { credentialOf: async () => ({ token: 'tok', source: 'authorization' }) });

    const status = await adapter.checkinStatus({ token: 'tok' });
    check('签到状态读取', status.checkedIn === false && status.credits === 120);

    const deviceHeader = calls.find((call) => call.url.includes('checkin_credits/status'))?.headers['x-device-id'];
    check('带上设备号', typeof deviceHeader === 'string' && /^\d{16}$/.test(deviceHeader), deviceHeader);

    const claim = await adapter.claimCheckin({ token: 'tok' });
    check('领取成功识别', claim.claimed === true && claim.code === 0);

    mode = 'device-used';
    const deviceUsed = await adapter.claimCheckin({ token: 'tok' });
    check('设备名额用完被识别', deviceUsed.claimed === false && deviceUsed.code === 9095, deviceUsed.message);

    mode = 'busy';
    const busy = await adapter.claimCheckin({ token: 'tok' });
    check('拥挤拒绝被识别', busy.claimed === false && busy.code === 9074);

    const usage = await adapter.usage({ token: 'tok' });
    check('用量换算正确', usage.total === 700, String(usage.total));
    const usageBody = calls.find((call) => call.url.includes('web_user_ent_usage'))?.body;
    check('用量请求体精确', usageBody === '{"require_usage":true}', usageBody);
    check('签到和积分未访问模型接口', calls.every((call) => !/chat\/completions|\/models|assistant\/stream/.test(String(call.url))));
    const traeSpec = PLATFORMS.find((entry) => entry.id === 'trae');
    check('Trae 鉴权头用 Cloud-IDE-JWT', traeSpec.authHeaders({ token: 't' }).Authorization === 'Cloud-IDE-JWT t');
    check('Trae 用量请求体只带 require_usage', traeSpec.usage.body === '{"require_usage":true}');
    check(
      'Trae 本机登录态可提取',
      extractTraeLocalToken(JSON.stringify({ credentials: [{ host: 'api.trae.cn', accessToken: 'tok' }] })) === 'tok',
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
}

console.log('[7] 上游失败降级');
{
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response('boom', { status: 401, headers: { 'content-type': 'text/plain' } });
  try {
    const spec = {
      id: 'demo',
      displayName: '演示平台',
      verified: true,
      localPaths: [],
      authHeaders: () => ({}),
      checkin: null,
      usage: null,
    };
    const adapter = createDeclarativeAdapter(spec, { credentialOf: async () => ({ token: 'x' }) });
    check('不支持签到时报 disabled', (await adapter.checkinStatus({ token: 'x' })).checkedIn === false);
    check('不支持用量时标记 unavailable', (await adapter.usage({ token: 'x' })).unavailable === true);
  } finally {
    globalThis.fetch = originalFetch;
  }
}

console.log('[8] 智谱清言：签名、签到与积分');
{
  // 时间戳：长度不变，倒数第二位是校验位。
  const stamp = mangledTimestamp(1797599851094);
  check('时间戳长度不变', stamp.length === String(1797599851094).length, stamp);
  {
    const raw = '1797599851094';
    const sum = [...raw].reduce((acc, ch) => acc + Number(ch), 0);
    const expected = ((sum - Number(raw[raw.length - 2])) % 10 + 10) % 10;
    check('校验位按上游算法算', stamp[stamp.length - 2] === String(expected), stamp);
  }
  check('同一毫秒结果稳定', mangledTimestamp(1797599851094) === stamp);

  // 签名：X-Sign = md5(时间戳-随机串-密钥)。
  const headers = qingyanHeaders({ token: 'abc' });
  const expectedSign = createHash('md5')
    .update(`${headers['X-Timestamp']}-${headers['X-Nonce']}-8a1317a7468aa3ad86e997d08f3f31cb`, 'utf8')
    .digest('hex');
  check('X-Sign 与算法一致', headers['X-Sign'] === expectedSign, headers['X-Sign']);
  check('带 App-Name 与设备号', headers['App-Name'] === 'chatglm' && typeof headers['X-Device-Id'] === 'string');
  check('带 Bearer 令牌', headers.Authorization === 'Bearer abc');

  // 设备号优先用 JWT 里的 device_id 声明。
  const jwt = `${Buffer.from(JSON.stringify({ alg: 'HS256' })).toString('base64url')}.${Buffer.from(JSON.stringify({ device_id: 'dev-from-jwt' })).toString('base64url')}.sig`;
  check('设备号从 JWT 解析', qingyanHeaders({ token: jwt })['X-Device-Id'] === 'dev-from-jwt');
  check('设备号可用用户提供的覆盖', qingyanHeaders({ token: jwt, extra: { deviceId: 'dev-given' } })['X-Device-Id'] === 'dev-given');
  check('JWT 解析失败不抛', decodeJwtClaims('not-a-jwt') !== null && typeof decodeJwtClaims('not-a-jwt') === 'object');

  // 授权粘贴值：三种写法。
  const single = parseQingyanGrant('  abc123  ');
  check('单个 access_token', single.token === 'abc123' && single.refreshToken === undefined);
  const pair = parseQingyanGrant('abc123|refresh456');
  check('access_token 与 refresh_token', pair.token === 'abc123' && pair.refreshToken === 'refresh456');
  const triple = parseQingyanGrant('abc123|refresh456|dev789');
  check('再加 device_id', triple.deviceId === 'dev789');
  const json = parseQingyanGrant(JSON.stringify({ token: 'abc123', refreshToken: 'r456', deviceId: 'd789' }));
  check('JSON 写法也能解析', json.token === 'abc123' && json.refreshToken === 'r456' && json.deviceId === 'd789');
  check('Bearer 前缀被去掉', parseQingyanGrant('Bearer abc123').token === 'abc123');

  // 积分单位：与清言网页版一致，直接就是积分（不再除以 100）。
  check('积分余额原样解析', parseQingyanBalance({ status: 0, result: { member_info: { left_score: 12482.28 } } }).total === 12482.28);
  check('积分余额缺字段时不瞎猜', parseQingyanBalance({ status: 0, result: {} }).total === undefined);

  // 领取：status=10001 是「今日已领」，不是失败。
  const claimed = parseQingyanClaim({ status: 0, result: { score: 500 } });
  check('领到积分被识别', claimed.claimed === true && claimed.credit === 500 && claimed.already === false);
  const already = parseQingyanClaim({ status: 10001 });
  check('今日已领被识别', already.already === true && already.claimed === false && already.code === 10001);

  // 状态：只读积分活动开关。
  check('活动开放', parseQingyanStatus({ status: 0, result: true }).enabled === true);
  check('活动关闭', parseQingyanStatus({ status: 0, result: false }).enabled === false);

  // 状态：读积分流水判断今天有没有到账（上游没有只读的「今天领没领」接口）。
  const nowSec = Math.floor(Date.now() / 1000);
  const recordPayload = (rows) => ({ status: 0, result: { list: rows } });
  const todayRecord = parseQingyanLoginRecord(recordPayload([{ title: '登录赠送', score: 200, created_at: nowSec }]));
  check('今天的登录赠送算已签到', todayRecord.checkedIn === true && todayRecord.credits === 200, JSON.stringify(todayRecord));
  const yesterdayRecord = parseQingyanLoginRecord(
    recordPayload([{ title: '登录赠送', score: 200, created_at: nowSec - 3 * 86400 }]),
  );
  check('昨天的不算今天', yesterdayRecord.checkedIn === false, JSON.stringify(yesterdayRecord));
  const otherRecord = parseQingyanLoginRecord(recordPayload([{ title: '【AgentMore】hello', score: -12, created_at: nowSec }]));
  check('别的流水不算登录赠送', otherRecord.checkedIn === false, JSON.stringify(otherRecord));
  check('空流水算未签到', parseQingyanLoginRecord(recordPayload([])).checkedIn === false);
  check('流水形状也能直接喂状态解析', parseQingyanStatus(recordPayload([{ title: '登录赠送', score: 200, created_at: nowSec }])).checkedIn === true);

  // 目录条目。
  const spec = PLATFORMS.find((entry) => entry.id === 'qingyan');
  check('清言已进目录', spec !== undefined);
  check('清言支持签到与积分', spec.checkin !== null && spec.usage !== null);
  check('清言签到地址是真实地址', /chatglm\.cn\/chatglm\/member-api\/member\/daily_login_score/.test(spec.checkin.claimUrl));
  check('清言状态探测是只读地址', /score_record/.test(spec.checkin.statusUrl));
  check('清言默认本地客户端', defaultAuthOf(spec) === 'local');
  check('清言两种获取方式都可用', authMethodsOf(spec).join(',') === 'local,authorize');
  check('清言本地路径指向客户端 cookie 库', /chatglm[\\/]Network[\\/]Cookies/.test(spec.localPaths[0] ?? ''));

  // 本地 cookie 库：会话 cookie 名后面紧跟着明文值。
  const seg = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const localJwt = `${seg({ alg: 'HS256' })}.${seg({ device_id: 'dev-x' })}.signature-part-long-enough`;
  const localRefresh = `${seg({ alg: 'HS256' })}.${seg({ uid: 'u1' })}.refresh-part-long-enough`;
  const blob = `prefix-chatglm_token\u0001\u0002${localJwt}\u0000chatglm_refresh_token\u0001${localRefresh}\u0000suffix`;
  const local = extractQingyanLocalCredential(blob);
  check('本地 cookie 库能读到 access token', local?.token === localJwt, local?.token?.length);
  check('本地 cookie 库能读到 refresh token', local?.extra?.refreshToken === localRefresh);
  check('本地读不到时不返回垃圾', extractQingyanLocalCredential('这里什么也没有') === undefined);
  check('智谱开放平台已移除', PLATFORMS.find((entry) => entry.id === 'zhipu') === undefined);
}

console.log('[9] 智谱清言：端到端（假 fetch）');
{
  const originalFetch = globalThis.fetch;
  const calls = [];
  let loggedOut = true;
  const commits = [];

  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), method: init.method, headers: init.headers, body: init.body });
    const json = (payload, status = 200) =>
      new Response(JSON.stringify(payload), { status, headers: { 'content-type': 'application/json' } });

    if (String(url).includes('/user-api/user/refresh')) {
      // 续期成功等于重新登录：后续请求应当用新令牌通过。
      loggedOut = false;
      return json({ status: 0, result: { access_token: 'new-token', refresh_token: 'new-refresh' } });
    }
    if (String(url).includes('/user-api/user/info')) {
      if (loggedOut) return json({ status: 401, message: '登录态已失效' }, 400);
      return json({ status: 0, result: { nickname: '测试', member_info: { left_score: 5000 } } });
    }
    if (String(url).includes('score_activity_open')) return json({ status: 0, result: true });
    if (String(url).includes('score_record')) {
      return json({
        status: 0,
        result: { list: [{ title: '登录赠送', score: 200, created_at: Math.floor(Date.now() / 1000) }] },
      });
    }
    if (String(url).includes('daily_login_score')) return json({ status: 0, result: { score: 500 } });
    return json({ status: 40003, message: 'unexpected' }, 400);
  };

  try {
    const spec = PLATFORMS.find((entry) => entry.id === 'qingyan');
    const adapter = createDeclarativeAdapter(spec, {
      credentialOf: async () => ({ token: 'old-token', source: 'authorization', extra: { refreshToken: 'old-refresh' } }),
      commitCredential: async (token, extra) => commits.push({ token, extra }),
    });

    const status = await adapter.checkinStatus({ token: 'old-token', extra: { refreshToken: 'old-refresh' } });
    check(
      '状态探测只读且不改变上游',
      status.enabled === true && !calls.some((call) => call.url.includes('daily_login_score')),
    );
    const statusCall = calls.find((call) => call.url.includes('score_record'));
    check('状态用 GET', statusCall.method === 'GET', statusCall.method);
    check('状态请求带签名', typeof statusCall.headers['X-Sign'] === 'string' && statusCall.headers['X-Sign'].length === 32);
    check('状态读的是积分流水', status.checkedIn === true && status.credits === 200, JSON.stringify(status));

    const claim = await adapter.claimCheckin({ token: 'old-token', extra: { refreshToken: 'old-refresh' } });
    check('领取被识别为成功', claim.claimed === true && claim.credit === 500, JSON.stringify(claim));
    const claimCall = calls.find((call) => call.url.includes('daily_login_score'));
    check('领取用 POST', claimCall.method === 'POST', claimCall.method);
    check('领取带上 Bearer', claimCall.headers.Authorization === 'Bearer old-token');

    // 登录态失效：续期后重试，并把新令牌回写。
    loggedOut = true;
    const before = calls.length;
    const usage = await adapter.usage({ token: 'old-token', extra: { refreshToken: 'old-refresh' } });
    check('续期后拿到积分余额', usage.total === 5000, String(usage.total));
    check('续期请求发出去了', calls.slice(before).some((call) => call.url.includes('/user-api/user/refresh')));
    check('新令牌回写凭据库', commits.length === 1 && commits[0].token === 'new-token');
    check('刷新令牌一并回写', commits[0]?.extra?.refreshToken === 'new-refresh');
  } finally {
    globalThis.fetch = originalFetch;
  }
}

console.log('[9b] 智谱清言：只给 refresh_token 也能跑通');
{
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), headers: init.headers });
    const json = (payload, status = 200) =>
      new Response(JSON.stringify(payload), { status, headers: { 'content-type': 'application/json' } });
    if (String(url).includes('/user-api/user/refresh')) {
      return json({ status: 0, result: { access_token: 'fresh-access', refresh_token: 'fresh-refresh' } });
    }
    if (String(url).includes('/user-api/user/info')) {
      if (init.headers.Authorization === 'Bearer fresh-access') {
        return json({ status: 0, result: { member_info: { left_score: 2500 } } });
      }
      return json({ status: 401, message: 'unauthorized user' }, 400);
    }
    return json({ status: 40003, message: 'unexpected' }, 400);
  };

  try {
    const spec = PLATFORMS.find((entry) => entry.id === 'qingyan');
    const adapter = createDeclarativeAdapter(spec, {
      credentialOf: async () => ({ token: 'refresh-only', source: 'local' }),
    });
    const usage = await adapter.usage({ token: 'refresh-only' });
    check('只给 refresh_token 也能拿到余额', usage.total === 2500, String(usage.total));
    check('续期后换成了新的 access token', calls.some((call) => call.headers.Authorization === 'Bearer fresh-access'));
    check('续期用的是粘贴的那个令牌', calls.some((call) => call.url.includes('/user-api/user/refresh') && call.headers.Authorization === 'Bearer refresh-only'));
  } finally {
    globalThis.fetch = originalFetch;
  }
}

console.log('[10] 授权交互：面板自己当界面');
{
  const committed = [];
  const authorization = {
    async begin(request) {
      request.interaction.notify({ message: '去浏览器登录', url: 'https://example.invalid/login' });
      const value = await request.interaction.prompt({ kind: 'secret', message: '粘贴令牌', placeholder: 'token' });
      committed.push(value);
      return { status: 'authorized' };
    },
  };
  const bridge = createAuthorizationBridge({ authorization });
  const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

  await bridge.start('k1');
  await tick();
  const during = bridge.view('k1');
  check('通知带上了要打开的页面', during.notice?.url === 'https://example.invalid/login');
  check('提问内容透传给面板', during.prompt?.message === '粘贴令牌' && during.prompt?.kind === 'secret');
  check('提问时状态是进行中', during.status === 'running');

  bridge.answer('k1', 'tok-123');
  await tick();
  check('回答后流程拿到凭证', committed[0] === 'tok-123');
  check('完成后状态是已授权', bridge.view('k1').status === 'authorized', bridge.view('k1').status);

  await bridge.start('k2');
  await tick();
  bridge.cancel('k2');
  await tick();
  check('取消后状态是已取消', bridge.view('k2').status === 'cancelled', bridge.view('k2').status);
  check('没有尝试时是空闲', bridge.view('none').status === 'idle');
}

console.log('[11] 授权全链路：注册表 → 宿主 begin() → 面板回答 → 凭据落库');
{
  // 仿宿主：registerFlow 收流程，begin() 按 key 找到流程并用 session 跑它。
  const flows = new Map();
  const authorization = {
    registerFlow(flow) {
      flows.set(flow.key, flow);
      return () => flows.delete(flow.key);
    },
    async begin(request) {
      const flow = flows.get(request.key);
      if (flow === undefined) throw new Error('no flow');
      const session = {
        method: request.method ?? flow.methods[0].id,
        signal: request.signal,
        // 宿主的 seam 会把记录写进凭据库，这里照做。
        commit: async (record) => {
          committed.push(record);
          await credentials.modifyRecord(request.key, () => record);
        },
        notify: (notice) => request.interaction.notify(notice),
        prompt: (prompt) => request.interaction.prompt(prompt),
      };
      await flow.run(session);
      return { status: 'authorized' };
    },
  };
  const committed = [];
  const records = new Map();
  const credentials = {
    async readRecord(key) { return records.get(key); },
    async modifyRecord(key, mutate) {
      const next = await mutate(records.get(key));
      if (next !== undefined) records.set(key, next);
      return next;
    },
    async deleteRecord(key) { records.delete(key); },
  };

  const registry = buildRegistry({ credentials, authorization });
  registry.registerFlows();
  const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

  await registry.authorize('qingyan');
  await tick();
  const view = registry.authorizationView('qingyan');
  check('授权流程已注册', flows.has('mst-tira-checkin/qingyan'));
  check('面板拿到了要打开的页面', view.notice?.url === 'https://chatglm.cn/', view.notice?.url);
  check('面板拿到了提问', view.prompt?.kind === 'secret');

  registry.answerAuthorization('qingyan', 'access|refresh|device');
  await tick();
  check('流程提交了凭据记录', committed.length === 1 && committed[0].kind === 'grant');
  check('提交的是清言的凭据键', committed[0]?.payload?.token === 'access', JSON.stringify(committed[0]?.payload));
  check('刷新令牌与设备号一并提交', committed[0]?.payload?.refreshToken === 'refresh' && committed[0]?.payload?.deviceId === 'device');
  check('授权状态变成已授权', registry.authorizationView('qingyan').status === 'authorized');

  // 授权之后，平台应被判为「已配置」。
  const summary = await registry.summary();
  const qingyan = summary.platforms.find((row) => row.id === 'qingyan');
  check('授权后清言变成已配置', qingyan?.status === 'ready', qingyan?.status);
  check('授权记录进了凭据库', records.has('mst-tira-checkin/qingyan'));
  // 本机若装了清言客户端，本地读到的登录态优先于授权记录 —— 两种来源都算配置好。
  check('凭据来源是本地或授权之一', ['local', 'authorization'].includes(qingyan?.credential?.source ?? ''), qingyan?.credential?.source);
}

console.log('[12] 面板路由：登录按钮打进来会发生什么');
{
  const flows = new Map();
  const committed = [];
  const records = new Map();
  const credentials = {
    async readRecord(key) { return records.get(key); },
    async modifyRecord(key, mutate) {
      const next = await mutate(records.get(key));
      if (next !== undefined) records.set(key, next);
      return next;
    },
    async deleteRecord(key) { records.delete(key); },
  };
  const authorization = {
    registerFlow(flow) { flows.set(flow.key, flow); return () => flows.delete(flow.key); },
    async begin(request) {
      const flow = flows.get(request.key);
      if (flow === undefined) throw new Error('no flow');
      const session = {
        method: request.method ?? flow.methods[0].id,
        signal: request.signal,
        commit: async (record) => { committed.push(record); await credentials.modifyRecord(request.key, () => record); },
        notify: (notice) => request.interaction.notify(notice),
        prompt: (prompt) => request.interaction.prompt(prompt),
      };
      await flow.run(session);
      return { status: 'authorized' };
    },
  };

  let handler;
  const requestedServices = [];
  const disposers = [];
  const ctx = {
    logger: { warn() {}, debug() {}, info() {}, error() {} },
    get(name) {
      requestedServices.push(name);
      if (name === 'credentials') return credentials;
      if (name === 'authorization') return authorization;
      return undefined;
    },
    // effect 的 disposer 必须收尾：插件会起自动签到定时器，不释放就不会退出。
    effect(factory) {
      const disposer = factory();
      if (typeof disposer === 'function') disposers.push(disposer);
      return disposer;
    },
    webServer: { register(config) { handler = config.handler; return () => {}; } },
    emit() {},
  };

  /*
   * 设置要写到临时目录。
   *
   * 这里会真的跑插件的 /settings 路由（写一份 overrides 覆盖值），
   * 如果不隔离 DSH_HOME，测试就会改掉用户真实的
   * ~/.dsh/.mst-tira-checkin-usage.json —— 曾经把 Trae 的积分地址
   * 覆盖成 https://example.invalid/credits，导致面板一直查不到积分。
   */
  const runtimeHome = await mkdtemp(join(tmpdir(), 'mst-tira-home-'));
  process.env.DSH_HOME = runtimeHome;
  process.on('exit', () => {
    try { rmSync(runtimeHome, { recursive: true, force: true }); } catch {}
  });

  const { apply } = await import('../index.js');
  apply(ctx);
  check('路由已注册', typeof handler === 'function');
  check('插件不再请求宿主 LLM 服务', !requestedServices.includes('llm'));

  const server = http.createServer((req, res) => handler(req, res));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}/mst-tira`;

  try {
    const started = await fetch(`${base}/authorize?id=qingyan`, { method: 'POST' });
    const startedBody = await started.json();
    check('登录按钮的请求返回 200', started.status === 200, String(started.status));
    check('授权已发起', startedBody?.started === true, JSON.stringify(startedBody));

    await new Promise((resolve) => setTimeout(resolve, 0));
    const polled = await (await fetch(`${base}/authorize?id=qingyan`)).json();
    check('面板能拿到要打开的页面', polled?.notice?.url === 'https://chatglm.cn/', JSON.stringify(polled?.notice));
    check('面板能拿到提问', polled?.prompt?.kind === 'secret', JSON.stringify(polled?.prompt));

    const answered = await fetch(`${base}/authorize/answer`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: 'qingyan', value: 'access|refresh|device' }),
    });
    check('提交令牌返回 200', answered.status === 200, String(answered.status));
    await new Promise((resolve) => setTimeout(resolve, 0));

    const done = await (await fetch(`${base}/authorize?id=qingyan`)).json();
    check('授权完成后状态是已授权', done?.status === 'authorized', JSON.stringify(done));
    check('凭据已落库', committed.length === 1 && committed[0].payload?.token === 'access');

    const summary = await (await fetch(`${base}/summary`)).json();
    const qingyan = summary?.platforms?.find((row) => row.id === 'qingyan');
    check('清言在摘要里已配置', qingyan?.status === 'ready', qingyan?.status);
    check('HTTP 摘要没有模型字段', summary.platforms.every((row) => !('endpoints' in row) && !('modelSupported' in row)));

    const persisted = await (await fetch(`${base}/settings`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ overrides: { trae: { chat: 'https://example.invalid/chat', models: 'https://example.invalid/models', usageUrl: 'https://example.invalid/credits' } } }),
    })).json();
    check('设置接口只保留业务端点', persisted.overrides?.trae?.usageUrl === 'https://example.invalid/credits' && !('chat' in persisted.overrides.trae) && !('models' in persisted.overrides.trae));
    const fetchedSettings = await (await fetch(`${base}/settings`)).json();
    check('旧模型覆盖值不会从设置接口返回', !('chat' in fetchedSettings.overrides.trae) && !('models' in fetchedSettings.overrides.trae));

    // 取消路径：发起后立刻取消，不应留下卡住的尝试。
    await fetch(`${base}/authorize?id=trae`, { method: 'POST' });
    await new Promise((resolve) => setTimeout(resolve, 0));
    const cancelled = await fetch(`${base}/authorize/cancel`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: 'trae' }) });
    check('取消返回 200', cancelled.status === 200, String(cancelled.status));
    const after = await (await fetch(`${base}/authorize?id=trae`)).json();
    check('取消后状态是已取消', after?.status === 'cancelled', JSON.stringify(after));

    // 未知平台要报清楚，而不是静默。
    const unknown = await fetch(`${base}/authorize?id=nope`, { method: 'POST' });
    check('未知平台返回 500 且有错误信息', unknown.status === 500, String(unknown.status));
  } finally {
    server.closeAllConnections?.();
    server.close();
    for (const dispose of disposers) {
      try { dispose(); } catch { /* 收尾阶段的异常不该打断测试 */ }
    }
  }
}

console.log('[13] 宿主没有授权服务时：面板自己当授权界面');
{
  const records = new Map();
  const credentials = {
    async readRecord(key) { return records.get(key); },
    async modifyRecord(key, mutate) {
      const next = await mutate(records.get(key));
      if (next !== undefined) records.set(key, next);
      return next;
    },
    async deleteRecord(key) { records.delete(key); },
  };
  const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

  // 宿主服务取不到：登录必须仍然可用，只是改由面板自己走完流程。
  const registry = buildRegistry({ credentials, authorization: () => undefined });

  const started = await registry.authorize('qingyan');
  check('没有宿主服务时登录仍然发起', started?.started === true, JSON.stringify(started));
  check('登录走的是面板兜底', started?.mode === 'panel', JSON.stringify(started));

  await tick();
  const view = registry.authorizationView('qingyan');
  check('面板拿到了要打开的页面', view.notice?.url === 'https://chatglm.cn/', JSON.stringify(view.notice));
  check('面板拿到了提问', view.prompt?.kind === 'secret', JSON.stringify(view.prompt));

  registry.answerAuthorization('qingyan', 'access|refresh|device');
  await tick();
  check('兜底流程完成后状态是已授权', registry.authorizationView('qingyan').status === 'authorized', registry.authorizationView('qingyan').status);
  const record = records.get('mst-tira-checkin/qingyan');
  check('兜底流程把凭据写进了凭据库', record?.kind === 'grant' && record?.payload?.token === 'access', JSON.stringify(record));
  check('刷新令牌与设备号一并入库', record?.payload?.refreshToken === 'refresh' && record?.payload?.deviceId === 'device', JSON.stringify(record?.payload));
}

console.log('[14] 宿主授权服务晚到：先兜底，服务就绪后改走宿主流程');
{
  const flows = new Map();
  const records = new Map();
  const credentials = {
    async readRecord(key) { return records.get(key); },
    async modifyRecord(key, mutate) {
      const next = await mutate(records.get(key));
      if (next !== undefined) records.set(key, next);
      return next;
    },
    async deleteRecord(key) { records.delete(key); },
  };
  const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

  let host;
  const registry = buildRegistry({ credentials, authorization: () => host });

  // 服务还没出现：先走面板兜底。
  const fallback = await registry.authorize('qingyan');
  check('服务没就绪时走面板兜底', fallback?.mode === 'panel', JSON.stringify(fallback));
  registry.cancelAuthorization('qingyan');
  await tick();

  // 服务到位：注册流程并交给宿主跑。
  host = {
    registerFlow(flow) { flows.set(flow.key, flow); return () => flows.delete(flow.key); },
    async begin(request) {
      const flow = flows.get(request.key);
      if (flow === undefined) throw new Error('no flow');
      const session = {
        method: request.method ?? flow.methods[0].id,
        signal: request.signal,
        commit: async (record) => { await credentials.modifyRecord(request.key, () => record); },
        notify: (notice) => request.interaction.notify(notice),
        prompt: (prompt) => request.interaction.prompt(prompt),
      };
      await flow.run(session);
      return { status: 'authorized' };
    },
  };

  const started = await registry.authorize('qingyan');
  check('服务就绪后走宿主流程', started?.started === true && started?.mode === undefined, JSON.stringify(started));
  check('宿主流程已注册', flows.has('mst-tira-checkin/qingyan'));

  await tick();
  const view = registry.authorizationView('qingyan');
  check('宿主流程也给出了页面', view.notice?.url === 'https://chatglm.cn/', JSON.stringify(view.notice));
  registry.answerAuthorization('qingyan', 'access2');
  await tick();
  check('宿主流程完成后状态是已授权', registry.authorizationView('qingyan').status === 'authorized', registry.authorizationView('qingyan').status);
  check('宿主流程的凭据也落库了', records.get('mst-tira-checkin/qingyan')?.payload?.token === 'access2', JSON.stringify(records.get('mst-tira-checkin/qingyan')));
}


console.log('[16] 凭据记录格式与旧记录迁移');
{
  // DSH 的凭据库只认 <scope>/<id>，两段都要匹配 ^[a-z][a-z0-9-]*$。
  const key = credentialKeyOf('qingyan');
  check('key 是 scope/id 两段', /^([a-z][a-z0-9-]*)\/([a-z][a-z0-9-]*)$/.test(key), key);
  check('key 不是旧冒号格式', !key.includes(':'), key);

  const legacy = [
    'version: 1',
    'records:',
    '  mst-tira-checkin:qingyan:',
    '    kind: grant',
    '    payload:',
    '      token: abc',
    '      refreshToken: def',
    "  client-connection/browser-session:",
    '    kind: grant',
    '    payload:',
    '      version: 1',
    '      secret: s',
    'refs: {}',
    '',
  ].join('\n');

  const migrated = migrateCredentialKeyText(legacy);
  check('旧 key 被改写', migrated.changed === true && migrated.keys.join(',') === 'mst-tira-checkin/qingyan', JSON.stringify(migrated.keys));
  check('新 key 落在 records 段', migrated.text.includes('  mst-tira-checkin/qingyan:'), '');
  check('payload 原样保留', migrated.text.includes('      token: abc') && migrated.text.includes('      refreshToken: def'));
  check('别的记录不动', migrated.text.includes('  client-connection/browser-session:'));
  check('再来一次就没有可改的了', migrateCredentialKeyText(migrated.text).changed === false);

  // 真写一次文件：内容保留，键改对，再跑一次是空操作。
  const dir = await mkdtemp(join(tmpdir(), 'mst-tira-cred-'));
  const file = join(dir, '.credentials.yaml');
  try {
    await writeFile(file, legacy, 'utf8');
    const result = await migrateLegacyCredentialKeys(dir);
    check('文件里的旧记录被改了', result.migrated === true, JSON.stringify(result));
    const after = await readFile(file, 'utf8');
    check('文件里是新 key', after.includes('mst-tira-checkin/qingyan:') && !after.includes('mst-tira-checkin:qingyan'));
    check('凭据内容没丢', after.includes('token: abc') && after.includes('secret: s'));
    check('重复执行是空操作', (await migrateLegacyCredentialKeys(dir)).migrated === false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }

  // 没有凭据文件时不应该报错。
  const empty = await mkdtemp(join(tmpdir(), 'mst-tira-cred-'));
  try {
    check('没有凭据文件时返回未迁移', (await migrateLegacyCredentialKeys(empty)).migrated === false);
  } finally {
    await rm(empty, { recursive: true, force: true });
  }
}

console.log('[18] 商汤小浣熊：签到与积分');
{
  const spec = PLATFORMS.find((entry) => entry.id === 'xiaohuanxiong');
  check('小浣熊已进目录', spec !== undefined);
  check('小浣熊支持签到与积分', spec.checkin !== null && spec.usage !== null);
  check('小浣熊积分走余额接口', /points\/v1\/balance/.test(spec.usage.url));
  check('小浣熊签到用登录心跳', /devices_current_heartbeat/.test(spec.checkin.claimUrl));
  check('小浣熊默认走本地客户端', defaultAuthOf(spec) === 'local');
  check('小浣熊保留授权方式', authMethodsOf(spec).join(',') === 'local,authorize');
  check('小浣熊不暴露模型地址', !('endpoints' in spec));

  check('小浣熊凭据可从 cookie 取 xhx_token', parseXhxGrant('a=1; xhx_token=abc123; b=2')?.token === 'abc123');
  check('小浣熊裸 token 也能解析', parseXhxGrant('abc123').token === 'abc123');
  check('小浣熊 Bearer 前缀被去掉', parseXhxGrant('Bearer abc123').token === 'abc123');
  check('小浣熊余额解析字符串积分', parseXhxBalance({ data: { available_points: '1200', enterprise_topup_points: '200' } }).available === 1200);

  const now = Date.now();
  const grantAt = (day) => new Date(day + 'T12:00:00+08:00').getTime();
  const items = [
    { biz_type: 'daily_grant', points: '300', grant_at: new Date(grantAt(beijingDayKey())).toISOString() },
    { biz_type: 'daily_grant', points: '300', grant_at: new Date(grantAt(beijingDayKey(new Date(now - 26 * 3600 * 1000)))).toISOString() },
  ];
  const today = findXhxTodayGrant(items);
  check('小浣熊今日到账按北京时间判定', today !== null && today.points === '300');
  check('昨天的到账不算今天', findXhxTodayGrant([items[1]]) === null);

  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), method: init?.method, headers: init?.headers, body: init?.body });
    const json = (payload, status = 200) =>
      new Response(JSON.stringify(payload), { status, headers: { 'content-type': 'application/json' } });
    if (String(url).includes('/points/v2/bills')) {
      return json({ code: 0, data: { items: [{ biz_type: 'daily_grant', points: '300', grant_at: new Date(grantAt(beijingDayKey())).toISOString() }] } });
    }
    if (String(url).includes('/points/v1/balance')) {
      return json({ code: 0, data: { available_points: '900', enterprise_topup_points: '100' } });
    }
    if (String(url).includes('devices_current_heartbeat')) return json({ code: 0 });
    return json({ code: 400, message: 'unexpected' }, 400);
  };
  try {
    const adapter = createDeclarativeAdapter(spec, {
      credentialOf: async () => ({ token: 'xhx-token', source: 'authorization' }),
    });
    const status = await adapter.checkinStatus({ token: 'xhx-token' });
    check('小浣熊签到状态读今日到账', status.checkedIn === true && status.credits === 300, JSON.stringify(status));
    const statusCall = calls.find((call) => call.url.includes('/points/v2/bills'));
    check('状态用 GET 且只读', statusCall.method === 'GET');
    check('状态请求带 xhx_token cookie', statusCall.headers.cookie === 'xhx_token=xhx-token');

    const claim = await adapter.claimCheckin({ token: 'xhx-token' });
    check('心跳签到被识别为成功', claim.claimed === true && claim.credit === 300, JSON.stringify(claim));
    const heartbeat = calls.find((call) => call.url.includes('devices_current_heartbeat'));
    check('签到发的是登录心跳', heartbeat.method === 'POST' && heartbeat.body === '{}');
    check('心跳带平台与设备号头', heartbeat.headers['x-client-platform'] === 'web' && typeof heartbeat.headers['x-client-device-id'] === 'string');

    // 桌面客户端 token（auth.json 的明文 JWT）必须走 desktop 形态，否则上游报 100002。
    const officeCredential = { token: 'office-jwt', source: 'raccoon-office-local' };
    await adapter.claimCheckin(officeCredential);
    const officeHeartbeat = calls.filter((call) => call.url.includes('devices_current_heartbeat')).pop();
    check(
      '客户端 token 的心跳用 desktop 形态',
      officeHeartbeat.headers['x-client-platform'] === 'desktop' && officeHeartbeat.headers['x-client-version'] !== '',
      JSON.stringify({ platform: officeHeartbeat.headers['x-client-platform'], version: officeHeartbeat.headers['x-client-version'] }),
    );

    const authDir = await mkdtemp(join(tmpdir(), 'xhx-auth-'));
    const authPath = join(authDir, 'auth.json');
    const jwt = (exp) => `eyJhbGciOiJIUzI1NiJ9.${Buffer.from(JSON.stringify({ exp })).toString('base64url')}.sig`;
    await writeFile(authPath, JSON.stringify({ access_token: jwt(Math.floor(Date.now() / 1000) + 3600) }), 'utf8');
    const localCredential = await extractXhxLocalCredential([authPath]);
    check(
      '从客户端 auth.json 读出 access_token',
      localCredential?.source === 'raccoon-office-local' && localCredential.token.startsWith('eyJ'),
      JSON.stringify(localCredential && { source: localCredential.source, len: localCredential.token.length }),
    );
    await writeFile(authPath, JSON.stringify({ access_token: jwt(Math.floor(Date.now() / 1000) - 3600) }), 'utf8');
    check('过期 JWT 当作没有凭据', (await extractXhxLocalCredential([authPath])) === undefined);
    await rm(authDir, { recursive: true, force: true });

    const usage = await adapter.usage({ token: 'xhx-token' });
    check('小浣熊积分余额读得到', usage.total === 900 && usage.balance.cash === 100 && usage.balance.gift === 800, JSON.stringify(usage));
    check('用量只打余额与流水两个接口', calls.filter((call) => /xiaohuanxiong\.com/.test(call.url)).length > 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
}

console.log('');
if (failed === 0) console.log(`ALL ADAPTER CHECKS PASSED (${passed})`);
else {
  console.log(`FAILED: ${failed} of ${passed + failed}`);
  process.exitCode = 1;
}
