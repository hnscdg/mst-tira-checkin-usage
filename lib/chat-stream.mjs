/**
 * 上游 OpenAI 兼容分块 → DSH 原生 `StreamChunk`。
 *
 * 处理两种工具调用形态：
 * 1. 结构化 `delta.tool_calls`（OpenAI 标准）——正常路径；
 * 2. 文本里的 DSH `pi-ai` 工具标记——模型在长上下文下会把训练中见过的
 *    `<tool_calls:ID>...` 当正文复述（见 .workbuddy 会话日志 turn41/45/46），
 *    DSH 会把它们当纯文本，于是 turn 直接 completed、工具从未执行，表现为
 *    「问一句就停」。这里在块关闭前把这些文本块还原成结构化 tool-call。
 *    还原依赖调用方传入的 gate（本次请求声明的工具白名单）；所有适配器
 *    （BaseChatAdapter 与清言专用适配器）现在都会传，未声明工具的请求
 *    一律不还原，标记文本从正文里剔除。
 *
 * DSH 的适配器不返回「OpenAI 格式」，而是返回一个 `StreamChunk` 序列：
 * `block-start` → 若干 `text-delta` / `reasoning-delta` / `tool-call-delta` →
 * `block-end` → 可选 `usage` → `finish`。
 *
 * 这里的难点不是翻译，而是**索引分配**。DSH 用 `index` 把增量归属到具体块，
 * 一旦两个块共用索引，后到的块会覆盖前一个的文本。规则：
 * - 文本块和推理块各占一个固定索引，且只在第一次出现时 `block-start`。
 * - 每个 tool_call 用上游给的 `index` 偏移映射到自己的索引，互不干扰。
 * - 上游不给 `block-start`，块头由我们按需补发。
 */

import { recoverToolCalls, stripMarkup } from './dsml-recovery.mjs';

/** 文本块索引。 */
export const TEXT_INDEX = 0;
/** 推理块索引；位于文本块之后，避免覆盖正文。 */
const REASONING_INDEX = 1;
/** 工具调用块从该索引开始分配。 */
const TOOL_INDEX_BASE = 2;

/**
 * @param {object} state 累加器，调用方持有并在整条流内复用
 * @returns {Array<object>} 本次增量应产出的 StreamChunk
 */
export function translateChunk(chunk, state) {
  const out = [];
  if (chunk === null || typeof chunk !== 'object') return out;

  const choices = Array.isArray(chunk.choices) ? chunk.choices : [];
  const usage = chunk.usage;

  for (const choice of choices) {
    const delta = choice?.delta;
    if (delta && typeof delta === 'object') {
      const reasoning = pickReasoning(delta);
      if (typeof reasoning === 'string' && reasoning !== '') {
        if (!state.startedReasoning) {
          state.startedReasoning = true;
          out.push({ type: 'block-start', index: REASONING_INDEX, blockType: 'reasoning' });
        }
        state.reasoningText += reasoning;
        out.push({ type: 'reasoning-delta', index: REASONING_INDEX, text: reasoning });
      }

      if (typeof delta.content === 'string' && delta.content !== '') {
        if (!state.startedText) {
          state.startedText = true;
          out.push({ type: 'block-start', index: TEXT_INDEX, blockType: 'text' });
        }
        state.text += delta.content;
        out.push({ type: 'text-delta', index: TEXT_INDEX, text: delta.content });
      }

      if (Array.isArray(delta.tool_calls)) {
        for (const call of delta.tool_calls) emitToolCall(call, state, out);
      }
    }

    if (typeof choice?.finish_reason === 'string' && choice.finish_reason !== '') {
      state.rawFinishReason = choice.finish_reason;
    }
  }

  if (usage !== undefined && usage !== null) {
    const mapped = translateUsage(usage);
    if (mapped !== undefined) out.push({ type: 'usage', usage: mapped });
  }

  return out;
}

/** 上游对流式推理字段命名不统一，逐个认。 */
function pickReasoning(delta) {
  for (const key of ['reasoning_content', 'reasoning', 'thinking']) {
    const value = delta[key];
    if (typeof value === 'string' && value !== '') return value;
  }
  const nested = delta.reasoning;
  if (typeof nested === 'object' && nested !== null && typeof nested.text === 'string') return nested.text;
  return undefined;
}

function emitToolCall(call, state, out) {
  if (call === null || typeof call !== 'object') return;

  const upstreamIndex = Number.isInteger(call.index) ? call.index : state.nextToolSlot++;
  let entry = state.tools.get(upstreamIndex);
  if (entry === undefined) {
    const index = TOOL_INDEX_BASE + state.tools.size;
    entry = { index, id: '', name: '', args: '' };
    state.tools.set(upstreamIndex, entry);
    out.push({ type: 'block-start', index, blockType: 'tool-call' });
  }

  if (typeof call.id === 'string' && call.id !== '') entry.id = call.id;
  const name = call.function?.name ?? call.name;
  if (typeof name === 'string' && name !== '') entry.name = name;

  const args = call.function?.arguments ?? call.arguments;
  if (typeof args === 'string' && args !== '') {
    entry.args += args;
    out.push({ type: 'tool-call-delta', index: entry.index, id: entry.id, name: entry.name || undefined, argumentsDelta: args });
  }
}

/**
 * 从正文里恢复被模型写成文本的工具调用（DSML / pi-ai 两种标记）。
 * 复用移植自官方 dsh-connect-workbuddy 的 recoverToolCalls：四道闸 + 反劫持，
 * 未通过闸一律不还原，标记文本会从正文里剔除。
 */
function extractTextToolCalls(text, gate) {
  if (typeof text !== 'string') return undefined;
  const calls = recoverToolCalls(text, gate);
  if (calls.length === 0) return undefined;
  return { calls, text: stripMarkup(text) };
}

/** 收尾：关闭仍然打开的块，并产出 finish。 */
export function finishChunks(state, gate) {
  const out = [];

  if (state.startedReasoning) {
    out.push({ type: 'block-end', index: REASONING_INDEX, block: { type: 'reasoning', text: state.reasoningText } });
  }
  const extracted = extractTextToolCalls(state.text, gate);
  if (state.startedText) {
    out.push({ type: 'block-end', index: TEXT_INDEX, block: { type: 'text', text: extracted === undefined ? state.text : extracted.text } });
  }
  for (const entry of state.tools.values()) {
    out.push({
      type: 'block-end',
      index: entry.index,
      block: { type: 'tool-call', id: entry.id, name: entry.name, arguments: entry.args },
    });
  }
  if (extracted !== undefined) {
    let index = TOOL_INDEX_BASE + state.tools.size;
    for (const call of extracted.calls) {
      out.push({ type: 'block-start', index, blockType: 'tool-call' });
      out.push({ type: 'block-end', index, block: { type: 'tool-call', id: call.id, name: call.name, arguments: call.arguments } });
      index += 1;
    }
  }

  out.push({ type: 'finish', reason: finishReasonOf(state, extracted) });
  return out;
}

function finishReasonOf(state, extracted) {
  if (state.aborted) return { kind: 'aborted', failure: state.failure ?? { message: 'request aborted', code: 'ABORTED' } };
  if (state.failure !== undefined) return { kind: 'error', failure: state.failure };

  const raw = state.rawFinishReason;
  if (extracted !== undefined && (raw === undefined || raw === 'stop')) return { kind: 'tool-calls' };
  if (raw === 'length' || raw === 'max_tokens') return { kind: 'max-tokens' };
  if (raw === 'tool_calls' || raw === 'function_call') return { kind: 'tool-calls' };
  // 上游没给 finish_reason 但确实产生了工具调用时，按工具调用收尾更符合语义。
  if (raw === undefined && state.tools.size > 0) return { kind: 'tool-calls' };
  return { kind: 'stop' };
}

/** OpenAI 的 usage 字段 → DSH 的 TokenUsage。 */
export function translateUsage(usage) {
  const input = num(usage.prompt_tokens) ?? num(usage.input_tokens);
  const output = num(usage.completion_tokens) ?? num(usage.output_tokens);
  if (input === undefined && output === undefined) return undefined;

  const mapped = { inputTokens: input ?? 0, outputTokens: output ?? 0 };
  const total = num(usage.total_tokens);
  if (total !== undefined) mapped.totalTokens = total;

  const cacheRead = num(usage.prompt_tokens_details?.cached_tokens) ?? num(usage.cache_read_input_tokens);
  if (cacheRead !== undefined) mapped.cacheReadTokens = cacheRead;

  const cacheWrite = num(usage.cache_write_input_tokens);
  if (cacheWrite !== undefined) mapped.cacheWriteTokens = cacheWrite;

  const reasoning = num(usage.completion_tokens_details?.reasoning_tokens) ?? num(usage.reasoning_tokens);
  if (reasoning !== undefined) mapped.reasoningTokens = reasoning;

  return mapped;
}

function num(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/** 一条新流的状态累加器。 */
export function createStreamState() {
  return {
    startedText: false,
    startedReasoning: false,
    text: '',
    reasoningText: '',
    tools: new Map(),
    nextToolSlot: 0,
    rawFinishReason: undefined,
    failure: undefined,
    aborted: false,
  };
}
