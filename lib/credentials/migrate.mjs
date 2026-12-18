/**
 * 修复历史上写坏的凭据记录。
 *
 * 早先版本把凭据写成 `mst-tira-checkin:qingyan`（冒号分隔）。DSH 的凭据库只认
 * `<scope>/<id>` 这种两段格式，读到不认识的 key 会**整份文件拒绝加载**：
 * 凭据服务起不来，桌面端在 welcome 阶段读凭据失败 —— 表现是 DSH 每次启动都崩。
 *
 * 这里只把 key 那一行的冒号换成斜杠，记录内容原样保留：凭据不丢，
 * 修完下一次启动就正常（当次启动已经救不回来了，因为服务先失败）。
 *
 * 这不是"插件往宿主的文件里塞东西"：改的是插件**自己**早先写坏的那一条记录，
 * 而且只在还认得出旧格式时才动手。
 */

import { readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

/** 旧 key 所在的那一行：`  mst-tira-checkin:qingyan:` */
const LEGACY_KEY_LINE = /^(\s*)mst-tira-checkin:([a-z][a-z0-9-]*):(\s*)$/;

/**
 * 把文本里的旧 key 改成新格式。
 *
 * 只碰 key 所在的行；子节点（kind / payload…）原样留着。
 *
 * @param {string} text 凭据文件原文
 * @returns {{text: string, changed: boolean, keys: string[]}} 改写后的文本与改写清单
 */
export function migrateCredentialKeyText(text) {
  const keys = [];
  const lines = text.split('\n').map((line) => {
    const match = LEGACY_KEY_LINE.exec(line);
    if (match === null) return line;
    keys.push(`mst-tira-checkin/${match[2]}`);
    return `${match[1]}mst-tira-checkin/${match[2]}:${match[3]}`;
  });
  return { text: lines.join('\n'), changed: keys.length > 0, keys };
}

/**
 * 就地把凭据文件里的旧 key 改掉。
 *
 * 原子替换：先写临时文件再改名，中途断电也不会留下半份文件。
 *
 * @param {string} dshHome DSH_HOME 目录
 * @returns {Promise<{migrated: boolean, keys?: string[], reason?: string}>}
 */
export async function migrateLegacyCredentialKeys(dshHome) {
  const file = join(dshHome, '.credentials.yaml');
  let raw;
  try {
    raw = await readFile(file, 'utf8');
  } catch {
    return { migrated: false, reason: 'no-file' };
  }

  const result = migrateCredentialKeyText(raw);
  if (!result.changed) return { migrated: false, reason: 'clean' };

  const temp = `${file}.mst-tira-checkin.tmp`;
  await writeFile(temp, result.text, 'utf8');
  await rename(temp, file);
  return { migrated: true, keys: result.keys };
}
