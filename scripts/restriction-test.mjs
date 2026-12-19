/**
 * 上游风控冷却测试（小浣熊 429 / 200109）。全部离线：假 fetch + 临时 dshHome。
 *
 * 要盯住的三件事：
 * 1. 200109 必须被认成「账号级停用」，不能退化成可重试的普通失败
 * 2. 冷却一旦记下，签到和积分都**不再发请求**
 * 3. 冷却文件里不能出现任何凭据
 */

import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { buildRegistry } from '../lib/registry.mjs';
import { activeRestriction, clearRestriction, readRestrictions, restrictionPath, writeRestriction } from '../lib/restrictions.mjs';
import { isXhxRestricted, XHX_RESTRICTION_MS, xhxRequest } from '../lib/platforms/xiaohuanxiong.mjs';

let passed = 0;
let failed = 0;

function check(label, ok, detail) {
  if (ok) {
    passed += 1;
    console.log(`  PASS  ${label}${detail === undefined ? '' : ` — ${detail}`}`);
  } else {
    failed += 1;
    console.log(`  FAIL  ${label}${detail === undefined ? '' : ` — ${detail}`}`);
  }
}

function fakeResponse(status, body) {
  return {
    status,
    ok: status >= 200 && status < 300,
    async text() {
      return typeof body === 'string' ? body : JSON.stringify(body);
    },
  };
}

/** 只数小浣熊自己的请求：面板里其它平台也会打假 fetch，别混在一起。 */
function countXhx(urls) {
  return urls.filter((url) => String(url).includes('xiaohuanxiong.com')).length;
}

/** 只提供已授权 token 的凭据库：不碰本机磁盘上的真实登录态。 */
function fakeCredentials() {
  const records = new Map();
  records.set('mst-tira-checkin/xiaohuanxiong', { kind: 'grant', payload: { token: 'tok', via: 'authorize' } });
  return {
    records,
    service: {
      async readRecord(key) { return records.get(key); },
      async modifyRecord(key, mutate) {
        const next = await mutate(records.get(key));
        if (next !== undefined) records.set(key, next);
        return next;
      },
      async deleteRecord(key) { records.delete(key); },
    },
  };
}

const originalFetch = globalThis.fetch;
const dirs = [];

async function tempHome() {
  const dir = await mkdtemp(join(tmpdir(), 'mst-tirc-restriction-'));
  dirs.push(dir);
  return dir;
}

const RESTRICTED_BODY = {
  error: { code: 200109, message: '检测到异常调用或非官方客户端访问，账号已临时限制使用' },
};

try {
  console.log('[1] 冷却表');
  {
    const home = await tempHome();

    check('没有文件时读到空表', Object.keys(await readRestrictions(home)).length === 0);

    const until = Date.now() + 60_000;
    await writeRestriction(home, 'xiaohuanxiong', { until, message: '账号受限' });

    const table = await readRestrictions(home);
    check('写入后能读回', table.xiaohuanxiong?.until === until, JSON.stringify(table.xiaohuanxiong));
    check('冷却中的平台查得到', activeRestriction(table, 'xiaohuanxiong')?.until === until);
    check('过期的记录查不到', activeRestriction(table, 'xiaohuanxiong', until + 1) === undefined);

    const raw = await readFile(restrictionPath(home), 'utf8');
    check('文件里只有解禁时间和说明', JSON.stringify(JSON.parse(raw)) === JSON.stringify({ xiaohuanxiong: { until, message: '账号受限' } }), raw);
    check('文件里没有凭据', !/token|cookie|credential/i.test('' + raw + JSON.stringify(table)));

    await clearRestriction(home, 'xiaohuanxiong');
    check('清除后表为空', Object.keys(await readRestrictions(home)).length === 0);
  }

  console.log('[2] 200109 识别');
  {
    const calls = [];
    globalThis.fetch = async (url) => {
      calls.push(String(url));
      return fakeResponse(429, RESTRICTED_BODY);
    };

    let caught;
    try {
      await xhxRequest('https://xiaohuanxiong.com/api/probe', {}, '小浣熊', { credential: { token: 't' } });
    } catch (error) {
      caught = error;
    }

    check('发了且只发了一次请求', countXhx(calls) === 1, String(countXhx(calls)));
    check('200109 抛出错', caught !== undefined);
    check('带受限标记', isXhxRestricted(caught) === true);
    check('保留上游原文', String(caught?.message).includes('异常调用'), caught?.message);
    check('带解禁时间（约 6 小时后）', Math.abs((caught?.until ?? 0) - (Date.now() + XHX_RESTRICTION_MS)) < 5_000, String(caught?.until));
  }

  console.log('[3] 其它错误不被误判成受限');
  {
    globalThis.fetch = async () => fakeResponse(429, { message: 'too many requests' });
    let caught;
    try {
      await xhxRequest('https://xiaohuanxiong.com/api/probe', {}, '小浣熊', { credential: { token: 't' } });
    } catch (error) {
      caught = error;
    }
    check('普通 429 不算受限', isXhxRestricted(caught) === false);
    check('普通 429 仍然是可读的错误', String(caught?.message).includes('429'), caught?.message);
  }

  console.log('[4] 冷却期内不发请求');
  {
    const home = await tempHome();
    const until = Date.now() + 3_600_000;
    await writeRestriction(home, 'xiaohuanxiong', { until, message: '账号已临时限制使用' });

    const { service } = fakeCredentials();
    const registry = buildRegistry({ credentials: service, authorization: undefined, logger: { warn() {} }, dshHome: home });
    registry.setAuthMethods({ xiaohuanxiong: 'authorize' });

    const fetches = [];
    globalThis.fetch = async (url) => {
      fetches.push(String(url));
      return fakeResponse(200, {});
    };

    const summary = await registry.summary();
    const row = summary.platforms.find((item) => item.id === 'xiaohuanxiong');
    check('冷却中的平台仍出现在面板里', row !== undefined);
    check('面板拿到解禁时间', row?.restriction?.until === until, JSON.stringify(row?.restriction));
    check('面板拿到说明', typeof row?.restriction?.message === 'string' && row.restriction.message !== '');
    check('读面板期间零上游请求', countXhx(fetches) === 0, String(countXhx(fetches)));

    const one = await registry.checkin('xiaohuanxiong');
    check('签到时直接返回 restricted', one.status === 'restricted', one.status);
    check('返回里带解禁时间', one.restrictedUntil === until, String(one.restrictedUntil));
    check('签到时同样零请求', countXhx(fetches) === 0, String(countXhx(fetches)));

    // 冷却到期就恢复：模拟时间越过解禁点。
    const table = await readRestrictions(home);
    check('到期后不再算冷却', activeRestriction(table, 'xiaohuanxiong', until + 1) === undefined);
  }

  console.log('[5] 撞上 200109 会自己记冷却');
  {
    const home = await tempHome();
    const { service } = fakeCredentials();
    const registry = buildRegistry({ credentials: service, authorization: undefined, logger: { warn() {} }, dshHome: home });
    registry.setAuthMethods({ xiaohuanxiong: 'authorize' });

    const fetches = [];
    globalThis.fetch = async (url) => {
      fetches.push(String(url));
      return fakeResponse(429, RESTRICTED_BODY);
    };

    const first = await registry.summary();
    const firstRow = first.platforms.find((item) => item.id === 'xiaohuanxiong');
    check('第一次读面板就标出受限', firstRow?.restriction !== undefined, JSON.stringify(firstRow?.restriction));
    check('确实打过上游', countXhx(fetches) > 0, String(countXhx(fetches)));

    const persisted = await readRestrictions(home);
    check('冷却已落盘', (persisted.xiaohuanxiong?.until ?? 0) > Date.now(), JSON.stringify(persisted.xiaohuanxiong));

    const afterFirst = countXhx(fetches);
    const second = await registry.summary();
    const secondRow = second.platforms.find((item) => item.id === 'xiaohuanxiong');
    check('第二次读面板零请求', countXhx(fetches) === afterFirst, `${afterFirst} → ${countXhx(fetches)}`);
    check('第二次仍然显示受限', secondRow?.restriction !== undefined);
    check('受限时积分标记为暂不可用', secondRow?.usage?.unavailable === true, JSON.stringify(secondRow?.usage));

    const one = await registry.checkin('xiaohuanxiong');
    check('受限期间签到不再请求上游', countXhx(fetches) === afterFirst, `${afterFirst} → ${countXhx(fetches)}`);
    check('受限期间签到返回 restricted', one.status === 'restricted', one.status);
  }
} finally {
  globalThis.fetch = originalFetch;
  for (const dir of dirs) {
    try {
      await rm(dir, { recursive: true, force: true });
    } catch {
      // 清理失败不影响结论。
    }
  }
}

console.log(`\n通过 ${passed} 项，失败 ${failed} 项`);
if (failed > 0) process.exitCode = 1;
