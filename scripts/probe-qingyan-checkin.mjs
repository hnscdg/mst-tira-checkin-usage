/**
 * 清言每日登录积分的真实验证脚本。
 *
 * 用途：单独验证「签到」这条链路到底通不通
 * （只读状态判定 → 幂等领取 → 积分余额对比），不依赖 DSH 宿主，
 * 也不打印任何令牌明文。
 *
 * 用法：node scripts/probe-qingyan-checkin.mjs
 */

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { homedir } from 'node:os';

import {
  QINGYAN_BASE,
  QINGYAN_PATHS,
  extractQingyanLocalCredential,
  parseQingyanBalance,
  parseQingyanClaim,
  qingyanRequest,
  resolveQingyanCheckinStatus,
} from '../lib/platforms/qingyan.mjs';

const cookiePath = join(process.env.APPDATA ?? join(homedir(), 'AppData', 'Roaming'), 'chatglm', 'Network', 'Cookies');

async function main() {
  let credential;
  try {
    const raw = await readFile(cookiePath);
    credential = extractQingyanLocalCredential(raw.toString('latin1'));
  } catch (error) {
    console.log('读取本机清言登录态失败：', error.message);
    console.log('路径：', cookiePath);
    process.exit(1);
  }
  if (credential === undefined) {
    console.log('本机 cookie 库里没有清言登录态（客户端可能正在运行并独占文件）。');
    process.exit(1);
  }
  console.log('登录态：来自本机客户端（令牌不打印）');

  const balance = async () => {
    const payload = await qingyanRequest(
      `${QINGYAN_BASE}${QINGYAN_PATHS.userInfo}`,
      { method: 'GET' },
      '积分余额',
      { credential },
    );
    return parseQingyanBalance(payload).total;
  };

  const before = await balance();
  console.log('领取前积分：', before);

  // 与插件面板同一条路径：读积分流水判断今天到账没有（只读）。
  const status = await resolveQingyanCheckinStatus(credential, undefined, {
    statusUrl: `${QINGYAN_BASE}${QINGYAN_PATHS.scoreRecord}`,
    request: (url, init, label, ctx) => qingyanRequest(url, init, label, ctx),
  });
  console.log('今日状态（只读判定）：', JSON.stringify(status));

  // 领取是幂等的：领过了会回 10001，不会重复发。
  const claimPayload = await qingyanRequest(
    `${QINGYAN_BASE}${QINGYAN_PATHS.dailyLogin}`,
    { method: 'POST', body: '{}' },
    '每日登录积分',
    { credential },
  );
  console.log('领取结果：', JSON.stringify(parseQingyanClaim(claimPayload)));

  const after = await balance();
  console.log('领取后积分：', after);
  console.log('差额：', typeof before === 'number' && typeof after === 'number' ? after - before : '未知');
}

main().catch((error) => {
  console.log('失败：', error?.message ?? error);
  process.exit(1);
});
