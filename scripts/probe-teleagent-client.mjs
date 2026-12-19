/**
 * 星辰桌面客户端登录态探针（真实环境、只读）。
 *
 * 解 `%USERPROFILE%/.local/share/TeleAgent` 里客户端落盘的登录态
 * （token.json 是 Chromium v10 密文，密钥在 Local State 由 DPAPI 保护），
 * 然后用解出的凭据各发一次**只读**业务请求（用户中心、每日任务面板），
 * 验证「本地客户端」这条路真的能走通。不领取任何东西。
 *
 * 用法：node scripts/probe-teleagent-client.mjs
 */

process.env.DSH_HOME = process.env.DSH_HOME ?? `${process.env.HOME ?? process.env.USERPROFILE}/.dsh`;

const {
  readTeleagentClientToken,
  resolveTeleagentLocal,
  teleagentGet,
  parseTeleagentCredits,
  resolveTeleagentCheckinStatus,
  TELEAGENT_USER_CENTER_PATH,
  TELEAGENT_DAY_TASK_PATH,
} = await import('../lib/platforms/teleagent.mjs');

function mask(value) {
  const text = String(value ?? '');
  return text.length <= 12 ? '«空»' : `${text.slice(0, 8)}…(len ${text.length})`;
}

const state = await readTeleagentClientToken();
if (state === undefined) {
  console.log('客户端登录态读不到（没装 / 没登录 / 解密失败）');
  process.exit(1);
}
console.log('[client] ownerDir      =', state.ownerDir);
console.log('[client] installId     =', state.installId || '(空，将用插件身份)');
console.log('[client] deviceId      =', state.deviceId || '(空，将用插件身份)');
console.log('[client] accountId     =', state.accountId || '(空)');
console.log('[client] nickname      =', state.nickname || '(空)');
console.log('[client] token         =', mask(state.token));

const credential = await resolveTeleagentLocal();
console.log('[resolve] source       =', credential?.source);
console.log('[resolve] extra keys   =', Object.keys(credential?.extra ?? {}).join(','));

const balance = await teleagentGet(TELEAGENT_USER_CENTER_PATH, { credential, label: '用户中心' });
console.log('[userCenter] code      =', balance?.code);
console.log('[userCenter] 积分      =', parseTeleagentCredits(balance)?.total);

const status = await resolveTeleagentCheckinStatus(credential);
console.log('[dayTask] status       =', JSON.stringify(status));
