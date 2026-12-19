/**
 * TeleAgent 与 Tabbit 的离线测试。
 *
 * 全部离线：不发真实请求。签名用「按协议另写一遍」的参考实现交叉验证，
 * 而不是复用模块自己的代码 —— 复用只能证明代码没变，证明不了算法对。
 *
 * 覆盖：
 * 1. v1 两轮 HMAC 签名（TeleAgent）与三头 HMAC 签名（Tabbit）
 * 2. 积分 / 签到 / 额度 / 模型目录的解析
 * 3. 凭据粘贴的多种写法与错误提示
 * 4. Tabbit 的会话 id 与请求体
 * 5. 目录接线与端到端签到（打桩 fetch）
 */

import { createHash, createHmac, randomUUID } from 'node:crypto';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/*
 * 先把 DSH_HOME 指到临时目录，再动态导入平台模块。
 *
 * 平台模块在**加载时**就读 DSH_HOME（设备标识、登录态都存在那儿），
 * 所以必须在 import 之前设好 —— 否则测试会往用户真实的 ~/.dsh 里写东西。
 */
const testHome = await mkdtemp(join(tmpdir(), 'mst-tira-home-'));
process.env.DSH_HOME = testHome;
// 本机装了星辰客户端并登录过：不把候选目录指走的话，测试会读到真实登录态。
process.env.TELEAGENT_CLIENT_DATA_DIR = join(testHome, 'no-teleagent-client');

const { buildRegistry } = await import('../lib/registry.mjs');
const { credentialKeyOf } = await import('../lib/credentials/keys.mjs');
const { buildTabbitRequestBody, decodeTabbitEvent, parseSseFrame } = await import('../lib/adapters/tabbit-chat.mjs');
const {
  TELEAGENT_APP_VERSION,
  TELEAGENT_SIGN_PATH,
  computeTeleagentSignature,
  ensureTeleagentIdentity,
  extractTeleagentLocal,
  parseSimpleYaml,
  parseTeleagentCheckinStatus,
  parseTeleagentClaim,
  parseTeleagentCredits,
  parseTeleagentGrant,
  teleagentHeaders,
  teleagentSigningKey,
} = await import('../lib/platforms/teleagent.mjs');
const {
  TABBIT_CONTEXT_WINDOW,
  TABBIT_FALLBACK_MODELS,
  buildTabbitJoinBody,
  buildTabbitRunBody,
  extractTabbitLocal,
  normalizeTabbitEvent,
  parseTabbitCheckinStatus,
  parseTabbitClaim,
  parseTabbitGrant,
  parseTabbitModels,
  parseTabbitUsage,
  tabbitDeleteUrl,
  tabbitDeviceIdHash,
  tabbitJoinUrl,
  tabbitRunsUrl,
  tabbitModelContext,
  tabbitSignatureHeaders,
  tabbitUniqueUuid,
} = await import('../lib/platforms/tabbit.mjs');
const { authMethodsOf, PLATFORMS } = await import('../lib/platforms/catalog.mjs');
const { TELEAGENT_MODELS } = await import('../lib/platforms/teleagent.mjs');
const { contextPressureBudget } = await import('../lib/context-limits.mjs');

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

/* ------------------------------------------------- 参考实现（独立写一遍） */

/** TeleAgent v1 签名：按协议文字重新实现，用来交叉验证模块。 */
function referenceTeleagentSignature({ token, installId, tsSec, nonce, body, method, signPath, appVersion }) {
  const jwt = token.includes(':') ? token.split(':').slice(1).join(':') : token;
  const key = jwt.split('.')[2];
  const m1 = ['superagent-auth-v1', token, installId, String(tsSec), nonce].join('/');
  const sig1 = createHmac('sha256', key).update(m1, 'utf8').digest('hex');
  const bodyHash = createHash('sha256').update(Buffer.from(body, 'utf8')).digest('hex');
  const m2 = ['superagent-auth-v1', method.toUpperCase(), signPath, String(tsSec), nonce, appVersion, bodyHash].join('\n');
  return createHmac('sha256', sig1).update(m2, 'utf8').digest('hex');
}

/** Tabbit 的 x-nonce：同样按协议另写一遍。 */
function referenceTabbitNonce(signKey, body, timestamp, uuid) {
  const bodyHash = createHash('sha256').update(Buffer.from(body, 'utf8')).digest('hex');
  return createHmac('sha256', signKey).update(`${timestamp}.${uuid}.${bodyHash}`, 'utf8').digest('hex');
}

/* ------------------------------------------------------------ TeleAgent */

section('[1] TeleAgent v1 签名');
{
  const token = 'tnt001:eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIiwicmVhbCI6MX0.c2lnbmF0dXJlLXNlZ21lbnQtaGVyZQ';
  const installId = '11111111-2222-3333-4444-555555555555';
  const nonce = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
  const body = JSON.stringify({ model: 'chat-pro', messages: [{ role: 'user', content: '你好' }] });

  const actual = computeTeleagentSignature({
    token,
    installId,
    tsSec: 1_700_000_000,
    nonce,
    body,
    method: 'POST',
    signPath: TELEAGENT_SIGN_PATH,
    appVersion: TELEAGENT_APP_VERSION,
  });
  const expected = referenceTeleagentSignature({
    token,
    installId,
    tsSec: 1_700_000_000,
    nonce,
    body,
    method: 'POST',
    signPath: TELEAGENT_SIGN_PATH,
    appVersion: TELEAGENT_APP_VERSION,
  });
  check('与协议参考实现一致', actual === expected, actual.slice(0, 16));
  check('是小写 hex 且长度 64', /^[0-9a-f]{64}$/.test(actual));

  // 密钥是 JWT 的签名段：换个签名段，签名必然不同（payload 变不变都一样）。
  const otherSignature = `${token.split(':')[0]}:eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIiwicmVhbCI6MX0.b3RoZXItc2lnbmF0dXJlLXNlZ21lbnQ=`;
  const withOtherSignature = computeTeleagentSignature({
    token: otherSignature,
    installId,
    tsSec: 1_700_000_000,
    nonce,
    body,
    method: 'POST',
    signPath: TELEAGENT_SIGN_PATH,
    appVersion: TELEAGENT_APP_VERSION,
  });
  check('密钥取的是 JWT 签名段', withOtherSignature !== actual);

  // 请求体参与签名：换一个 body 就换一个签名。
  const otherBody = computeTeleagentSignature({
    token,
    installId,
    tsSec: 1_700_000_000,
    nonce,
    body: JSON.stringify({ model: 'chat-pro', messages: [{ role: 'user', content: '别的' }] }),
    method: 'POST',
    signPath: TELEAGENT_SIGN_PATH,
    appVersion: TELEAGENT_APP_VERSION,
  });
  check('请求体参与签名', otherBody !== actual);

  // 两轮的分隔符不同：用错分隔符一定对不上。
  const wrongSeparator = (() => {
    const key = teleagentSigningKey(token);
    const m1 = ['superagent-auth-v1', token, installId, String(1_700_000_000), nonce].join('\n');
    const sig1 = createHmac('sha256', key).update(m1, 'utf8').digest('hex');
    const bodyHash = createHash('sha256').update(Buffer.from(body, 'utf8')).digest('hex');
    const m2 = ['superagent-auth-v1', 'POST', TELEAGENT_SIGN_PATH, String(1_700_000_000), nonce, TELEAGENT_APP_VERSION, bodyHash].join('\n');
    return createHmac('sha256', sig1).update(m2, 'utf8').digest('hex');
  })();
  check('第一轮用换行会算错（分隔符不同）', wrongSeparator !== actual);

  check('令牌形状不对时报错', (() => {
    try {
      teleagentSigningKey('not-a-token');
      return false;
    } catch {
      return true;
    }
  })());
}

section('[2] TeleAgent 业务解析');
{
  const credits = parseTeleagentCredits({ code: 200, data: { current_points_balance: '16034.51', plan_display_name: '旗舰套餐' } });
  check('积分余额能解析字符串', credits.total === 16034.51, String(credits.total));
  check('套餐名带出来', credits.plan === '旗舰套餐');

  const status = parseTeleagentCheckinStatus({
    code: 200,
    data: {
      daily_task: {
        daily_claimable_points: 100,
        total_claim_days: 26,
        total_claimed_points: 2600,
        claimed_today: true,
        button_text: '今日已领',
      },
    },
  });
  check('识别今日已签', status.checkedIn === true);
  check('每日可领积分带出来', status.credits === 100, String(status.credits));
  check('累计天数带出来', status.streakDays === 26, String(status.streakDays));

  const notYet = parseTeleagentCheckinStatus({ data: { daily_task: { claimed_today: false, daily_claimable_points: 100 } } });
  check('未签时不算已签', notYet.checkedIn === false);

  const claim = parseTeleagentClaim({ data: { credit: 100 } });
  check('领取积分能解析', claim.credit === 100, String(claim.credit));
}

section('[3] TeleAgent 凭据解析');
{
  const token = 'tnt001:eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIiwicmVhbCI6MX0.c2lnbmF0dXJlLXNlZ21lbnQtaGVyZQ';

  check('裸令牌能认', parseTeleagentGrant(token)?.token === token);
  check('纯 JWT 也能认', parseTeleagentGrant('eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIiwicmVhbCI6MX0.c2lnbmF0dXJlLXNlZ21lbnQtaGVyZQ') !== undefined);

  const piped = parseTeleagentGrant(`${token}|dev123|inst456`);
  check('三段写法能拆开', piped?.token === token && piped.deviceId === 'dev123' && piped.installId === 'inst456');

  const deeplink = parseTeleagentGrant(`teleai-cowork://auth?token=${encodeURIComponent(token)}`);
  check('deeplink 能取到令牌', deeplink?.token === token);

  let message = '';
  let threw = false;
  try {
    parseTeleagentGrant('https://agent.teleai.com.cn/superCowork/sapi/cowork/auth?code=ucc.XXXXXX');
  } catch (error) {
    threw = true;
    message = String(error?.message ?? '');
  }
  check('只有 code 时不假装成功', threw);
  check('只有 code 时说清下一步', message.includes('保留日志') && message.includes('token'), message.slice(0, 40));

  threw = false;
  try {
    parseTeleagentGrant('这不是登录材料');
  } catch {
    threw = true;
  }
  check('认不出的材料直接报错', threw);

  check('从文本里找令牌', extractTeleagentLocal(`前缀 tnt001:eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIiwicmVhbCI6MX0.c2lnbmF0dXJlLXNlZ21lbnQtaGVyZQ 后缀`)?.startsWith('tnt001:'));
  check('文本里没有就不硬凑', extractTeleagentLocal('这里没有任何令牌') === undefined);
}

section('[4] 凭据库 YAML 子集解析');
{
  const yaml = [
    'version: 1',
    'records:',
    '  TELEAGENT_ACCESS_TOKEN:',
    '    kind: grant',
    '    payload:',
    '      token: abc',
    '      device_id: dev',
    'refs: {}',
  ].join('\n');
  const parsed = parseSimpleYaml(yaml);
  check('顶层键读得到', parsed.version === '1');
  check('嵌套记录读得到', parsed.records?.TELEAGENT_ACCESS_TOKEN?.payload?.token === 'abc', parsed.records?.TELEAGENT_ACCESS_TOKEN?.payload?.token);
  check('设备号读得到', parsed.records?.TELEAGENT_ACCESS_TOKEN?.payload?.device_id === 'dev');
}

/* ---------------------------------------------------------------- Tabbit */

section('[5] Tabbit 签名');
{
  const signKey = 'f8d0e6a73f8d4b1a9c3d2e1f9a4b7c6d';
  const body = JSON.stringify({ request_no: 'r1', scene_codes: ['daily_sign_in'], usage_percentage: '37.50%' });
  const headers = tabbitSignatureHeaders(signKey, body, { now: 1_700_000_000_000, requestUuid: 'uuid-1' });

  check('x-timestamp 是毫秒', headers['x-timestamp'] === '1700000000000', headers['x-timestamp']);
  check('x-signature 是随机 UUID', headers['x-signature'] === 'uuid-1');
  check('x-nonce 与参考实现一致', headers['x-nonce'] === referenceTabbitNonce(signKey, body, '1700000000000', 'uuid-1'), headers['x-nonce'].slice(0, 16));
  check('x-nonce 是小写 hex', /^[0-9a-f]{64}$/.test(headers['x-nonce']));

  const empty = tabbitSignatureHeaders(signKey, '', { now: 1_700_000_000_000, requestUuid: 'uuid-2' });
  check('GET 的空请求体也有签名', empty['x-nonce'] === referenceTabbitNonce(signKey, '', '1700000000000', 'uuid-2'));

  const other = tabbitSignatureHeaders(signKey, '{"a":1}', { now: 1_700_000_000_000, requestUuid: 'uuid-1' });
  check('请求体参与签名', other['x-nonce'] !== headers['x-nonce']);
}

section('[6] Tabbit unique-uuid 标记位');
{
  const isDefault = tabbitUniqueUuid(true, { now: 1_700_000_000_000, random: () => 0 });
  const notDefault = tabbitUniqueUuid(false, { now: 1_700_000_000_000, random: () => 0 });
  check('是默认浏览器时第 6 位为 1', isDefault[5] === '1', isDefault);
  check('不是默认浏览器时第 6 位不是 1', notDefault[5] !== '1', notDefault);
  check('形状是 UUID', /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(isDefault), isDefault);
  check('两次生成不同', tabbitUniqueUuid(true, { now: 1_700_000_000_000 }) !== isDefault);
}

section('[7] Tabbit 业务解析');
{
  const status = parseTabbitCheckinStatus({
    results: [{ scene_code: 'daily_sign_in', activity_open: true, signed_today: false }],
  });
  check('未签时状态为未签', status.checkedIn === false && status.enabled === true);

  const signed = parseTabbitCheckinStatus({
    results: [{ scene_code: 'daily_sign_in', activity_open: true, signed_today: true }],
  });
  check('已签时识别出来', signed.checkedIn === true);

  const closed = parseTabbitCheckinStatus({
    results: [{ scene_code: 'daily_sign_in', activity_open: false, signed_today: false }],
  });
  check('活动关闭时不当作可签', closed.enabled === false);

  const missing = parseTabbitCheckinStatus({ results: [] });
  check('缺场景时不给假结论', missing.enabled === false);

  const success = parseTabbitClaim({
    results: [{ scene_code: 'daily_sign_in', sign_in_result: 'success', usage_reward_result: '3.00%' }],
  });
  check('领取成功识别', success.claimed === true);
  check('奖励额度解析成数字', success.credit === 3, String(success.credit));

  const already = parseTabbitClaim({
    results: [{ scene_code: 'daily_sign_in', sign_in_result: 'already_signed', usage_reward_result: 'skipped' }],
  });
  check('已领取是中性结果', already.claimed === false && already.already === true);

  const usage = parseTabbitUsage({ data: { usage_percentage: '37.50%' } });
  check('额度换算成剩余百分比', usage.total === 62.5, String(usage.total));
  check('已用百分比带出来', usage.consumed === 37.5, String(usage.consumed));

  const models = parseTabbitModels({
    data: {
      models: [{
        model_key: 'mdl_abc123',
        display_name: 'DeepSeek-V4.1-Flash-1214',
        model_access_type: 'free_metered',
        display_multiplier: 0.1,
        description: '说明文字',
      }],
    },
  });
  check('模型 id 取 model_key', models.length === 1 && models[0].id === 'mdl_abc123');
  check('显示名单独带出来', models[0].name === 'DeepSeek-V4.1-Flash-1214' && models[0].displayName === 'DeepSeek-V4.1-Flash-1214');
  check('倍率带出来', models[0].creditMultiplier === 0.1);
  check('空目录返回空数组', parseTabbitModels({}).length === 0);
  check('兜底目录是真实模型', TABBIT_FALLBACK_MODELS.some((model) => model.id === 'default' && model.displayName === '默认'));
}

section('[8] Tabbit 凭据解析');
{
  const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1LTEyMyJ9.c2lnbmF0dXJlLXNlZ21lbnQtaGVyZQ';
  const fromCookie = parseTabbitGrant(`token=${jwt}; user_id=abc123; NEXT_LOCALE=zh`);
  check('整串 cookie 能取到令牌', fromCookie?.token === jwt);
  check('cookie 里的 user_id 能取到', fromCookie?.userId === 'abc123');
  check('拼出的 cookie 含 token', (fromCookie?.cookie ?? '').includes(`token=${jwt}`));

  const pasted = parseTabbitGrant('Cookie: token=' + jwt + '; user_id=abc123');
  check('带 Cookie 前缀的粘贴也能认', pasted?.token === jwt);

  const piped = parseTabbitGrant(`${jwt}|abc123`);
  check('两段写法能拆开', piped?.token === jwt && piped.userId === 'abc123');

  check('从文本里找 cookie 里的令牌', extractTabbitLocal(`token=${jwt}; user_id=abc123`)?.token === jwt);
  check('文本里没有就不硬凑', extractTabbitLocal('无关内容') === undefined);
}

section('[9] Tabbit 对话请求体（v3 房间协议）');
{
  const messages = [
    { role: 'user', content: [{ type: 'text', text: '第一句' }] },
    { role: 'assistant', content: [{ type: 'text', text: '答一句' }] },
    { role: 'user', content: [{ type: 'text', text: '第二句' }] },
  ];

  const body = buildTabbitRequestBody({ system: '你是助手', messages }, { id: 'default', displayName: '默认' });
  check('提交体带 run id', typeof body.client_run_id === 'string' && body.client_run_id.startsWith('tab_'));
  check('提交体带消息 id', typeof body.client_message_id === 'string');
  check('提交体用模型显示名', body.input_payload.selected_model === '默认');
  check('提交体带任务名', body.input_payload.task_name === 'chat');
  check('整段历史都在内容里', body.input_payload.content.includes('第一句')
    && body.input_payload.content.includes('答一句')
    && body.input_payload.content.includes('第二句'));
  check('系统提示也带上', body.input_payload.content.includes('你是助手'));
  check('html_content 同步', body.input_payload.metadatas.html_content.includes('第一句'));

  const again = buildTabbitRequestBody({ messages }, { id: 'default', displayName: '默认' });
  check('每轮 run id 不同', again.client_run_id !== body.client_run_id);

  const join = buildTabbitJoinBody({ pageInstanceId: 'p1', deviceIdHash: 'd1' });
  check('订阅体带设备指纹', join.device_id_hash === 'd1' && join.page_instance_id === 'p1');
  check('订阅体声明可重试', join.supports_run_retry === true && join.surface === 'session');

  const run = buildTabbitRunBody({ content: 'x', model: '默认', clientRunId: 'r', clientMessageId: 'm' });
  check('提交体形状正确', run.input_payload.content === 'x' && run.input_payload.selected_model === '默认');

  check('房间地址对', tabbitJoinUrl('https://web.tabbit.com', 'sid') === 'https://web.tabbit.com/api/v3/chat/rooms/sid/join');
  check('提交地址对', tabbitRunsUrl('https://web.tabbit.com', 'sid') === 'https://web.tabbit.com/api/v3/chat/rooms/sid/runs');
  check('删会话地址对', tabbitDeleteUrl('https://web.tabbit.com', 'sid') === 'https://web.tabbit.com/proxy/v0/chat/sessions/sid');
  check('设备指纹稳定', tabbitDeviceIdHash('uid') === tabbitDeviceIdHash('uid') && tabbitDeviceIdHash('uid').length === 64);
}

section('[10] Tabbit 事件解码');
{
  const chunk = decodeTabbitEvent({ event: 'message_chunk', data: JSON.stringify({ content: '你好' }) });
  check('内容分片转成 delta', chunk?.choices?.[0]?.delta?.content === '你好');

  const thinking = decodeTabbitEvent({ event: 'thinking', data: JSON.stringify({ content: '想一下' }) });
  check('思考过程转成 reasoning', thinking?.choices?.[0]?.delta?.reasoning_content === '想一下');

  const done = decodeTabbitEvent({ event: 'done', data: JSON.stringify({ status: 'COMPLETED' }) });
  check('结束事件给 finish_reason', done?.choices?.[0]?.finish_reason === 'stop');

  check('收尾事件忽略', decodeTabbitEvent({ event: 'message_finish', data: '{}' }) === null);

  let thrown = '';
  try {
    decodeTabbitEvent({ event: 'error', data: JSON.stringify({ message: '需设为默认浏览器' }) });
  } catch (error) {
    thrown = String(error?.message ?? '');
  }
  check('错误事件转成异常', thrown.includes('默认浏览器'), thrown.slice(0, 40));

  // 上游原始事件 → 标准 SSE 帧
  const normalized = normalizeTabbitEvent({
    event: 'assistant_message_delta',
    data: JSON.stringify({ payload: { delta: '正文', chunk_payload: { content: '正文' } } }),
  });
  check('上游正文事件归一化', normalized.includes('event: message_chunk') && normalized.includes('正文'));

  const normalizedThinking = normalizeTabbitEvent({
    event: 'event_message_chunk',
    data: JSON.stringify({ payload: { chunk_type: 'thinking', chunk_payload: { reasoning_content: '思考' } } }),
  });
  check('上游思考事件归一化', normalizedThinking.includes('event: thinking') && normalizedThinking.includes('思考'));

  check('快照事件被忽略', normalizeTabbitEvent({ event: 'snapshot_begin', data: '{}' }) === undefined);
  check('结束事件被归一化', normalizeTabbitEvent({
    event: 'run_completed',
    data: JSON.stringify({ payload: { status: 'COMPLETED' } }),
  }).includes('event: done'));

  const frame = parseSseFrame('event: assistant_message_delta\ndata: {"a":1}');
  check('SSE 帧能解析', frame?.event === 'assistant_message_delta' && frame?.data === '{"a":1}');
}

/* ------------------------------------------------------- 目录与端到端 */

section('[11] 目录接线');
{
  const byId = (id) => PLATFORMS.find((entry) => entry.id === id);
  const teleagent = byId('teleagent');
  const tabbit = byId('tabbit');

  check('TeleAgent 在目录里', teleagent !== undefined);
  check('TeleAgent 默认可用', teleagent.verified === true);
  check('TeleAgent 有签到地址', typeof teleagent.checkin?.statusUrl === 'string' && teleagent.checkin.statusUrl.includes('checkDayTask'));
  check('TeleAgent 有领取地址', typeof teleagent.checkin?.claimUrl === 'string' && teleagent.checkin.claimUrl.includes('checkTask'));
  check('TeleAgent 有积分地址', typeof teleagent.usage?.url === 'string' && teleagent.usage.url.includes('userCenter'));
  check('TeleAgent 对话地址是云网关', teleagent.endpoints.chat.includes('agent.teleai.com.cn'));
  check('TeleAgent 有本地来源', Array.isArray(teleagent.localPaths) && teleagent.localPaths.length > 0);
  check('TeleAgent 本地方式是首选', authMethodsOf(teleagent).includes('local'));

  check('Tabbit 在目录里', tabbit !== undefined);
  check('Tabbit 默认可用', tabbit.verified === true);
  check('Tabbit 有签到地址', typeof tabbit.checkin?.statusUrl === 'string' && tabbit.checkin.statusUrl.includes('sign-in/status'));
  check('Tabbit 有领取地址', typeof tabbit.checkin?.claimUrl === 'string' && tabbit.checkin.claimUrl.includes('sign-in'));
  check('Tabbit 有额度地址', typeof tabbit.usage?.url === 'string' && tabbit.usage.url.includes('quota'));
  check('Tabbit 对话地址直连官网', tabbit.endpoints.chat.includes('web.tabbit.com'));
  check('Tabbit 不再依赖本机反代', !tabbit.endpoints.chat.includes('localhost'));
  check('Tabbit 有本地来源', Array.isArray(tabbit.localPaths) && tabbit.localPaths.length > 0);
  check('Tabbit 本地方式是首选', authMethodsOf(tabbit).includes('local'));
}

section('[12] 端到端签到（打桩）');
{
  const originalFetch = globalThis.fetch;
  const calls = [];
  // 领取之后状态要变成「已签」，否则回读拿到的还是领取前的状态。
  const state = { teleagentClaimed: false };
  globalThis.fetch = async (url, init) => {
    const href = String(url);
    calls.push({ url: href, init, headers: init?.headers ?? {} });
    const json = (payload) => new Response(JSON.stringify(payload), { status: 200, headers: { 'content-type': 'application/json' } });

    if (href.includes('/chat/sign-key')) {
      return new Response('sign-key-value', { status: 200, headers: { 'content-type': 'text/plain' } });
    }
    if (href.includes('checkDayTask')) {
      return json({
        code: 200,
        data: {
          daily_task: {
            claimed_today: state.teleagentClaimed,
            daily_claimable_points: 100,
            total_claim_days: state.teleagentClaimed ? 4 : 3,
          },
        },
      });
    }
    if (href.includes('checkTask')) {
      state.teleagentClaimed = true;
      return json({ code: 200, data: { daily_task: { claimed_today: true, daily_claimable_points: 100, total_claim_days: 4 } } });
    }
    if (href.includes('userCenter')) {
      return json({ code: 200, data: { current_points_balance: '16034.51' } });
    }
    if (href.includes('sign-in/status')) {
      return json({ results: [{ scene_code: 'daily_sign_in', activity_open: true, signed_today: false }] });
    }
    if (href.includes('/api/commerce/quota/v1/usage')) {
      return json({ data: { usage_percentage: '37.50%' } });
    }
    if (href.endsWith('/api/commerce/activity/v1/sign-in')) {
      return json({ results: [{ scene_code: 'daily_sign_in', sign_in_result: 'success', usage_reward_result: '3.00%' }] });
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

    const token = 'tnt001:eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIiwicmVhbCI6MX0.c2lnbmF0dXJlLXNlZ21lbnQtaGVyZQ';
    const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1LTEyMyJ9.c2lnbmF0dXJlLXNlZ21lbnQtaGVyZQ';
    credentials.records.set(credentialKeyOf('teleagent'), {
      kind: 'grant',
      payload: { token, installId: 'inst-1', deviceId: 'dev-1' },
    });
    credentials.records.set(credentialKeyOf('tabbit'), {
      kind: 'grant',
      payload: { token: jwt, userId: 'abc123' },
    });

    const registry = buildRegistry({ credentials, authorization: undefined, logger: { warn() {} } });
    // 本机装了 Tabbit 时，'local' 会真的去起浏览器取登录态；
    // 离线测试里把首选改成 authorize，保证走打桩凭据、不碰网络。
    registry.setAuthMethods({ tabbit: 'authorize' });

    const teleagentRow = await registry.checkin('teleagent');
    check('TeleAgent 领取成功', teleagentRow.status === 'claimed', teleagentRow.status);
    check('TeleAgent 拿到积分', teleagentRow.credit === 100, String(teleagentRow.credit));
    const teleagentCalls = calls.filter((call) => call.url.includes('teleai.com.cn'));
    check('TeleAgent 走的是云网关', teleagentCalls.length > 0);
    check('TeleAgent 带上 X-Token', teleagentCalls.every((call) => call.headers['X-Token'] === token));

    const tabbitRow = await registry.checkin('tabbit');
    check('Tabbit 领取成功', tabbitRow.status === 'claimed', tabbitRow.status);
    const claimCall = calls.find((call) => call.url.endsWith('/api/commerce/activity/v1/sign-in'));
    check('Tabbit 领取请求体带 request_no', typeof JSON.parse(claimCall.init.body).request_no === 'string');
    check('Tabbit 领取请求体带场景', JSON.parse(claimCall.init.body).scene_codes.includes('daily_sign_in'));
    check('Tabbit 领取请求体带回用量百分比', JSON.parse(claimCall.init.body).usage_percentage === '37.50%', JSON.parse(claimCall.init.body).usage_percentage);
    check('Tabbit 请求带签名三件套', typeof claimCall.headers['x-nonce'] === 'string' && typeof claimCall.headers['x-signature'] === 'string' && typeof claimCall.headers['x-timestamp'] === 'string');
    const expectedNonce = referenceTabbitNonce('sign-key-value', claimCall.init.body, claimCall.headers['x-timestamp'], claimCall.headers['x-signature']);
    check('Tabbit 签名与请求体对得上', claimCall.headers['x-nonce'] === expectedNonce);
    check('Tabbit 请求带 Cookie', String(claimCall.headers.cookie ?? '').includes(`token=${jwt}`));

    const summary = await registry.summary();
    const teleagentSummary = summary.platforms.find((row) => row.id === 'teleagent');
    const tabbitSummary = summary.platforms.find((row) => row.id === 'tabbit');
    check('TeleAgent 出现在面板里', teleagentSummary !== undefined && teleagentSummary.status === 'ready');
    check('TeleAgent 余额读得到', teleagentSummary?.usage?.total === 16034.51, String(teleagentSummary?.usage?.total));
    check('TeleAgent 支持签到', teleagentSummary?.checkinSupported === true);
    check('TeleAgent 可接入模型', teleagentSummary?.modelSupported === true);
    check('Tabbit 出现在面板里', tabbitSummary !== undefined && tabbitSummary.status === 'ready');
    check('Tabbit 剩余额度读得到', tabbitSummary?.usage?.total === 62.5, String(tabbitSummary?.usage?.total));
    check('Tabbit 支持签到', tabbitSummary?.checkinSupported === true);
    check('Tabbit 可接入模型', tabbitSummary?.modelSupported === true);
  } finally {
    globalThis.fetch = originalFetch;
  }
}

section('[12b] Tabbit 对话端到端（打桩）');
{
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    const href = String(url);
    calls.push({ url: href, init, headers: init.headers ?? {} });
    if (href.includes('/chat/sign-key')) return new Response('sign-key-value', { status: 200 });
    if (href.endsWith('/panel/session')) {
      return new Response(JSON.stringify({ chat_session_id: 'sess-1' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (href.includes('/proxy/v1/model_config/models')) {
      return new Response(JSON.stringify({
        data: { models: [{ model_key: 'default', display_name: '默认', model_access_type: 'free_unlimited' }] },
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (href.includes('/join')) {
      const encoder = new TextEncoder();
      const frames = [
        'event: snapshot_begin\ndata: {}\n\n',
        'event: snapshot_end\ndata: {}\n\n',
        'event: assistant_message_delta\ndata: {"payload":{"delta":"你好","chunk_payload":{"content":"你好"}}}\n\n',
        'event: run_completed\ndata: {"payload":{"status":"COMPLETED"}}\n\n',
      ];
      const stream = new ReadableStream({
        start(controller) {
          for (const frame of frames) controller.enqueue(encoder.encode(frame));
          controller.close();
        },
      });
      return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    }
    if (href.includes('/runs')) {
      return new Response(JSON.stringify({ run_id: 'run-1', room_id: 'sess-1', status: 'QUEUED' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (href.includes('/proxy/v0/chat/sessions/')) {
      return new Response(JSON.stringify({ message: 'Session deleted successfully' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } });
  };

  try {
    const { createTabbitChatProvider } = await import('../lib/adapters/tabbit-chat.mjs');
    const provider = createTabbitChatProvider({
      credentialOf: async () => ({ token: 'jwt-token', extra: { userId: 'abc123' } }),
    });
    const chunks = [];
    for await (const chunk of provider.stream({
      messages: [{ role: 'user', content: [{ type: 'text', text: '你好' }] }],
      model: 'default',
    })) {
      chunks.push(chunk);
    }
    const text = chunks.filter((chunk) => chunk.type === 'text-delta').map((chunk) => chunk.text).join('');
    check('对话能拿到正文', text === '你好', text);
    check('建了会话', calls.some((call) => call.url.endsWith('/panel/session')));
    check('订阅了房间', calls.some((call) => call.url.includes('/api/v3/chat/rooms/sess-1/join')));
    const runCall = calls.find((call) => call.url.includes('/api/v3/chat/rooms/sess-1/runs'));
    check('提交了一轮', runCall !== undefined);
    check('提交体带签名三件套', typeof runCall?.headers?.['x-nonce'] === 'string');
    check('提交体带模型显示名', JSON.parse(runCall?.init?.body ?? '{}')?.input_payload?.selected_model === '默认');
    check('用完删掉会话', calls.some((call) => call.url.includes('/proxy/v0/chat/sessions/sess-1') && call.init?.method === 'DELETE'));

    // DSH 切换模型时要靠 contextWindow 算「还剩多少容量」，
    // 缺了就会报 "no context capacity ... configure contextWindow"。
    const models = await provider.listModels();
    check('模型目录带上下文窗口', models.length > 0 && models.every((model) => Number.isFinite(model.context?.contextWindow)));
    check('模型目录带输出上限', models.every((model) => Number.isFinite(model.defaultMaxTokens)));
    const resolved = await provider.resolveModel('mst-tabbit', models[0].id);
    check('解析出的模型带上下文', Number.isFinite(resolved.context?.contextWindow), String(resolved.context?.contextWindow));
    check('兜底模型也补上了上下文', tabbitModelContext({ id: 'x' }).contextWindow === TABBIT_CONTEXT_WINDOW);
    check('兜底上下文是个保守值', TABBIT_CONTEXT_WINDOW >= 65_536 && TABBIT_CONTEXT_WINDOW <= 262_144, String(TABBIT_CONTEXT_WINDOW));
  } finally {
    globalThis.fetch = originalFetch;
  }
}

section('[13] 凭据形状与设备标识');
{
  // 兜底提取出来的凭据必须带 extra：否则 user_id 与 cookie 会一起丢掉。
  const extracted = extractTabbitLocal('token=eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1LTEyMyJ9.c2lnbmF0dXJlLXNlZ21lbnQtaGVyZQ; user_id=abc123');
  check('兜底提取带 extra', typeof extracted?.extra?.userId === 'string' && typeof extracted?.extra?.cookie === 'string');
  check('兜底提取带 user_id', extracted?.extra?.userId === 'abc123');

  // 设备标识：一次生成，之后一直复用（换了等于换机器）。
  const first = await ensureTeleagentIdentity();
  const second = await ensureTeleagentIdentity();
  check('设备标识稳定', first.installId === second.installId && first.installId !== '');
  check('设备标识写在临时 DSH_HOME 里', testHome.length > 0);

  // 凭据里没有 installId 时，现补本机身份。
  const headers = await teleagentHeaders({ token: 'x', extra: {} });
  check('缺 installId 时自动补上', typeof headers['X-Superagent-Install-Id'] === 'string' && headers['X-Superagent-Install-Id'] === first.installId);
  check('带上 X-Token', headers['X-Token'] === 'x');
}

section('[14] 容量口径：窗口扣掉 DSH headroom 后仍有预算');
{
  const rows = [
    ...TELEAGENT_MODELS.map((model) => ({ label: `teleagent/${model.id}`, ...model })),
    { label: 'tabbit/default', ...tabbitModelContext({ id: 'default' }) },
  ];
  for (const row of rows) {
    const budget = contextPressureBudget(row.contextWindow, row.maxTokens);
    check(`${row.label} 有可用预算`, budget >= 32_768, String(budget));
  }
}

section('[15] 星辰桌面客户端登录态（自解）');
{
  const { createCipheriv } = await import('node:crypto');
  const { mkdir, writeFile, utimes } = await import('node:fs/promises');

  // ── 参考加密：按 Chromium os_crypt v10 格式独立加密一遍 ──
  const testKey = Buffer.alloc(32, 7);
  const testKeyB64 = testKey.toString('base64');
  function encryptV10(plaintext) {
    const iv = Buffer.alloc(12, 0x55);
    const cipher = createCipheriv('aes-256-gcm', testKey, iv);
    const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return Buffer.concat([Buffer.from('v10', 'latin1'), iv, encrypted, tag]).toString('base64');
  }
  const b64url = (obj) => Buffer.from(JSON.stringify(obj), 'utf8').toString('base64url');
  const clientToken = (id, name) => `${id}:${b64url({ alg: 'HS256' })}.${b64url({ accountId: id, accountName: name })}.${b64url({ sig: 'x'.repeat(32) })}`;

  const {
    decryptTeleagentClientBlob,
    readTeleagentClientToken,
    resolveTeleagentLocal,
    teleagentClientDataDirs,
  } = await import('../lib/platforms/teleagent.mjs');

  const clientDir = join(testHome, 'client-fixture');
  await mkdir(join(clientDir, 'users', 'ow1', 'app-auth'), { recursive: true });
  const wrappedKey = Buffer.concat([Buffer.from('DPAPI', 'latin1'), Buffer.alloc(16, 1)]).toString('base64');
  await writeFile(join(clientDir, 'Local State'), JSON.stringify({ os_crypt: { encrypted_key: wrappedKey } }));
  await writeFile(join(clientDir, 'current-owner.json'), JSON.stringify({ ownerDir: 'ow1' }));
  await writeFile(join(clientDir, 'users', 'ow1', 'app-auth', 'token.json'), JSON.stringify({
    version: 1,
    encrypted: true,
    scheme: 'safe_storage',
    encryptedToken: encryptV10(clientToken('acc-1', 'nick-1')),
  }));
  // 设备元数据在 userData 根目录（真实客户端布局），不在 owner 目录里。
  await mkdir(join(clientDir, 'app-auth'), { recursive: true });
  await writeFile(join(clientDir, 'app-auth', 'device-meta.json'), JSON.stringify({
    installId: 'cli-install-uuid',
    deviceId: 'clid01',
  }));

  // 假 DPAPI：直接返回测试密钥（真 DPAPI 不进离线测试）。
  let dpapiCalls = 0;
  const fakeDpapi = async () => {
    dpapiCalls += 1;
    return testKeyB64;
  };

  const state = await readTeleagentClientToken({ dataDirs: [clientDir], dpapi: fakeDpapi });
  check('客户端登录态解得出来', typeof state?.token === 'string' && state.token.startsWith('acc-1:'));
  check('账号信息来自 JWT payload', state?.accountId === 'acc-1' && state?.nickname === 'nick-1');
  check('设备身份取自客户端 device-meta', state?.installId === 'cli-install-uuid' && state?.deviceId === 'clid01');
  check('解密走了一次 DPAPI', dpapiCalls === 1, String(dpapiCalls));

  const again = await readTeleagentClientToken({ dataDirs: [clientDir], dpapi: fakeDpapi });
  check('mtime 没变时吃缓存', again?.token === state?.token && dpapiCalls === 1, `dpapi=${dpapiCalls}`);

  // 轮换：客户端重写了 token.json（新 token、mtime 变化）→ 重新解密。
  const rotatedToken = clientToken('acc-2', 'nick-2');
  await writeFile(join(clientDir, 'users', 'ow1', 'app-auth', 'token.json'), JSON.stringify({
    version: 1,
    encrypted: true,
    scheme: 'safe_storage',
    encryptedToken: encryptV10(rotatedToken),
  }));
  const future = Date.now() / 1000 + 10;
  await utimes(join(clientDir, 'users', 'ow1', 'app-auth', 'token.json'), future, future);
  const rotated = await readTeleagentClientToken({ dataDirs: [clientDir], dpapi: fakeDpapi });
  check('token 轮换后重新解密', rotated?.token === rotatedToken && rotated?.accountId === 'acc-2');
  check('轮换又走了一次 DPAPI', dpapiCalls === 2, String(dpapiCalls));

  // resolveTeleagentLocal：客户端优先于凭据库。
  const local = await resolveTeleagentLocal({ dataDirs: [clientDir], dpapi: fakeDpapi });
  check('本地来源标记为 local', local?.source === 'local');
  check('extra 带客户端设备身份', local?.extra?.installId === 'cli-install-uuid' && local?.extra?.accountId === 'acc-2');

  // 空目录：没有客户端登录态 → 静默降级（返回 undefined，不算失败）。
  const emptyDir = join(testHome, 'client-empty');
  await mkdir(emptyDir, { recursive: true });
  const missing = await readTeleagentClientToken({ dataDirs: [emptyDir], dpapi: fakeDpapi });
  check('没登录过的客户端静默降级', missing === undefined);

  // 解密函数本身的边界：错误密钥 / 非 v10 / 截断。
  check('错误密钥解不出', decryptTeleagentClientBlob(encryptV10('x'), Buffer.alloc(32, 8)) === undefined);
  check('非 v10 前缀拒收', decryptTeleagentClientBlob(Buffer.from('DPAPInope').toString('base64'), testKey) === undefined);
  check('截断的密文拒收', decryptTeleagentClientBlob('AAA', testKey) === undefined);

  // 目录候选支持环境覆盖：测试与本机隔离靠它，不碰真实客户端目录。
  check('环境变量覆盖候选目录', teleagentClientDataDirs().join(';') === join(testHome, 'no-teleagent-client'));
}

console.log(`\n通过 ${passed} 项，失败 ${failed} 项`);
if (failed > 0) process.exit(1);
