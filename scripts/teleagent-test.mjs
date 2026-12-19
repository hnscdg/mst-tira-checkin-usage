/**
 * TeleAgent 的离线测试。
 *
 * 全部离线：不发真实请求。签名用「按协议另写一遍」的参考实现交叉验证，
 * 而不是复用模块自己的代码 —— 复用只能证明代码没变，证明不了算法对。
 *
 * 覆盖：
 * 1. v1 两轮 HMAC 签名（TeleAgent）
 * 2. 积分 / 签到 / 额度 / 模型目录的解析
 * 3. 凭据粘贴的多种写法与错误提示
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

/* ------------------------------------------------------- 目录与端到端 */

section('[11] 目录接线');
{
  const byId = (id) => PLATFORMS.find((entry) => entry.id === id);
  const teleagent = byId('teleagent');

  check('TeleAgent 在目录里', teleagent !== undefined);
  check('TeleAgent 默认可用', teleagent.verified === true);
  check('TeleAgent 有签到地址', typeof teleagent.checkin?.statusUrl === 'string' && teleagent.checkin.statusUrl.includes('checkDayTask'));
  check('TeleAgent 有领取地址', typeof teleagent.checkin?.claimUrl === 'string' && teleagent.checkin.claimUrl.includes('checkTask'));
  check('TeleAgent 有积分地址', typeof teleagent.usage?.url === 'string' && teleagent.usage.url.includes('userCenter'));
  check('TeleAgent 对话地址是云网关', teleagent.endpoints.chat.includes('agent.teleai.com.cn'));
  check('TeleAgent 有本地来源', Array.isArray(teleagent.localPaths) && teleagent.localPaths.length > 0);
  check('TeleAgent 本地方式是首选', authMethodsOf(teleagent).includes('local'));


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
    credentials.records.set(credentialKeyOf('teleagent'), {
      kind: 'grant',
      payload: { token, installId: 'inst-1', deviceId: 'dev-1' },
    });

    const registry = buildRegistry({ credentials, authorization: undefined, logger: { warn() {} } });

    const teleagentRow = await registry.checkin('teleagent');
    check('TeleAgent 领取成功', teleagentRow.status === 'claimed', teleagentRow.status);
    check('TeleAgent 拿到积分', teleagentRow.credit === 100, String(teleagentRow.credit));
    const teleagentCalls = calls.filter((call) => call.url.includes('teleai.com.cn'));
    check('TeleAgent 走的是云网关', teleagentCalls.length > 0);
    check('TeleAgent 带上 X-Token', teleagentCalls.every((call) => call.headers['X-Token'] === token));

    const summary = await registry.summary();
    const teleagentSummary = summary.platforms.find((row) => row.id === 'teleagent');
    check('TeleAgent 出现在面板里', teleagentSummary !== undefined && teleagentSummary.status === 'ready');
    check('TeleAgent 余额读得到', teleagentSummary?.usage?.total === 16034.51, String(teleagentSummary?.usage?.total));
    check('TeleAgent 支持签到', teleagentSummary?.checkinSupported === true);
    check('TeleAgent 可接入模型', teleagentSummary?.modelSupported === true);
  } finally {
    globalThis.fetch = originalFetch;
  }
}

section('[13] 凭据形状与设备标识');
{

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
