/**
 * 流式链路测试：SSE 解码 → 分块翻译 → 适配器输出。
 *
 * 全部离线：最后一个用例用一个假的 `fetch` 喂入真实的 SSE 字节流，
 * 断言最终交给 DSH 的 `StreamChunk` 序列。这样不需要任何平台凭据
 * 就能证明「模型调用」这条链路是通的。
 */

import { BaseChatAdapter, toOpenAiMessages } from '../lib/adapters/base-chat.mjs';
import { createStreamState, finishChunks, translateChunk } from '../lib/chat-stream.mjs';
import { decodeSse } from '../lib/sse.mjs';

let passed = 0;
let failed = 0;

function check(name, condition, detail) {
  if (condition) {
    passed += 1;
    console.log(`  PASS  ${name}${detail ? ` — ${detail}` : ''}`);
  } else {
    failed += 1;
    console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

function bytesOf(text, cuts = []) {
  const encoder = new TextEncoder();
  const encoded = encoder.encode(text);
  const parts = [];
  let start = 0;
  for (const cut of cuts) {
    parts.push(encoded.slice(start, cut));
    start = cut;
  }
  parts.push(encoded.slice(start));
  return parts;
}

async function collectSse(parts) {
  const events = [];
  for await (const event of decodeSse(partsOf(parts))) events.push(event);
  return events;
}

async function* partsOf(parts) {
  for (const part of parts) yield part;
}

console.log('[1] SSE 解码');
{
  const simple = await collectSse(bytesOf('data: {"a":1}\n\ndata: [DONE]\n\n'));
  check('基本事件', simple.length === 2 && simple[0].data === '{"a":1}', JSON.stringify(simple[0]));
  check('[DONE] 标记为结束', simple[1].done === true);

  const crlf = await collectSse(bytesOf('data: {"a":2}\r\n\r\n'));
  check('CRLF 分隔符', crlf.length === 1 && crlf[0].data === '{"a":2}');

  const split = await collectSse(bytesOf('data: {"hello":"world"}\n\ndata: [DONE]\n\n', [10, 20]));
  check('事件被任意切断仍能还原', split[0]?.data === '{"hello":"world"}', split[0]?.data);

  const multi = await collectSse(bytesOf('event: delta\ndata: line1\ndata: line2\n\n'));
  check('多行 data 合并', multi[0].data === 'line1\nline2' && multi[0].event === 'delta');

  const comment = await collectSse(bytesOf(': heartbeat\n\ndata: x\n\n'));
  check('注释行跳过', comment.length === 1 && comment[0].data === 'x');

  const unterminated = await collectSse(bytesOf('data: {"tail":1}'));
  check('末事件没有空行也能交出', unterminated[0]?.data === '{"tail":1}');
}

console.log('[2] 分块翻译');
{
  const state = createStreamState();
  const out = [];
  out.push(...translateChunk({ choices: [{ delta: { content: '你' } }] }, state));
  out.push(...translateChunk({ choices: [{ delta: { content: '好' } }] }, state));
  check('首个文本增量带 block-start', out[0].type === 'block-start' && out[0].blockType === 'text');
  check('后续不再重复 block-start', out.filter((c) => c.type === 'block-start').length === 1);
  check('文本增量内容正确', out.filter((c) => c.type === 'text-delta').map((c) => c.text).join('') === '你好');

  const reasoningState = createStreamState();
  const reasoning = translateChunk({ choices: [{ delta: { reasoning_content: '思考中' } }] }, reasoningState);
  check('推理块独立索引', reasoning[0].index !== 0 && reasoning[0].blockType === 'reasoning');

  const toolState = createStreamState();
  const tool = [];

  const toolDelta = (call) => ({ choices: [{ delta: { tool_calls: [call] } }] });
  const callOpen = { index: 0, id: 'call_1', function: { name: 'read_file', arguments: '{"pa' } };
  const callArgs = { index: 0, function: { arguments: 'th":"a.txt"}' } };

  tool.push(...translateChunk(toolDelta(callOpen), toolState));
  tool.push(...translateChunk(toolDelta(callArgs), toolState));
  const toolDeltas = tool.filter((c) => c.type === 'tool-call-delta');
  check('工具调用增量累积', toolDeltas.map((c) => c.argumentsDelta).join('') === '{"path":"a.txt"}');
  check('工具调用块只开一次', tool.filter((c) => c.type === 'block-start').length === 1);

  const usage = translateChunk({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30 } }, createStreamState());
  check('usage 映射', usage[0].usage.inputTokens === 10 && usage[0].usage.outputTokens === 20);

  const cached = translateChunk({ choices: [], usage: { prompt_tokens: 5, completion_tokens: 1, prompt_tokens_details: { cached_tokens: 3 } } }, createStreamState());
  check('缓存命中映射', cached[0].usage.cacheReadTokens === 3);
}

console.log('[3] 收尾');
{
  const state = createStreamState();
  translateChunk({ choices: [{ delta: { content: 'hi', tool_calls: [{ index: 0, id: 'c1', function: { name: 'f', arguments: '{}' } }] } }] }, state);
  const chunks = finishChunks(state);
  const ends = chunks.filter((c) => c.type === 'block-end');
  check('文本块被关闭', ends.some((c) => c.block.type === 'text' && c.block.text === 'hi'));
  check('工具调用块被关闭', ends.some((c) => c.block.type === 'tool-call' && c.block.id === 'c1'));

  const stop = finishChunks({ ...createStreamState(), rawFinishReason: 'stop' });
  check('stop 映射', stop.at(-1).reason.kind === 'stop');

  const tools = finishChunks({ ...createStreamState(), rawFinishReason: 'tool_calls' });
  check('tool_calls 映射', tools.at(-1).reason.kind === 'tool-calls');

  const length = finishChunks({ ...createStreamState(), rawFinishReason: 'length' });
  check('length 映射为超长', length.at(-1).reason.kind === 'max-tokens');

  const err = finishChunks({ ...createStreamState(), failure: { message: 'boom', code: 'X' } });
  check('失败映射为 error', err.at(-1).reason.kind === 'error' && err.at(-1).reason.failure.code === 'X');

  const aborted = finishChunks({ ...createStreamState(), aborted: true });
  check('中止映射为 aborted', aborted.at(-1).reason.kind === 'aborted');
}

console.log('[4] 消息转换');
{
  const messages = toOpenAiMessages({
    system: '你是助手',
    messages: [
      { role: 'user', content: [{ type: 'text', text: '帮我读文件' }] },
      { role: 'assistant', content: [{ type: 'text', text: '好的' }, { type: 'tool-call', id: 'c1', name: 'read_file', arguments: '{"p":"a"}' }] },
      { role: 'tool', toolCallId: 'c1', content: [{ type: 'text', text: '内容' }] },
    ],
  });
  check('system 在最前', messages[0].role === 'system');
  check('用户文本合并为字符串', messages[1].content === '帮我读文件');
  check('assistant 工具调用搬到 tool_calls', messages[2].tool_calls?.[0]?.function?.name === 'read_file');
  check('工具结果带 tool_call_id', messages[3].tool_call_id === 'c1' && messages[3].role === 'tool');

  const noText = toOpenAiMessages({
    messages: [
      { role: 'assistant', content: [{ type: 'tool-call', id: 'c2', name: 'f', arguments: '{}' }] },
    ],
  });
  check('assistant 只有工具调用时 content 为 null', noText[0].content === null && noText[0].tool_calls.length === 1);
}

console.log('[5] 适配器端到端（假 fetch）');
{
  const sse = [
    'data: {"choices":[{"delta":{"reasoning_content":"先看目录"}}]}\n\n',
    'data: {"choices":[{"delta":{"content":"正在"}}]}\n\n',
    'data: {"choices":[{"delta":{"content":"读取"}}]}\n\n',
    'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_9","function":{"name":"read_file","arguments":"{\\"path\\""}}]}}]}\n\n',
    'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":":\\"a.txt\\"}"}}]}}]}\n\n',
    'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}\n\n',
    'data: {"choices":[],"usage":{"prompt_tokens":11,"completion_tokens":7}}\n\n',
    'data: [DONE]\n\n',
  ].join('');

  const originalFetch = globalThis.fetch;
  let seenUrl = '';
  let seenBody;
  globalThis.fetch = async (url, init) => {
    seenUrl = url;
    seenBody = JSON.parse(init.body);
    const parts = bytesOf(sse, [40, 120, 260]);
    const body = new ReadableStream({
      start(controller) {
        for (const part of parts) controller.enqueue(part);
        controller.close();
      },
    });
    return new Response(body, {
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
    });
  };

  try {
    const adapter = new BaseChatAdapter({
      provider: 'mst-test',
      displayName: '测试平台',
      endpoint: () => 'https://example.invalid/v1/chat/completions',
      headers: () => ({ authorization: 'Bearer fake' }),
      listModels: async () => [{ id: 'demo-model', name: '演示模型', contextWindow: 128000 }],
      requestBody: (options, model) => ({ model: model.id, stream: true, messages: toOpenAiMessages(options) }),
    });

    const chunks = [];
    for await (const chunk of adapter.stream({ model: 'demo-model', messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }] })) {
      chunks.push(chunk);
    }

    const text = chunks.filter((c) => c.type === 'text-delta').map((c) => c.text).join('');
    const reasoning = chunks.filter((c) => c.type === 'reasoning-delta').map((c) => c.text).join('');
    const toolCall = chunks.filter((c) => c.type === 'block-end' && c.block.type === 'tool-call')[0];
    const usageChunk = chunks.find((c) => c.type === 'usage');
    const finish = chunks.at(-1);

    check('请求打到正确的 endpoint', seenUrl === 'https://example.invalid/v1/chat/completions');
    check('请求体带 stream', seenBody.stream === true && seenBody.model === 'demo-model');
    check('正文增量还原', text === '正在读取', text);
    check('推理增量还原', reasoning === '先看目录', reasoning);
    check('工具调用参数还原', toolCall?.block.arguments === '{"path":"a.txt"}', toolCall?.block.arguments);
    check('工具调用名还原', toolCall?.block.name === 'read_file');
    check('usage 被上报', usageChunk?.usage.inputTokens === 11 && usageChunk?.usage.outputTokens === 7);
    check('以 tool-calls 收尾', finish.type === 'finish' && finish.reason.kind === 'tool-calls');
    check('每个块都有 block-start', chunks.filter((c) => c.type === 'block-start').length === 3);
  } finally {
    globalThis.fetch = originalFetch;
  }
}

console.log('[6] 上游报错时收尾为 error');
{
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response('upstream down', { status: 503, headers: { 'content-type': 'text/plain' } });
  try {
    const adapter = new BaseChatAdapter({
      provider: 'mst-test',
      displayName: '测试平台',
      endpoint: () => 'https://example.invalid/v1/chat/completions',
      headers: () => ({}),
      listModels: async () => [{ id: 'demo-model' }],
      requestBody: () => ({ stream: true }),
    });
    const chunks = [];
    for await (const chunk of adapter.stream({ model: 'demo-model', messages: [] })) chunks.push(chunk);
    const finish = chunks.at(-1);
    check('不被异常打断，而是 error 收尾', finish.type === 'finish' && finish.reason.kind === 'error');
    check('带上状态码', finish.reason.failure.status === 503 && finish.reason.failure.code === 'HTTP_503', JSON.stringify(finish.reason.failure));
  } finally {
    globalThis.fetch = originalFetch;
  }
}

console.log('');
if (failed === 0) console.log(`ALL STREAM CHECKS PASSED (${passed})`);
else {
  console.log(`FAILED: ${failed} of ${passed + failed}`);
  process.exitCode = 1;
}
