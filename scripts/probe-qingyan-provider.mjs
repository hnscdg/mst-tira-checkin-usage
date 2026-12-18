/** 临时：用真实清言跑一遍 provider，验证 body / SSE 翻译 / 收尾。 */
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createQingyanChatProvider } from '../lib/adapters/qingyan-chat.mjs';
import { extractQingyanLocalCredential } from '../lib/platforms/qingyan.mjs';

const cookiePath = join(process.env.APPDATA ?? join(homedir(), 'AppData', 'Roaming'), 'chatglm', 'Network', 'Cookies');
const raw = await readFile(cookiePath).catch(() => undefined);
const credential = extractQingyanLocalCredential(raw.toString('latin1'));
if (credential === undefined) { console.log('no cred'); process.exit(2); }

const provider = createQingyanChatProvider({ credentialOf: async () => credential });
console.log('目录:', JSON.stringify(await provider.listModels('mst-qingyan')));

for (const model of ['glm47', 'moe_54', 'all-tools-glms-glms-v2']) {
  const chunks = [];
  for await (const chunk of provider.stream({
    model,
    messages: [{ role: 'user', content: [{ type: 'text', text: '用一句话介绍你自己' }] }],
    system: '你是测试助手，回答要简短。',
  })) {
    chunks.push(chunk);
  }
  const text = chunks.filter((c) => c.type === 'text-delta').map((c) => c.text).join('');
  const reasoning = chunks.filter((c) => c.type === 'reasoning-delta').map((c) => c.text).join('');
  const finish = chunks.find((c) => c.type === 'finish');
  console.log(`[${model}] 文本=${JSON.stringify(text)}`);
  console.log(`[${model}] 推理长度=${reasoning.length} finish=${JSON.stringify(finish)}`);
}

// 多轮
const chunks = [];
for await (const chunk of provider.stream({
  model: 'glm47',
  messages: [
    { role: 'user', content: [{ type: 'text', text: '我叫小明，请记住我的名字。' }] },
    { role: 'assistant', content: [{ type: 'text', text: '好的，我记住了，你叫小明。' }] },
    { role: 'user', content: [{ type: 'text', text: '我叫什么名字？' }] },
  ],
})) chunks.push(chunk);
console.log('[多轮] 文本=' + JSON.stringify(chunks.filter((c) => c.type === 'text-delta').map((c) => c.text).join('')));

// 工具调用
const toolChunks = [];
for await (const chunk of provider.stream({
  model: 'glm47',
  messages: [{ role: 'user', content: [{ type: 'text', text: '请查询北京今天的天气' }] }],
  tools: [{ type: 'function', function: { name: 'get_weather', description: '查询某个城市的天气', parameters: { type: 'object', properties: { location: { type: 'string' } }, required: ['location'] } } }],
})) toolChunks.push(chunk);
console.log('[工具] ' + JSON.stringify(toolChunks.filter((c) => c.type === 'tool-call-delta' || c.type === 'text-delta' || c.type === 'finish')));
