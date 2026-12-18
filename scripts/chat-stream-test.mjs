/** chat-stream 回归测试：结构化 + 文本形态 tool-call（带四道闸）都要正确还原。 */
import assert from 'node:assert/strict';
import { createStreamState, translateChunk, finishChunks } from '../lib/chat-stream.mjs';
import { gateFromOptions } from '../lib/dsml-recovery.mjs';

const ID = '6124c78e';
const fakeToolCall = `<tool_calls:${ID}><tool_call:${ID}>cua_run_code<arg_key:${ID}>code</arg_key:${ID}><arg_value:${ID}>const shot</arg_value:${ID}><arg_key:${ID}>description</arg_key:${ID}><arg_value:${ID}>查看窗口</arg_value:${ID}></tool_call:${ID}></tool_calls:${ID}>`;
const gate = gateFromOptions({ tools: [
  { type: 'function', function: { name: 'cua_run_code', parameters: { type: 'object', properties: { code: {}, description: {} }, required: ['code'] } } },
  { type: 'function', function: { name: 'grep', parameters: { type: 'object', properties: { pattern: {} }, required: ['pattern'] } } },
  { type: 'function', function: { name: 'pwsh', parameters: { type: 'object', properties: { command: {} }, required: ['command'] } } },
] });

// 场景 1：上游把工具调用当文本吐出（长上下文下 hy4flash 的真实行为，turn45/46）。
{
  const state = createStreamState();
  state.rawFinishReason = 'stop';
  state.startedText = true;
  state.text = `我先看看。${fakeToolCall}`;
  const chunks = finishChunks(state, gate);
  assert.equal(chunks.find(c => c.type === 'finish').reason.kind, 'tool-calls');
  const tcs = chunks.filter(c => c.type === 'block-end' && c.block?.type === 'tool-call');
  assert.equal(tcs.length, 1);
  assert.equal(tcs[0].block.name, 'cua_run_code');
  assert.deepEqual(JSON.parse(tcs[0].block.arguments), { code: 'const shot', description: '查看窗口' });
  assert.equal(chunks.find(c => c.type === 'block-end' && c.block?.type === 'text').block.text, '我先看看。');
}

// 场景 2：结构化 delta.tool_calls（正常路径）不受影响。
{
  const state = createStreamState();
  translateChunk({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_1', function: { name: 'pwsh', arguments: '{"command":"echo hi"}' } }] } }] }, state);
  const chunks = finishChunks(state, gate);
  const tcs = chunks.filter(c => c.type === 'block-end' && c.block?.type === 'tool-call');
  assert.equal(tcs.length, 1);
  assert.equal(tcs[0].block.name, 'pwsh');
  assert.equal(tcs[0].block.arguments, '{"command":"echo hi"}');
  assert.equal(chunks.find(c => c.type === 'finish').reason.kind, 'tool-calls');
}

// 场景 3：普通文本没有工具标记时，finish 仍为 stop。
{
  const state = createStreamState();
  state.startedText = true;
  state.text = '这是一段普通回答，没有工具调用。';
  state.rawFinishReason = 'stop';
  const chunks = finishChunks(state, gate);
  assert.equal(chunks.find(c => c.type === 'finish').reason.kind, 'stop');
  assert.equal(chunks.filter(c => c.block?.type === 'tool-call').length, 0);
}

// 场景 4：多工具调用 + 前置文本（turn41 形态）。
{
  const state = createStreamState();
  state.startedText = true;
  state.rawFinishReason = 'stop';
  const second = `<tool_calls:${ID}><tool_call:${ID}>grep<arg_key:${ID}>pattern</arg_key:${ID}><arg_value:${ID}>WorkBuddy</arg_value:${ID}></tool_call:${ID}></tool_calls:${ID}>`;
  state.text = `查一下：${fakeToolCall}${second}`;
  const chunks = finishChunks(state, gate);
  const tcs = chunks.filter(c => c.type === 'block-end' && c.block?.type === 'tool-call');
  assert.equal(tcs.length, 2);
  assert.deepEqual(tcs.map(c => c.block.name), ['cua_run_code', 'grep']);
  assert.equal(chunks.find(c => c.type === 'block-end' && c.block?.type === 'text').block.text, '查一下：');
}

// 场景 5：gate 2 —— 工具名未在本次声明，文本标记不还原（防伪造调用）。
{
  const strict = gateFromOptions({ tools: [{ type: 'function', function: { name: 'pwsh', parameters: { type: 'object', properties: {} } } }] });
  const state = createStreamState();
  state.startedText = true;
  state.rawFinishReason = 'stop';
  state.text = fakeToolCall; // cua_run_code 不在声明里
  const chunks = finishChunks(state, strict);
  assert.equal(chunks.filter(c => c.block?.type === 'tool-call').length, 0);
  assert.equal(chunks.find(c => c.type === 'finish').reason.kind, 'stop');
}

console.log('chat-stream tests: OK');
