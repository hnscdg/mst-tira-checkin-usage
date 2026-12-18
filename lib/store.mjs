/**
 * 签到进度存储。
 *
 * **只存进度，不存凭据。** 文件内容永远是
 * `{ day, done, deviceBlocked, failures, retryAt, lastRound }`，
 * 不含 token、cookie、账号名或上游错误正文。原因有两条：
 *
 * 1. 这个文件会被频繁读写（每轮 tick 都可能写一次），是泄露面最大的地方；
 * 2. 进度是纯派生数据，损坏了最多重签一次，而凭据损坏是不可恢复的。
 *
 * 一个损坏的进度文件绝不能让插件启动失败：读不出来就当「今天还没跑」。
 */

import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';

/** 进度文件按「平台」分文件，互不影响。 */
export function progressPath(dshHome, platform) {
  const safe = String(platform).replace(/[^a-z0-9-]/gi, '-');
  return join(dshHome, `.mst-tira-checkin-${safe}.json`);
}

function isState(value) {
  return (
    value !== null &&
    typeof value === 'object' &&
    typeof value.day === 'string' &&
    Array.isArray(value.done) &&
    value.done.every((id) => typeof id === 'string') &&
    typeof value.deviceBlocked === 'boolean' &&
    typeof value.failures === 'number' &&
    Number.isFinite(value.failures) &&
    typeof value.retryAt === 'number' &&
    Number.isFinite(value.retryAt)
  );
}

/** 读进度；任何异常（不存在、损坏、权限）都降级为 undefined。 */
export async function readProgress(dshHome, platform) {
  try {
    const parsed = JSON.parse(await readFile(progressPath(dshHome, platform), 'utf8'));
    return isState(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

/** 写进度；失败只会让这次进度丢失，不影响本次签到结果。 */
export async function writeProgress(dshHome, platform, state) {
  const path = progressPath(dshHome, platform);
  try {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, JSON.stringify(state, null, 2), 'utf8');
  } catch {
    // 静默：进度写不进去最多重签一次，不值得打断用户。
  }
}
