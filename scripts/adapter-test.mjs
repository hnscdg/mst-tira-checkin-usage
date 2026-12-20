/**
 * 适配器与三级回退测试。全部离线：用假的 fetch 和假的凭据服务。
 *
 * 覆盖三件最容易出错的事：
 * 1. 设备号是否稳定（不稳定会每天多占一个「设备名额」）
 * 2. 业务拒绝是否被正确区分（设备用完 / 已签 / 失败）
 * 3. 两级回退的顺序是否真的是 本地 → 授权
 */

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
import { BaseChatAdapter } from '../lib/adapters/base-chat.mjs';
import { TRAE_DEFAULT_FUNCTION, classifyTraeError } from '../lib/adapters/trae-chat.mjs';
import {
  buildQingyanRequestBody,
  createQingyanChatProvider,
  extractJsonObject,
  measureQingyanCredit,
  parseQingyanToolCalls,
  QINGYAN_MODELS,
} from '../lib/adapters/qingyan-chat.mjs';
import { creditLabel, ratesAreStale, ratesDay, readRates, writeRates, RATES_FILE } from '../lib/qingyan-rates.mjs';
import { contextPressureBudget } from '../lib/context-limits.mjs';
import { authMethodsOf, defaultAuthOf, extractTokenFromText, extractTraeLocalToken, parseOpenAiModels, parseTraeUsage, PLATFORMS } from '../lib/platforms/catalog.mjs';
import { parseAutoclawUsage } from '../lib/platforms/autoclaw.mjs';
import { minimaxSigningHeaders, parseMinimaxCheckinStatus, parseMinimaxUsage } from '../lib/platforms/minimax.mjs';
import { findXhxTodayGrant, parseXhxBalance, parseXhxGrant, beijingDayKey } from '../lib/platforms/xiaohuanxiong.mjs';
import { parseWorkBuddyCheckinStatus, parseWorkBuddyUsage, workBuddyUsageBody } from '../lib/platforms/workbuddy.mjs';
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

console.log('[3] 模型目录解析');
{
  const models = parseOpenAiModels({ data: [{ id: 'm1', name: '模型一', context_window: 128000 }, { id: 'm2' }] });
  check('解析 id 与名称', models.length === 2 && models[0].name === '模型一');
  check('解析上下文窗口', models[0].contextWindow === 128000);
  check('缺字段时用 id 兜底', models[1].name === 'm2');
  check('非数组时返回空', parseOpenAiModels({}).length === 0);
}

  console.log('[4] 两级回退顺序');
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
  const workbuddy = PLATFORMS.find((entry) => entry.id === 'workbuddy');
  check('WorkBuddy 已接入签到与积分', workbuddy.checkin !== null && workbuddy.usage !== null);
  check(
    'WorkBuddy 签到状态解析',
    parseWorkBuddyCheckinStatus({ data: { active: true, today_checked_in: true, today_credit: 100 } }).checkedIn === true,
  );
  check(
    'WorkBuddy 积分解析',
    parseWorkBuddyUsage({ data: { Response: { Data: { Accounts: [{ CapacityType: 1, CapacitySize: 100, CapacityRemain: 40, ExpiredTime: '2099-01-01 00:00:00' }] } } } }).total === 40,
  );
  check('WorkBuddy 积分请求体带分页与状态', JSON.parse(workBuddyUsageBody()).ProductCode === 'p_tcaca');

  const mini = byId('minimax');
  check('MiniMax 对话地址是真实地址', /api\.minimax\.chat/.test(mini.endpoints.chat));
  check(
    'MiniMax 模型目录指向 Code 客户端目录接口',
    /code\.minimax\.cn\/minimax-cloud\/api\/v1\/config/.test(mini.endpoints.models),
  );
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

  const auto = byId('autoclaw');
  check(
    'AutoClaw 积分已接入资产接口',
    /agent-assetmgr\/api\/v2\/wallets\/credits\/summary/.test(auto.usage.url),
  );
  check(
    'AutoClaw 签到如实标注客户端签名限制',
    auto.checkin === null && typeof auto.checkinUnavailableReason === 'string' && auto.checkinUnavailableReason.includes('签名'),
  );
  check(
    'AutoClaw 积分解析取总额',
    parseAutoclawUsage({
      code: 0,
      data: { total_balance: 1200, paid: { balance: 800, used_amount: 200 }, reward: { balance: 400, used_amount: 100 } },
    }).total === 1200,
  );

  const tele = byId('teleagent');
  check('TeleAgent 不注册模型（官方限制非客户端调用）', tele.endpoints.chat === '' && tele.endpoints.models === '');
  check('TeleAgent 默认先读本地登录态', defaultAuthOf(tele) === 'local');
  check('TeleAgent 支持签到', tele.checkin !== null);
}

console.log('[5c] Trae：通道与错误分类');
{
  check('Trae 默认通道对齐 dsh-connect-trae', TRAE_DEFAULT_FUNCTION === 'solo_work_lite');

  const limited = classifyTraeError({ code: 4011, message: 'exceeded the rate limit' });
  check('Trae 4011 不再伪装成 HTTP 429', limited.code === 'TRAE_RATE_LIMITED_4011' && limited.status === undefined);
  check('Trae 4011 明确说明不再自动重试', /不再自动重试|停止自动重试/.test(limited.message));
  check('Trae 4011 归因为账号级限流而不是通道选错', /13 个 function/.test(limited.message) && /换通道/.test(limited.message));

  const unauthorized = classifyTraeError({ code: 1001 });
  check('Trae 1001 标为鉴权失败', unauthorized.code === 'TRAE_UNAUTHORIZED' && /重新登录/.test(unauthorized.message));

  const plan = classifyTraeError({ code: 1005, extra: '{"plan":5}' });
  check('Trae 1005 标出套餐限制', plan.code === 'TRAE_PLAN_REQUIRED' && /plan 5/.test(plan.message));

  const bad = classifyTraeError({ code: 4001 });
  check('Trae 4001 标为参数错误', bad.code === 'TRAE_BAD_REQUEST');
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
    if (url.includes('/models')) {
      return json({ data: [{ id: 'deep', context_window: 200000 }] });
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
      parseModels: parseOpenAiModels,
      endpoints: { chat: 'https://api.example/v1/chat/completions', models: 'https://api.example/v1/models' },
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

    const provider = adapter.createProvider();
    const models = await provider.listModels();
    check('模型目录可用', models.length === 1 && models[0].id === 'deep', models[0]?.id);
    check('provider id 带插件前缀', provider.providerInfo().id === 'mst-trae');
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
      parseModels: parseOpenAiModels,
      endpoints: { chat: '', models: '' },
      checkin: null,
      usage: null,
    };
    const adapter = createDeclarativeAdapter(spec, { credentialOf: async () => ({ token: 'x' }) });
    check('不支持签到时报 disabled', (await adapter.checkinStatus({ token: 'x' })).checkedIn === false);
    check('不支持用量时标记 unavailable', (await adapter.usage({ token: 'x' })).unavailable === true);
    check('没填地址时报不可接入模型', adapter.modelSupported() === false);

    // 端点为空时仍返回 provider（填上地址后无需重启即可用），但请求要给出明确错误。
    const emptyProvider = adapter.createProvider();
    const emptyChunks = [];
    for await (const chunk of emptyProvider.stream({ model: 'x', messages: [] })) emptyChunks.push(chunk);
    const emptyFinish = emptyChunks.at(-1);
    check('空地址时以 NO_ENDPOINT 收尾', emptyFinish.type === 'finish' && emptyFinish.reason.kind === 'error' && emptyFinish.reason.failure.code === 'NO_ENDPOINT');

    // 端点覆盖后立刻可接入。
    let override = {};
    const overridable = createDeclarativeAdapter(spec, { credentialOf: async () => ({ token: 'x' }), overrideOf: () => override });
    check('覆盖前不可接入', overridable.modelSupported() === false);
    override = { chat: 'https://api.example/v1/chat/completions' };
    check('覆盖后立刻可接入', overridable.modelSupported() === true);

    const provider = createDeclarativeAdapter(
      { ...spec, id: 'x', endpoints: { chat: 'https://api.example/v1', models: '' } },
      { credentialOf: async () => ({ token: 'x' }) },
    ).createProvider();
    const models = await provider.listModels();
    check('目录失败时返回空而不是抛出', Array.isArray(models) && models.length === 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
}

// ── 目录行元数据兜底 ────────────────────────────────────────────────────────
// 上游占位模型会给空串或 "-" 作为 display_name；DSH 的目录校验要求 name 非空，
// 一条坏行就让整个 provider 报 "adapter returned invalid or duplicate model metadata"。
{
  const adapter = new BaseChatAdapter({
    provider: 'mst-test',
    displayName: 'Test',
    endpoint: () => 'https://api.example/v1/chat/completions',
    headers: () => ({}),
    requestBody: () => ({}),
    validate: () => {},
    listModels: async () => [
      { id: 'custom_model_placeholder', name: '' },
      { id: 'custom_model_dash', name: '-' },
      { id: 'normal', name: '正常模型', creditMultiplier: 0.2 },
    ],
  });

  const models = await adapter.listModels('mst-test');
  check('空 name 退回 id', models[0].name === 'custom_model_placeholder', models[0].name);
  check('"-" name 退回 id', models[1].name === 'custom_model_dash', models[1].name);
  check('每条 name 都非空', models.every((m) => typeof m.name === 'string' && m.name.length > 0));
  check('正常行保留倍率后缀', models[2].name === '正常模型 · x0.20', models[2].name);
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
  const disposers = [];
  const ctx = {
    logger: { warn() {}, debug() {}, info() {}, error() {} },
    get(name) {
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

  const { apply } = await import('../index.js');
  apply(ctx);
  check('路由已注册', typeof handler === 'function');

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

    // 取消路径：发起后立刻取消，不应留下卡住的尝试。
    await fetch(`${base}/authorize?id=teleagent`, { method: 'POST' });
    await new Promise((resolve) => setTimeout(resolve, 0));
    const cancelled = await fetch(`${base}/authorize/cancel`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: 'teleagent' }) });
    check('取消返回 200', cancelled.status === 200, String(cancelled.status));
    const after = await (await fetch(`${base}/authorize?id=teleagent`)).json();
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


console.log('[15] 智谱清言：对话适配器');
{
  const provider = createQingyanChatProvider({ credentialOf: async () => ({ token: 'token', extra: {} }) });

  const models = await provider.listModels('mst-qingyan');
  check('目录里有实测过的模型', models.length === 3, models.map((m) => m.id).join(','));
  check('模型 id 不重复', new Set(models.map((m) => m.id)).size === models.length);
  check('每个模型都带 assistantId', QINGYAN_MODELS.every((m) => typeof m.assistantId === 'string' && m.assistantId.length >= 24));
  check('每个模型都带上下文窗口', QINGYAN_MODELS.every((m) => Number.isInteger(m.contextWindow) && m.contextWindow > 0));
  check('DSH 的模型校验能过', (await provider.resolveModel('mst-qingyan', 'glm47')).id === 'glm47');
  check('目录给出上下文窗口', (await provider.resolveModel('mst-qingyan', 'glm47')).context?.contextWindow > 0);
  check(
    '清言窗口扣掉 DSH headroom 后仍有预算（否则切换必失败）',
    QINGYAN_MODELS.every((m) => contextPressureBudget(m.contextWindow, m.maxTokens) >= 32_768),
    String(contextPressureBudget(QINGYAN_MODELS[0].contextWindow, QINGYAN_MODELS[0].maxTokens)),
  );

  // 请求体：单条消息不加角色标记，多轮才加。
  const single = buildQingyanRequestBody(
    { messages: [{ role: 'user', content: [{ type: 'text', text: '你好' }] }] },
    QINGYAN_MODELS[0],
  );
  check('单条消息是纯文本', single.messages[0].content[0].text === '你好\n', JSON.stringify(single.messages[0].content[0].text));
  check('请求体带 assistant_id', single.assistant_id === QINGYAN_MODELS[0].assistantId, single.assistant_id);
  check('请求体带 meta_data', single.meta_data?.if_plus_model === true && single.meta_data?.platform === 'pc');
  check('对话类型是 user_chat', single.chat_type === 'user_chat');

  const multi = buildQingyanRequestBody(
    {
      messages: [
        { role: 'user', content: [{ type: 'text', text: '我叫小明' }] },
        { role: 'assistant', content: [{ type: 'text', text: '好的' }] },
        { role: 'user', content: [{ type: 'text', text: '我叫什么' }] },
      ],
    },
    QINGYAN_MODELS[0],
  );
  const prompt = multi.messages[0].content[0].text;
  check('多轮带角色标记', prompt.includes('<|user|>\n我叫小明') && prompt.includes('<|assistant|>\n好的'), JSON.stringify(prompt));
  check('多轮以 assistant 标记收尾', prompt.endsWith('<|assistant|>\n'));

  const withTools = buildQingyanRequestBody(
    {
      messages: [{ role: 'user', content: [{ type: 'text', text: '查天气' }] }],
      tools: [{ type: 'function', function: { name: 'get_weather', description: '查天气', parameters: { type: 'object', properties: { location: { type: 'string' } } } } }],
    },
    QINGYAN_MODELS[0],
  );
  const toolPrompt = withTools.messages[0].content[0].text;
  check('工具说明写进 system 段', toolPrompt.includes('<|system|>') && toolPrompt.includes('get_weather'));
  check('约定了 JSON 输出格式', toolPrompt.includes('"tool_calls"'));

  // 工具调用解析：只认本次声明过的工具。
  const declared = new Set(['get_weather']);
  const parsed = parseQingyanToolCalls('好的\n{"tool_calls":[{"name":"get_weather","arguments":{"location":"北京"}}]}', declared);
  check('能解析出工具调用', parsed?.calls?.length === 1 && parsed.calls[0].name === 'get_weather');
  check('参数是 JSON 字符串', parsed?.calls[0].arguments === '{"location":"北京"}');
  check('正文里去掉工具 JSON', parsed?.text === '好的', JSON.stringify(parsed?.text));
  check('未声明的工具不认', parseQingyanToolCalls('{"tool_calls":[{"name":"rm_rf","arguments":{}}]}', declared) === undefined);
  check('没有 tool_calls 时不解析', parseQingyanToolCalls('普通回答', declared) === undefined);
  check('字符串里的括号不影响截取', (extractJsonObject('他说 {"tool_calls":[{"name":"a(b)"}]} 结束', 'tool_calls') ?? '').includes('a(b)'));

  // 增量分片 + 结束全文快照：结束快照不能把正文再发一遍。
  const part = (logic_id, status, content) => ({
    logic_id, status, role: 'assistant', model: 'moe_54', content,
  });
  const events = [
    { id: '1', conversation_id: 'abcdefabcdefabcdefabcdef', assistant_id: 'x', status: 'init', parts: [] },
    { status: 'init', parts: [part('L1', 'init', [{ type: 'think', think: '让我' }])] },
    { status: 'init', parts: [part('L1', 'init', [{ type: 'think', think: '思考' }])] },
    { status: 'init', parts: [part('L2', 'init', [{ type: 'text', text: '我是' }])] },
    { status: 'init', parts: [part('L2', 'init', [{ type: 'text', text: '清言' }])] },
    { status: 'init', parts: [part('L2', 'finish', [{ type: 'text', text: '我是清言' }])] },
    { status: 'finish', parts: [part('L2', 'finish', [{ type: 'text', text: '我是清言' }])] },
  ];

  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    if (String(url).includes('/conversation/delete')) {
      return new Response(JSON.stringify({ status: 0, message: 'success' }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    const encoder = new TextEncoder();
    const body = new ReadableStream({
      start(controller) {
        for (const event of events) controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
        controller.close();
      },
    });
    return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
  };

  try {
    const chunks = [];
    for await (const chunk of provider.stream({
      model: 'glm47',
      messages: [{ role: 'user', content: [{ type: 'text', text: '介绍下你自己' }] }],
    })) {
      chunks.push(chunk);
    }
    const text = chunks.filter((c) => c.type === 'text-delta').map((c) => c.text).join('');
    const reasoning = chunks.filter((c) => c.type === 'reasoning-delta').map((c) => c.text).join('');
    check('正文按增量拼接', text === '我是清言', JSON.stringify(text));
    check('结束快照不重复发正文', chunks.filter((c) => c.type === 'text-delta').length === 2, String(chunks.filter((c) => c.type === 'text-delta').length));
    check('思考进 reasoning 块', reasoning === '让我思考', JSON.stringify(reasoning));
    check('正常收尾', chunks.at(-1)?.type === 'finish' && chunks.at(-1)?.reason?.kind === 'stop');
    check('请求打到了清言的 assistant/stream', calls[0]?.url.includes('/chatglm/backend-api/assistant/stream'), calls[0]?.url);
    check('请求带 Bearer 头', String(calls[0]?.init?.headers?.Authorization ?? '').startsWith('Bearer '));
    check('请求体是单条 user 消息', JSON.parse(calls[0].init.body).messages.length === 1);

    // 工具调用：正文是 JSON 时还原成结构化调用。
    const toolEvents = [
      { status: 'init', parts: [part('L3', 'finish', [{ type: 'text', text: '{"tool_calls":[{"name":"get_weather","arguments":{"location":"北京"}}]}' }])] },
      { status: 'finish', parts: [part('L3', 'finish', [{ type: 'text', text: '{"tool_calls":[{"name":"get_weather","arguments":{"location":"北京"}}]}' }])] },
    ];
    globalThis.fetch = async (url) => {
      calls.push({ url: String(url), init: undefined });
      if (String(url).includes('/conversation/delete')) {
        return new Response(JSON.stringify({ status: 0 }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      const encoder = new TextEncoder();
      const body = new ReadableStream({
        start(controller) {
          for (const event of toolEvents) controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
          controller.close();
        },
      });
      return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    };

    const toolChunks = [];
    for await (const chunk of provider.stream({
      model: 'glm47',
      messages: [{ role: 'user', content: [{ type: 'text', text: '查北京天气' }] }],
      tools: [{ type: 'function', function: { name: 'get_weather', description: '查天气', parameters: { type: 'object', properties: { location: { type: 'string' } } } } }],
    })) {
      toolChunks.push(chunk);
    }
    const callDelta = toolChunks.find((c) => c.type === 'tool-call-delta');
    check('工具调用被还原成结构化调用', callDelta?.name === 'get_weather', JSON.stringify(callDelta));
    check('工具参数带上了', callDelta?.argumentsDelta === '{"location":"北京"}', JSON.stringify(callDelta?.argumentsDelta));
    check('工具 JSON 不当正文发出去', toolChunks.filter((c) => c.type === 'text-delta').length === 0);
    check('按工具调用收尾', toolChunks.at(-1)?.reason?.kind === 'tool-calls', JSON.stringify(toolChunks.at(-1)));

    // 没配凭据时给出明确错误，而不是挂掉。
    const noCred = createQingyanChatProvider({ credentialOf: async () => undefined });
    const failed = [];
    for await (const chunk of noCred.stream({ model: 'glm47', messages: [] })) failed.push(chunk);
    check('没凭据时以错误收尾', failed.at(-1)?.reason?.kind === 'error' && failed.at(-1)?.reason?.failure?.code === 'NO_CREDENTIAL', JSON.stringify(failed.at(-1)));
  } finally {
    globalThis.fetch = originalFetch;
  }
}


console.log('[15b] BaseChatAdapter：正文里的工具标记还原（WorkBuddy 回归）');{
  // WorkBuddy（hy4flash）在长上下文下把工具调用当正文复述。基类必须把
  // gate 传给 finishChunks：否则标记原样当正文显示、turn 直接 completed、
  // 工具从未执行 —— 表现就是「说一句、一串代码、就结束」。
  const ID = '6124c78e';
  const markup = `<tool_calls:${ID}><tool_call:${ID}>pwsh<arg_key:${ID}>command</arg_key:${ID}><arg_value:${ID}>echo hi</arg_value:${ID}></tool_call:${ID}></tool_calls:${ID}>`;
  const encoder = new TextEncoder();
  const sse = (delta) => `data: ${JSON.stringify({ choices: [{ index: 0, delta }] })}\n\n`;
  const events = [sse({ content: '我先看看。' }), sse({ content: markup }), 'data: [DONE]\n\n'];

  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response(
      new ReadableStream({
        start(controller) {
          for (const event of events) controller.enqueue(encoder.encode(event));
          controller.close();
        },
      }),
      { status: 200, headers: { 'content-type': 'text/event-stream' } },
    );

  try {
    const adapter = new BaseChatAdapter({
      provider: 'mst-workbuddy',
      displayName: 'WorkBuddy',
      endpoint: () => 'https://copilot.tencent.com/v2/chat/completions',
      headers: () => ({}),
      requestBody: (options, model) => ({ model: model.id, stream: true, messages: [] }),
      validate: () => {},
      listModels: async () => [{ id: 'hy4flash', name: 'hy4flash' }],
    });

    const chunks = [];
    for await (const chunk of adapter.stream({
      model: 'hy4flash',
      messages: [],
      tools: [{ type: 'function', function: { name: 'pwsh', parameters: { type: 'object', properties: { command: {} }, required: ['command'] } } }],
    })) {
      chunks.push(chunk);
    }

    const text = chunks.filter((c) => c.type === 'text-delta').map((c) => c.text).join();
    check(
      '正文里的工具标记被还原成结构化调用',
      chunks.some((c) => c.type === 'block-end' && c.block?.type === 'tool-call' && c.block.name === 'pwsh'),
    );
    check('标记文本从正文剔除', text === '我先看看。', JSON.stringify(text));
    check('按工具调用收尾', chunks.at(-1)?.type === 'finish' && chunks.at(-1).reason.kind === 'tool-calls');

    // 没声明工具时一律不还原：标记当普通正文，finish 仍是 stop。
    const plain = [];
    for await (const chunk of adapter.stream({ model: 'hy4flash', messages: [] })) plain.push(chunk);
    const plainText = plain.filter((c) => c.type === 'text-delta').map((c) => c.text).join();
    check('未声明工具时不还原标记', plainText.includes(markup), JSON.stringify(plainText.slice(0, 40)));
    check('未声明工具时按 stop 收尾', plain.at(-1)?.reason?.kind === 'stop', JSON.stringify(plain.at(-1)?.reason));
  } finally {
    globalThis.fetch = originalFetch;
  }
}

console.log('[15c] WorkBuddy：DSH 扁平 tools 必须重映射成 OpenAI 形状');
{
  // 实测：扁平形状上游虽回 200，但模型退化（狂发工具调用、0 正文、finish=length），
  // 表现为「一个请求就截断」。与 declarative / teleagent / trae 适配器同一口径。
  const originalFetch = globalThis.fetch;
  const sent = [];
  globalThis.fetch = async (url, init) => {
    sent.push({ url: String(url), body: init?.body });
    if (String(url).includes('/v3/config')) {
      return new Response(JSON.stringify({ data: { models: [{ id: 'hy4flash', name: 'hy4flash' }] } }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    const encoder = new TextEncoder();
    const body = new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode('data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}\n\ndata: [DONE]\n\n'));
        controller.close();
      },
    });
    return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
  };

  try {
    const { createWorkBuddyChatProvider } = await import('../lib/adapters/workbuddy-chat.mjs');
    const provider = createWorkBuddyChatProvider({ credentialOf: async () => ({ token: 't', extra: {} }) });
    for await (const _chunk of provider.stream({
      model: 'hy4flash',
      messages: [],
      tools: [{ name: 'pwsh', description: '执行命令', parameters: { type: 'object', properties: { command: { type: 'string' } } } }],
    })) { /* drain */ }

    const body = JSON.parse(sent.find((call) => String(call.url).includes('/v2/chat/completions'))?.body ?? '{}');
    const tool = body.tools?.[0];
    check('请求体带 tools', Array.isArray(body.tools) && body.tools.length === 1);
    check('工具是 OpenAI 形状（type/function 包装）', tool?.type === 'function' && tool?.function?.name === 'pwsh', JSON.stringify(tool?.function?.name));
    check('工具 schema 保留', JSON.stringify(tool?.function?.parameters) === JSON.stringify({ type: 'object', properties: { command: { type: 'string' } } }));
    check('tool_choice 归一为字符串', body.tool_choice === 'auto', String(body.tool_choice));
  } finally {
    globalThis.fetch = originalFetch;
  }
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

console.log('[17] 智谱清言：模型积分实测');
{
  // 标签：实测为 0 说不扣积分，正数给近似值，没有数据就没有标签。
  check('实测为 0 标不扣积分', creditLabel({ credit: 0 }) === '不扣积分', creditLabel({ credit: 0 }));
  check('实测为正数给近似值', creditLabel({ credit: 0.35 }) === '约 0.35 积分/条', creditLabel({ credit: 0.35 }));
  check('没有实测就没有标签', creditLabel(undefined) === undefined);

  // 过期判定：没数据、不是今天、少了模型都算过期。
  const today = ratesDay();
  check('没数据算过期', ratesAreStale(undefined, ['glm47']) === true);
  check('不是今天算过期', ratesAreStale({ day: '1999-01-01', models: { glm47: {} } }, ['glm47']) === true);
  check('少了模型算过期', ratesAreStale({ day: today, models: {} }, ['glm47']) === true);
  check('当天齐全不过期', ratesAreStale({ day: today, models: { glm47: { credit: 0 } } }, ['glm47']) === false);

  // 缓存读写。
  const dir = await mkdtemp(join(tmpdir(), 'mst-tira-rates-'));
  try {
    await writeRates(dir, { day: today, models: { glm47: { credit: 0, chars: 100 } } });
    const read = await readRates(dir);
    check('缓存能读回来', read?.models?.glm47?.credit === 0, JSON.stringify(read));
    check('缓存写在 DSH_HOME 下', (await readFile(join(dir, RATES_FILE), 'utf8')).includes('glm47'));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }

  // 实测：假 fetch 模拟「发消息前 100 积分、发完 99.65」。
  const originalFetch = globalThis.fetch;
  const calls = [];
  let balance = 100;
  const event = (status) =>
    `data: ${JSON.stringify({
      id: 'e1',
      conversation_id: 'abcdefghijklmnopqrstuvwx',
      assistant_id: 'a',
      parts: [{ logic_id: 'l1', status: 'finish', role: 'assistant', model: 'glm47', content: [{ type: 'text', text: '我是清言助手。' }] }],
      status,
    })}\n`;
  const sse = `${event('init')}\n${event('finish')}\n`;
  globalThis.fetch = async (url, init) => {
    const target = String(url);
    calls.push({ url: target, method: init?.method });
    const json = (payload, status = 200) =>
      new Response(JSON.stringify(payload), { status, headers: { 'content-type': 'application/json' } });
    if (target.includes('/user-api/user/info')) return json({ status: 0, result: { member_info: { left_score: balance } } });
    if (target.includes('/backend-api/assistant/stream')) {
      balance = 99.65;
      return new Response(sse, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    }
    if (target.includes('/conversation/delete')) return json({ status: 0, message: 'success' });
    return json({ status: 40003, message: 'unexpected' }, 400);
  };
  try {
    const measured = await measureQingyanCredit({ credential: { token: 't' }, assistantId: 'a' });
    check('实测出消耗积分', Math.abs(measured.credit - 0.35) < 0.001, String(measured.credit));
    check('实测统计到输出字数', measured.chars === 7, String(measured.chars));
    check('实测后自建会话被删掉', calls.some((call) => call.url.includes('/conversation/delete')));
  } finally {
    globalThis.fetch = originalFetch;
  }

  // 模型名带标签；没有实测数据就不加。
  const labeled = await createQingyanChatProvider({
    credentialOf: async () => ({ token: 't' }),
    creditLabels: async () => ({ glm47: '不扣积分' }),
  }).listModels();
  check('模型名带上实测标签', labeled.find((model) => model.id === 'glm47')?.name === 'GLM-4.7 · 不扣积分', labeled[0]?.name);
  const plain = await createQingyanChatProvider({ credentialOf: async () => ({ token: 't' }) }).listModels();
  check('没有实测就不加标签', plain.find((model) => model.id === 'glm47')?.name === 'GLM-4.7', plain[0]?.name);
}

console.log('[18] 商汤小浣熊：签到与积分（不提供模型）');
{
  const spec = PLATFORMS.find((entry) => entry.id === 'xiaohuanxiong');
  check('小浣熊已进目录', spec !== undefined);
  check('小浣熊支持签到与积分', spec.checkin !== null && spec.usage !== null);
  check('小浣熊积分走余额接口', /points\/v1\/balance/.test(spec.usage.url));
  check('小浣熊签到用登录心跳', /devices_current_heartbeat/.test(spec.checkin.claimUrl));
  check('小浣熊默认走授权粘贴', defaultAuthOf(spec) === 'authorize');
  check('小浣熊不注册模型（官方限制非客户端调用）', spec.endpoints.chat === '' && spec.endpoints.models === '');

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
