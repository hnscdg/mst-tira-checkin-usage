/**
 * 目录自检：用真实凭据拉一次模型目录，逐条走 DSH 的校验规则。
 *
 * DSH 的 `llm` 服务会拒绝任何 name 为空、id 重复、contextWindow 非正整数的行，
 * 一条坏行就让整个 provider 报 "adapter returned invalid or duplicate model metadata"。
 * 这个脚本把同样四条规则提前跑一遍，出问题直接指出是哪一行。
 *
 * 用法：node scripts/probe-models.mjs [trae|workbuddy]
 */

import { createTraeChatProvider, resolveTraeLocal } from '../lib/adapters/trae-chat.mjs';

const which = process.argv[2] ?? 'trae';

async function traeProvider() {
  const cred = await resolveTraeLocal();
  if (cred === undefined) throw new Error('本机没有 Trae 登录态');
  return createTraeChatProvider({ credentialOf: async () => cred });
}

const provider = which === 'trae' ? await traeProvider() : undefined;
if (provider === undefined) {
  console.log(`未知平台：${which}（只支持 trae）`);
  process.exit(1);
}

const list = await provider.listModels(`mst-${which}`);
const seen = new Set();
let problems = 0;

for (const info of list) {
  const issues = [];
  if (typeof info.id !== 'string' || info.id.length === 0) issues.push('id 为空');
  if (typeof info.name !== 'string' || info.name.length === 0) issues.push('name 为空');
  if (seen.has(info.id)) issues.push('id 重复');
  seen.add(info.id);

  try {
    const resolved = await provider.resolveModel(`mst-${which}`, info.id);
    const ctx = resolved.context?.contextWindow;
    if (!Number.isInteger(ctx) || ctx <= 0) issues.push(`contextWindow=${JSON.stringify(ctx)}`);
    const max = resolved.defaultMaxTokens;
    if (max !== undefined && (!Number.isSafeInteger(max) || max <= 0)) issues.push(`defaultMaxTokens=${JSON.stringify(max)}`);
  } catch (error) {
    issues.push(`resolveModel 抛错：${error?.message ?? error}`);
  }

  if (issues.length > 0) {
    problems += 1;
    console.log('FAIL', info.id, '|', issues.join('；'));
  }
}

console.log(`模型 ${list.length} 条，问题 ${problems} 条`);
process.exit(problems === 0 ? 0 : 1);
