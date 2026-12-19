/**
 * 平台级「临时限制」冷却表测试。全部离线：临时 dshHome，不碰本机磁盘。
 *
 * 冷却表机制本身与具体平台无关（任何平台返回 restricted 错误都会写入），
 * 这里只测表的行为：
 * 1. 写入后能读回，且只有解禁时间与说明
 * 2. 冷却中的平台查得到，过期的记录查不到
 * 3. 文件里不能出现任何凭据
 * 4. 清除后表为空
 */

import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { activeRestriction, clearRestriction, readRestrictions, restrictionPath, writeRestriction } from '../lib/restrictions.mjs';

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

const dirs = [];

async function tempHome() {
  const dir = await mkdtemp(join(tmpdir(), 'mst-tira-restriction-'));
  dirs.push(dir);
  return dir;
}

try {
  console.log('[1] 冷却表');
  {
    const home = await tempHome();

    check('没有文件时读到空表', Object.keys(await readRestrictions(home)).length === 0);

    const until = Date.now() + 60_000;
    await writeRestriction(home, 'demo-platform', { until, message: '账号受限' });

    const table = await readRestrictions(home);
    check('写入后能读回', table['demo-platform']?.until === until, JSON.stringify(table['demo-platform']));
    check('冷却中的平台查得到', activeRestriction(table, 'demo-platform')?.until === until);
    check('过期的记录查不到', activeRestriction(table, 'demo-platform', until + 1) === undefined);
    check('别的平台不受影响', activeRestriction(table, 'other') === undefined);

    const raw = await readFile(restrictionPath(home), 'utf8');
    check('文件里只有解禁时间和说明', JSON.stringify(JSON.parse(raw)) === JSON.stringify({ 'demo-platform': { until, message: '账号受限' } }), raw);
    check('文件里没有凭据', !/token|cookie|credential/i.test('' + raw + JSON.stringify(table)));

    await clearRestriction(home, 'demo-platform');
    check('清除后表为空', Object.keys(await readRestrictions(home)).length === 0);

    // 写新记录时顺手清掉过期项，文件不会越积越多。
    const stale = Date.now() - 60_000;
    await writeRestriction(home, 'stale-platform', { until: stale, message: '已过期' });
    await writeRestriction(home, 'fresh-platform', { until: Date.now() + 60_000, message: '新限制' });
    const after = await readRestrictions(home);
    check('写新记录时清掉过期项', after['stale-platform'] === undefined && after['fresh-platform'] !== undefined);
  }
} finally {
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
