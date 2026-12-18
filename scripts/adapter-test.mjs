/**
 * 适配器与三级回退测试。全部离线：用假的 fetch 和假的凭据服务。
 *
 * 覆盖三件最容易出错的事：
 * 1. 设备号是否稳定（不稳定会每天多占一个「设备名额」）
 * 2. 业务拒绝是否被正确区分（设备用完 / 已签 / 失败）
 * 3. 两级回退的顺序是否真的是 本地 → 授权
 */

import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createCredentialChain } from '../lib/credentials/chain.mjs';
import { readCredential, writeGrantToken } from '../lib/credentials/keys.mjs';
import { createDeclarativeAdapter, deriveDeviceId } from '../lib/adapters/declarative.mjs';
import { BaseChatAdapter } from '../lib/adapters/base-chat.mjs';
import { authMethodsOf, defaultAuthOf, extractTokenFromText, extractTraeLocalToken, parseOpenAiModels, parseTraeUsage, PLATFORMS } from '../lib/platforms/catalog.mjs';
import { parseWorkBuddyCheckinStatus, parseWorkBuddyUsage, workBuddyUsageBody } from '../lib/platforms/workbuddy.mjs';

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
  check('MiniMax 模型目录是真实地址', mini.endpoints.models === 'https://api.minimax.chat/v1/models');

  const tele = byId('teleagent');
  check('TeleAgent 有真实地址', /ai\.ctaigw\.cn\/coding\/v1/.test(tele.endpoints.chat));
  check('TeleAgent 默认浏览器授权', defaultAuthOf(tele) === 'authorize');

  const zhipu = byId('zhipu');
  check('智谱有真实地址', /open\.bigmodel\.cn\/api\/paas\/v4/.test(zhipu.endpoints.chat));

  const tabbit = byId('tabbit');
  check('Tabbit 指向本地反代', /localhost:8787/.test(tabbit.endpoints.chat));
  check('Tabbit 默认浏览器授权', defaultAuthOf(tabbit) === 'authorize');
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
      id: 'zhipu',
      displayName: '智谱清言',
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

console.log('');
if (failed === 0) console.log(`ALL ADAPTER CHECKS PASSED (${passed})`);
else {
  console.log(`FAILED: ${failed} of ${passed + failed}`);
  process.exitCode = 1;
}
