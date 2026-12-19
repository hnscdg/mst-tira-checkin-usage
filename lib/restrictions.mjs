/**
 * 平台级「临时限制」冷却表。
 *
 * 上游偶尔会直接停用账号，而不是回一个「稍后重试」的错误。最典型的是商汤
 * 小浣熊：429 + `{error:{code:200109}}`，意思是「检测到异常调用或非官方客户端」，
 * 几小时后才自动解除。这种状态下**再发请求只会让判定更确定**，所以正确的做法
 * 不是重试、也不是伪装客户端，而是记住解禁时间、期间一个请求都不发。
 *
 * 文件只存 `{ <平台>: { until, message } }`，不含凭据，也不含账号名：
 * 和进度文件同样的理由 —— 它是纯派生数据，丢了最多多撞一次墙。
 */

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

const FILE = '.mst-tira-restrictions.json';

export function restrictionPath(dshHome) {
  return join(dshHome, FILE);
}

function isEntry(value) {
  return value !== null && typeof value === 'object' && typeof value.until === 'number' && Number.isFinite(value.until);
}

/** 读冷却表；任何异常（不存在、损坏、权限）都降级成空表。 */
export async function readRestrictions(dshHome) {
  let parsed;
  try {
    parsed = JSON.parse(await readFile(restrictionPath(dshHome), 'utf8'));
  } catch {
    return {};
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return {};

  const table = {};
  for (const [id, entry] of Object.entries(parsed)) {
    if (!isEntry(entry)) continue;
    table[id] = { until: entry.until, message: typeof entry.message === 'string' ? entry.message : undefined };
  }
  return table;
}

/** 还在冷却里的那条记录；过期的不算。 */
export function activeRestriction(table, platform, now = Date.now()) {
  const entry = table?.[platform];
  if (!isEntry(entry) || entry.until <= now) return undefined;
  return entry;
}

/** 记一条冷却。顺手清掉已过期的项，文件不会越积越多。 */
export async function writeRestriction(dshHome, platform, entry) {
  const table = await readRestrictions(dshHome);
  const now = Date.now();
  for (const [id, value] of Object.entries(table)) {
    if (value.until <= now) delete table[id];
  }
  table[platform] = {
    until: entry.until,
    message: typeof entry.message === 'string' ? entry.message : undefined,
  };
  await save(dshHome, table);
}

/** 解禁后（或用户重新登录成功）清掉记录，下一次请求就恢复正常。 */
export async function clearRestriction(dshHome, platform) {
  const table = await readRestrictions(dshHome);
  if (table[platform] === undefined) return;
  delete table[platform];
  await save(dshHome, table);
}

async function save(dshHome, table) {
  const path = restrictionPath(dshHome);
  try {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, JSON.stringify(table, null, 2), 'utf8');
  } catch {
    // 写不进去只是这次冷却丢了：下次请求若仍被限制，会再记一遍。
  }
}
