/**
 * 模型可用性实测：用本机 WorkBuddy 登录态经本插件的 provider 真实跑一次，
 * 校验「能连上 + 有回复 + 工具调用能执行」。
 * 用法：node scripts/probe-model-live.mjs <modelId> [--with-tools]
 */
import { createWorkBuddyChatProvider } from '../lib/adapters/workbuddy-chat.mjs';
import { resolveWorkBuddyVaultCredential } from '../lib/platforms/workbuddy.mjs';

const modelId = process.argv[2];
if (!modelId) {
  console.log('用法: node scripts/probe-model-live.mjs <modelId> [--with-tools]');
  process.exit(2);
}
const withTools = process.argv.includes('--with-tools');

const provider = createWorkBuddyChatProvider({
  credentialOf: () => resolveWorkBuddyVaultCredential(),
});

const started = Date.now();
const chunks = [];
const tools = withTools
  ? [
      {
        name: 'get_weather',
        description: '查询指定城市的实时天气',
        parameters: {
          type: 'object',
          properties: { city: { type: 'string', description: '城市名' } },
          required: ['city'],
        },
      },
    ]
  : undefined;

let error;
try {
  const request = {
    model: modelId,
    messages: [
      { role: 'user', content: [{ type: 'text', text: '请用一句话回答：2+3 等于几？' }] },
    ],
    ...(tools ? { tools } : {}),
    signal: AbortSignal.timeout(90_000),
  };
  if (withTools) {
    request.messages = [{ role: 'user', content: [{ type: 'text', text: '用 get_weather 工具查询上海的天气。' }] }];
  }
  for await (const chunk of provider.stream(request)) chunks.push(chunk);
} catch (cause) {
  error = cause;
}

const elapsed = Date.now() - started;
const text = chunks.filter((c) => c.type === 'text-delta').map((c) => c.text).join('');
const reasoning = chunks.filter((c) => c.type === 'reasoning-delta').map((c) => c.text).join('');
const finish = chunks.at(-1);
const toolCalls = chunks.filter((c) => c.type === 'block-end' && c.block?.type === 'tool-call').map((c) => c.block);
const usage = chunks.find((c) => c.type === 'usage')?.usage;

console.log(`模型: ${modelId}`);
console.log(`耗时: ${elapsed} ms`);
console.log(`finish: ${JSON.stringify(finish?.reason ?? finish ?? null)}`);
console.log(`usage: ${JSON.stringify(usage ?? null)}`);
console.log(`推理段长度: ${reasoning.length}`);
console.log(`正文长度: ${text.length} | 内容: ${JSON.stringify(text.slice(0, 300))}`);
console.log(`工具调用数: ${toolCalls.length}`);
if (toolCalls.length > 0) {
  console.log(`工具调用样例: ${JSON.stringify(toolCalls.slice(0, 3).map((c) => ({ name: c.name, arguments: c.arguments.slice(0, 80) })))}`);
}
if (error) console.log(`异常: ${error?.stack ?? error}`);
const ok = finish?.type === 'finish' && finish.reason?.kind !== 'error' && finish.reason?.kind !== 'aborted';
if (!ok) process.exitCode = 1;
