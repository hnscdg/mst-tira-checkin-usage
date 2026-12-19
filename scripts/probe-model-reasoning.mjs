import { createWorkBuddyChatProvider } from '../lib/adapters/workbuddy-chat.mjs';
import { resolveWorkBuddyVaultCredential } from '../lib/platforms/workbuddy.mjs';

const provider = createWorkBuddyChatProvider({
  credentialOf: () => resolveWorkBuddyVaultCredential(),
});

for (const prompt of ['用一句话解释什么是 HTTP 426 状态码。', '比较 2 的 10 次方和 3 的 6 次方哪个大，说明理由。']) {
  const started = Date.now();
  const chunks = [];
  for await (const chunk of provider.stream({
    model: 'deepseek-v4.1-flash',
    messages: [{ role: 'user', content: [{ type: 'text', text: prompt }] }],
    reasoning: 'high',
    signal: AbortSignal.timeout(90_000),
  })) {
    chunks.push(chunk);
  }
  const text = chunks.filter((c) => c.type === 'text-delta').map((c) => c.text).join('');
  const reasoning = chunks.filter((c) => c.type === 'reasoning-delta').map((c) => c.text).join('');
  const finish = chunks.at(-1);
  const usage = chunks.find((c) => c.type === 'usage')?.usage;
  console.log(`\n问: ${prompt}`);
  console.log(`耗时 ${Date.now() - started}ms | finish ${JSON.stringify(finish?.reason)} | usage ${JSON.stringify(usage)}`);
  console.log(`推理段 ${reasoning.length} 字: ${JSON.stringify(reasoning.slice(0, 120))}`);
  console.log(`正文 ${text.length} 字: ${JSON.stringify(text.slice(0, 200))}`);
}
