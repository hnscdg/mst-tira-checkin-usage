/**
 * 手工修复凭据库里的旧格式记录。
 *
 * 早先版本把凭据写成 `mst-tira-checkin:qingyan`，DSH 的凭据库只认 `<scope>/<id>`，
 * 读到不认识的 key 会整份文件拒绝加载 —— 凭据服务起不来，DSH 桌面端每次启动都崩。
 *
 * 插件启动时会自动修一次；这里提供手工入口（例如桌面端已经起不来时）。
 *
 * 用法：node scripts/repair-credentials.mjs [DSH_HOME]
 */

import { homedir } from 'node:os';
import { join } from 'node:path';

import { migrateLegacyCredentialKeys } from '../lib/credentials/migrate.mjs';

const dshHome = process.argv[2] ?? process.env.DSH_HOME ?? join(homedir(), '.dsh');
const result = await migrateLegacyCredentialKeys(dshHome);
if (result.migrated === true) {
  console.log(`已修复 ${result.keys.length} 条旧格式凭据记录：${result.keys.join('、')}`);
  console.log('请重启一次 DSH（本次启动的凭据服务已经失败，重启后才会正常）。');
} else {
  console.log(`没有需要修复的记录（${result.reason}）。`);
}
