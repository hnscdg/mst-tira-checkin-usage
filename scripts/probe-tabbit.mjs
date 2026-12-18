/**
 * Tabbit 连通性自检。
 *
 * 逐条验证插件依赖的上游能力，并把结果打出来：
 *   登录态（官方 CLI 从本机浏览器取）→ 签到状态 → 剩余额度 → 模型目录 → 对话
 *
 * 用法：`node scripts/probe-tabbit.mjs`
 */

import { resolveTabbitLocal } from '../lib/platforms/tabbit-local.mjs';
import {
  TABBIT_CN_BASE,
  TABBIT_MODELS_PATH,
  parseTabbitModels,
  resolveTabbitCheckinStatus,
  resolveTabbitUsage,
  tabbitHeaders,
  tabbitRequest,
} from '../lib/platforms/tabbit.mjs';
import { createTabbitChatProvider } from '../lib/adapters/tabbit-chat.mjs';

const out = {};
try {
  const credential = await resolveTabbitLocal();
  out.credential = credential === undefined ? '未取到' : {
    source: credential.source,
    via: credential.extra?.via,
    userId: credential.extra?.userId,
    version: credential.extra?.clientVersion,
    tokenLength: credential.token?.length,
    isDefaultBrowser: credential.extra?.isDefaultBrowser === true,
  };
  if (credential === undefined) {
    out.error = '没拿到登录态：请确认 Tabbit 已安装、已登录 web.tabbit.com，且 Tabbit 浏览器正在运行';
  } else {
    out.checkin = await resolveTabbitCheckinStatus(credential);
    out.usage = await resolveTabbitUsage(credential);
    const payload = await tabbitRequest(
      `${TABBIT_CN_BASE}${TABBIT_MODELS_PATH}`,
      { method: 'GET', headers: tabbitHeaders(credential) },
      'Tabbit 模型目录',
      { credential },
    );
    const models = parseTabbitModels(payload);
    out.models = { count: models.length, sample: models.slice(0, 4) };

    const provider = createTabbitChatProvider({ credentialOf: async () => credential });
    const list = await provider.listModels();
    const target = list.find((model) => model.id === 'default') ?? list[0];
    out.pickedModel = target;
    const chunks = [];
    for await (const chunk of provider.stream({
      messages: [{ role: 'user', content: [{ type: 'text', text: '用一句话介绍你自己' }] }],
      model: target.id,
    })) {
      chunks.push(chunk);
    }
    out.chunkTypes = chunks.map((chunk) => chunk.type);
    out.text = chunks.filter((chunk) => chunk.type === 'text-delta').map((chunk) => chunk.text).join('');
    out.reasoning = chunks.filter((chunk) => chunk.type === 'reasoning-delta').map((chunk) => chunk.text).join('').slice(0, 160);
  }
} catch (error) {
  out.error = String(error?.stack ?? error);
}

console.log(JSON.stringify(out, null, 2));
