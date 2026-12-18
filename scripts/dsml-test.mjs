/** DSML/pi-ai 恢复模块回归测试（移植官方 dsml-recovery.spec.ts 关键用例）。 */
import assert from 'node:assert/strict';
import { recoverToolCalls, gateFromOptions, hasProse, stripMarkup } from '../lib/dsml-recovery.mjs';

const tools = [
  { type: 'function', function: { name: 'bash', parameters: { type: 'object', properties: { command: {} }, required: ['command'] } } },
  { type: 'function', function: { name: 'read_file', parameters: { type: 'object', properties: { path: {} } } } },
];
const gate = gateFromOptions({ tools });
const B = '\uff5c';
const MARK = `${B}DSML${B}`;
const MARK2 = `${B}${B}DSML${B}${B}`;
const wrapped = (name, params, mark = MARK) =>
  `<${mark}tool_calls><${mark}invoke name="${name}">` +
  Object.entries(params).map(([k, v]) => `<${mark}parameter name="${k}">${v}</${mark}parameter>`).join('') +
  `</${mark}invoke></${mark}tool_calls>`;

// 1. DSML 包装块（官方核心用例）
{
  const calls = recoverToolCalls(wrapped('bash', { command: 'ls -la' }), gate);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].name, 'bash');
  assert.deepEqual(JSON.parse(calls[0].arguments), { command: 'ls -la' });
}
// 2. 单/双竖线 + 混合写法
{
  assert.equal(recoverToolCalls(wrapped('bash', { command: 'a' }, MARK), gate).length, 1);
  assert.equal(recoverToolCalls(wrapped('bash', { command: 'a' }, MARK2), gate).length, 1);
  const mixed = `<${MARK}invoke name="bash"><${MARK}parameter name="command">a</${MARK2}parameter></${MARK2}invoke>`;
  assert.equal(recoverToolCalls(mixed, gate).length, 1);
}
// 3. 裸 invoke（无外层包裹，正是根因形态）
{
  const bare = `<${MARK}invoke name="bash"><${MARK}parameter name="command">pwd</${MARK}parameter></${MARK}invoke>`;
  assert.deepEqual(JSON.parse(recoverToolCalls(bare, gate)[0].arguments), { command: 'pwd' });
}
// 4. Claude 风格
{
  const calls = recoverToolCalls('<tool_call><invoke name="bash"><command>ls</command></invoke></tool_call>', gate);
  assert.equal(calls.length, 1);
}
// 5. 本会话真实 pi-ai 带 hash 形态
{
  const id = '6124c78e';
  const text = `<tool_calls:${id}><tool_call:${id}>bash<arg_key:${id}>command</arg_key:${id}><arg_value:${id}>echo hi</arg_value:${id}></tool_call:${id}></tool_calls:${id}>`;
  const calls = recoverToolCalls(text, gate);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].name, 'bash');
  assert.deepEqual(JSON.parse(calls[0].arguments), { command: 'echo hi' });
}
// 6. gate 1：未闭合不提交
{
  const truncated = `<${MARK}invoke name="bash"><${MARK}parameter name="command">ls`;
  assert.equal(recoverToolCalls(truncated, gate).length, 0);
}
// 7. gate 2：未声明的工具名不恢复
{
  assert.equal(recoverToolCalls(wrapped('rm', { path: '/' }), gate).length, 0);
}
// 8. gate 2：pinned 工具名
{
  const pinned = gateFromOptions({ tools, toolChoice: { type: 'function', function: { name: 'read_file' } } });
  assert.equal(recoverToolCalls(wrapped('bash', { command: 'ls' }), pinned).length, 0);
  assert.equal(recoverToolCalls(wrapped('read_file', { path: 'a' }), pinned).length, 1);
}
// 9. gate 3：无声明工具时完全不恢复
{
  assert.equal(recoverToolCalls(wrapped('bash', { command: 'ls' }), gateFromOptions({ tools: [] })).length, 0);
}
// 10. gate 4：必填参数缺失不恢复
{
  assert.equal(recoverToolCalls(wrapped('bash', { other: 'x' }), gate).length, 0);
}
// 11. 一字近邻修复 pwdsh -> pwsh
{
  const g = gateFromOptions({ tools: [{ type: 'function', function: { name: 'pwsh', parameters: { type: 'object', properties: { command: {} }, required: ['command'] } } }] });
  assert.equal(recoverToolCalls(wrapped('pwdsh', { command: 'ls' }), g).length, 1);
}
// 12. 反劫持：引用块里的标记不恢复
{
  assert.equal(recoverToolCalls('```\n' + wrapped('bash', { command: 'x' }) + '\n```', gate).length, 0);
  assert.equal(recoverToolCalls('`' + wrapped('bash', { command: 'x' }) + '`', gate).length, 0);
  assert.equal(recoverToolCalls('<!-- ' + wrapped('bash', { command: 'x' }) + ' -->', gate).length, 0);
}
// 13. hasProse / stripMarkup
{
  assert.equal(hasProse(wrapped('bash', { command: 'x' })), false);
  assert.equal(hasProse('这是一段普通回答。'), true);
}

console.log('dsml-recovery tests: OK');
