/**
 * 冒烟测试：只验证纯逻辑，不发任何网络请求。
 *
 * 签到引擎是「每天只跑一次」的东西，最容易出错的地方不是 HTTP，而是状态折叠：
 * 设备锁会不会误封整机、失败会不会无限重试、跨天会不会重复领取。这些都能在
 * 不发请求的前提下测干净。
 */

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  BASE_RETRY_STEP_MS,
  FIRST_ATTEMPT_SPREAD_MS,
  MAX_RETRY_STEP_MS,
  checkinDay,
  createAutoCheckin,
  foldCheckin,
  freshState,
  stageFirstAttempt,
} from '../lib/engine.mjs';
import { readProgress, writeProgress } from '../lib/store.mjs';
import { isRetryable, isSettled } from '../lib/adapters/_interface.mjs';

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

console.log('[1] 日期归属');
const day = checkinDay(Date.parse('2026-12-18T23:59:00+08:00'));
check('本地日期按本地时区取', day === '2026-12-18', day);
check('跨天切分正确', checkinDay(Date.parse('2026-12-19T00:01:00+08:00')) === '2026-12-19');

console.log('[2] 首发错开');
const opened = freshState(day);
const staged = stageFirstAttempt(opened, 1000, () => 1);
check('首发被延后', staged.retryAt === 1000 + FIRST_ATTEMPT_SPREAD_MS, String(staged.retryAt - 1000));
check('随机为 0 时立刻可跑', stageFirstAttempt(opened, 1000, () => 0) === opened);
check('随机源非法时不抛出', stageFirstAttempt(opened, 1000, () => Number.NaN) === opened);

console.log('[3] 结果折叠');
const base = freshState(day);

const afterClaim = foldCheckin(base, [
  { accountId: 'a', status: 'claimed' },
  { accountId: 'b', status: 'already' },
], 5000, { random: () => 0 });
check('成功与已领都进 done', afterClaim.done.length === 2, afterClaim.done.join(','));
check('领取成功不封设备（别的平台当天还得签）', afterClaim.deviceBlocked === false);
check('无失败时重置失败计数', afterClaim.failures === 0);
check('排了下一次重试', afterClaim.retryAt > 5000);
check('重试步长不超过上限', afterClaim.retryAt - 5000 <= MAX_RETRY_STEP_MS);

const perAccount = foldCheckin(base, [
  { accountId: 'a', status: 'device-already' },
], 5000, { perAccountDevice: true, random: () => 0 });
check('按账号派生设备号时不封整机', perAccount.deviceBlocked === false);
check('该账号仍被标记为今日结束', perAccount.done.includes('a'));

const shared = foldCheckin(base, [
  { accountId: 'a', status: 'device-already' },
], 5000, { random: () => 0 });
check('共用设备号时封整机', shared.deviceBlocked === true);

const backoff = [1, 2, 3].reduce(
  (state, index) => foldCheckin(state, [{ accountId: 'x', status: 'failed' }], 5000 + index, { random: () => 0 }),
  base,
);
check('连续失败累加计数', backoff.failures === 3, String(backoff.failures));
check('指数退避生效', backoff.retryAt - 5002 >= BASE_RETRY_STEP_MS * 2 ** 2, String(backoff.retryAt - 5002));

const disabled = foldCheckin(base, [{ accountId: 'a', status: 'disabled' }], 5000, { random: () => 0 });
check('活动未开启时排远期重试', disabled.retryAt - 5000 === MAX_RETRY_STEP_MS);
check('活动未开启不算失败', disabled.failures === 0);

const jittered = foldCheckin(base, [{ accountId: 'x', status: 'failed' }], 5000, { random: () => 1 });
check('抖动只加不减', jittered.retryAt >= 5000 + BASE_RETRY_STEP_MS);

console.log('[4] 行状态判定');
check('failed 可重试', isRetryable('failed') === true);
check('claimed 不必重试', isRetryable('claimed') === false && isSettled('claimed') === true);
check('already 不必重试', isSettled('already') === true);
check('device-already 不必重试', isSettled('device-already') === true);

console.log('[5] 循环行为');
{
  const writes = [];
  const runs = [];
  let enabled = true;
  let clock = 10_000;
  const engine = createAutoCheckin({
    enabled: () => enabled,
    now: () => clock,
    random: () => 0,
    read: async () => undefined,
    write: async (state) => writes.push(state),
    run: async (done, failures) => {
      runs.push({ done, failures });
      return [{ accountId: 'a', status: 'claimed' }];
    },
  });

  // 随机为 0 时不需要错开，第一次 tick 就应该真正跑起来。
  await engine.tick();
  check('首次 tick 会真正执行', runs.length === 1);
  check('执行后写入进度', writes.length === 1);
  // 领取成功不封设备：多平台时，别的平台当天还得签到。
  check('领取成功不封设备', writes[0].deviceBlocked === false);
  check('领到的平台记进 done', writes[0].done.includes('a'));

  // 到了重试时间会再跑一轮：done 交给调用方去跳过已完成的平台。
  clock += 60_000;
  await engine.tick();
  check('下一轮仍会再跑', runs.length === 2);
  check('done 传给执行方', runs[1].done.includes('a'));

  enabled = false;
  await engine.tick();
  check('关闭后不再跑', runs.length === 2);

  engine.stop();
  enabled = true;
  await engine.tick();
  check('stop 之后不再跑', runs.length === 2);

  // 设备名额用完才是真的当天停手。
  const blockedWrites = [];
  const blockedRuns = [];
  const blocked = createAutoCheckin({
    enabled: () => true,
    now: () => 10_000,
    random: () => 0,
    read: async () => undefined,
    write: async (state) => blockedWrites.push(state),
    run: async () => {
      blockedRuns.push(1);
      return [{ accountId: 'a', status: 'device-already' }];
    },
  });
  await blocked.tick();
  check('设备名额用完会封整机', blockedWrites[0]?.deviceBlocked === true);
  await blocked.tick();
  check('设备封了当天不再跑', blockedRuns.length === 1);
}

console.log('[6] 进度存储');
{
  const home = await mkdtemp(join(tmpdir(), 'mst-tira-'));
  try {
    await writeProgress(home, 'trae', { ...freshState(day), done: ['a'] });
    const read = await readProgress(home, 'trae');
    check('写入后可读回', read?.day === day && read.done[0] === 'a');
    check('不含凭据字段', !('token' in (read ?? {})) && !('credential' in (read ?? {})));
    check('缺失文件降级为 undefined', (await readProgress(home, 'nope')) === undefined);

    await writeProgress(home, 'broken', { day: 'x' });
    check('损坏内容降级为 undefined', (await readProgress(home, 'broken')) === undefined);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}

console.log('');
if (failed === 0) {
  console.log(`ALL CHECKS PASSED (${passed})`);
} else {
  console.log(`FAILED: ${failed} of ${passed + failed}`);
  process.exitCode = 1;
}
