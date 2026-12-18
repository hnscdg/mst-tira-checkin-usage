/**
 * 凭据记录的读写。
 *
 * 只使用 DSH 的 `{ kind: 'grant', payload }` 记录：凭据来自浏览器授权流程，
 * 不自行定义格式，也不写入插件自己的文件。
 */

/**
 * 每个平台一个 CredentialKey，命名空间带插件前缀避免和别的插件抢。
 *
 * 格式必须是 `<scope>/<id>`：DSH 的凭据库在启动时按这个语法解析每一条记录，
 * 解析不了就**整份凭据库拒绝加载**，连带 DSH 桌面端起不来（welcome 阶段读凭据失败）。
 * scope 与 id 各自都要匹配 `^[a-z][a-z0-9-]*$`。
 * 见 `migrateLegacyCredentialKeys`：早先用 `:` 分隔写下的记录由它原地改名修复。
 */
export function credentialKeyOf(platform) {
  return `mst-tira-checkin/${platform}`;
}

/**
 * 旧版本用 `:` 分隔写的 key。只有迁移时才会用到。
 *
 * 留着它是为了能认出并改名自己写坏的那条记录，而不是为了继续写它。
 */
export function legacyCredentialKeyOf(platform) {
  return `mst-tira-checkin:${platform}`;
}

/** 读出浏览器授权得到的凭据。 */
export async function readCredential(credentials, platform) {
  if (credentials === undefined) return undefined;
  const key = credentialKeyOf(platform);

  let record;
  try {
    record = await credentials.readRecord(key);
  } catch {
    return undefined;
  }
  if (record === undefined || record === null) return undefined;

  if (record.kind === 'grant') {
    const payload = record.payload;
    const token = extractToken(payload);
    if (token === undefined) return undefined;
    // 授权流程可能一次提交多个值（清言的 refresh_token / device_id）。
    // 它们放在 extra 里，和本地客户端凭据的约定一致。
    const extra = payload !== null && typeof payload === 'object' ? { ...payload } : {};
    delete extra.token;
    return { token, source: 'authorization', payload, extra };
  }

  return undefined;
}

/** grant 的 payload 由我们的授权流程写入，格式如下。 */
export function grantPayload(token, extra = {}) {
  return { token, ...extra };
}

function extractToken(payload) {
  if (typeof payload === 'string' && payload !== '') return payload;
  if (payload !== null && typeof payload === 'object') {
    for (const field of ['token', 'accessToken', 'access_token', 'key', 'apiKey']) {
      const value = payload[field];
      if (typeof value === 'string' && value !== '') return value;
    }
  }
  return undefined;
}

/**
 * 串行读改写一条记录。
 *
 * 授权流程走这一个写入路径，因为「刷新 token」本质是
 * 读-判断-替换，两个进程同时改会丢掉后写的那次。
 */
export async function writeCredential(credentials, platform, mutate) {
  if (credentials === undefined) throw new Error('凭据服务不可用');
  return credentials.modifyRecord(credentialKeyOf(platform), async (current) => mutate(current ?? undefined));
}

/** 保存授权流程拿到的 token。 */
export async function writeGrantToken(credentials, platform, token, extra = {}) {
  return writeCredential(credentials, platform, async () => ({ kind: 'grant', payload: grantPayload(token, extra) }));
}

/** 清除某平台的凭据（回到未配置）。 */
export async function clearCredential(credentials, platform) {
  if (credentials === undefined) return;
  try {
    await credentials.deleteRecord(credentialKeyOf(platform));
  } catch {
    // 删除不存在的一条本来就是 no-op，这里连错误也不关心。
  }
}
