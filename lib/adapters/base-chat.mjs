/**
 * DSH 原生 `LlmAdapter` 的通用基类。
 *
 * 一个平台只要提供「怎么发一次流式请求」和「模型目录」，就自动获得：
 * 消息格式转换、SSE 解码、StreamChunk 翻译、usage 上报、错误归一化。
 *
 * 为什么不用「本地 OpenAI 兼容服务 + 回环端口」那套（Trae/WorkBuddy 的写法）：
 * DSH 的 `llm` 服务本身就是原生适配器接缝，直接实现 `stream()` 就够了。
 * 少一个进程、少一个端口、少一层序列化，出问题时也少一个地方要看。
 *
 * 子类必须实现：
 * - `id` / `displayName` / `models`（目录来源）
 * - `headers()` → 发请求时附带的鉴权头
 * - `requestBody(options, model)` → 上游请求体
 * - `endpoint()` → 完整 URL
 *
 * @typedef {import('../chat-stream.mjs').StreamChunk} StreamChunk
 */

import { createStreamState, finishChunks, TEXT_INDEX, translateChunk } from '../chat-stream.mjs';
import { decodeSse } from '../sse.mjs';
import { gateFromOptions } from '../dsml-recovery.mjs';
import { ADAPTER_CONTEXT_WINDOW, ADAPTER_MAX_OUTPUT_TOKENS } from '../context-limits.mjs';

/** 默认重试策略：只重试明确的瞬时错误，退避带抖动。 */
const DEFAULT_RETRY = {
  mode: 'normal',
  initialDelayMs: 600,
  maxDelayMs: 15_000,
  jitterRatio: 0.25,
  maxRetries: 4,
  retryableCodes: ['HTTP_429', 'HTTP_502', 'HTTP_503', 'HTTP_504', 'NETWORK', 'TIMEOUT'],
};

export class BaseChatAdapter {
  /**
   * @param {{
   *   provider: string,
   *   displayName: string,
   *   listModels: (signal?: AbortSignal) => Promise<Array<object>>,
   *   endpoint: () => string,
   *   headers: (model?: string) => Promise<Record<string,string>> | Record<string,string>,
   *   requestBody: (options: object, model: object) => object,
   *   validate: (body: object) => void,
   *   resolveImage?: (block: object) => Promise<string | undefined>,
   *   streamIdleTimeoutMs?: number,
   * }} options
   */
  constructor(options) {
    this.options = options;
    this.provider = options.provider;
    this.displayName = options.displayName;
    this.idleTimeoutMs = options.streamIdleTimeoutMs ?? 120_000;
  }

  /** DSH 用它给选择器显示供应商名。 */
  providerInfo() {
    return { id: this.provider, name: this.displayName };
  }

  /** 重试策略；把常量复制一份，避免调用方改到共享对象。子类可局部覆盖。 */
  providerRetryPolicy() {
    const base = { ...DEFAULT_RETRY, retryableCodes: [...DEFAULT_RETRY.retryableCodes] };
    const custom = this.options.retryPolicy ?? {};
    return {
      ...base,
      ...custom,
      retryableCodes: [...new Set([...base.retryableCodes, ...(custom.retryableCodes ?? [])])],
    };
  }

  /**
   * DSH 的 LlmAdapter 契约要求这三个方法存在；上下文压缩/切换模型时会调用。
   * 本插件不做图片定价、也不投影图片/文件，给安全默认值即可，避免
   * `imageRequestPricing is not a function` 这类中断。
   */
  imageRequestPricing() {
    return this.options.imageRequestPricing?.() ?? undefined;
  }

  imageRequestTarget(_provider, _model, image) {
    return this.options.imageRequestTarget?.(image) ?? {
      width: image?.width ?? 0,
      height: image?.height ?? 0,
      maxImageBytes: 0,
      imageTargetBytes: 0,
    };
  }

  fileRequestText(ref) {
    return this.options.fileRequestText?.(ref) ?? String(ref?.name ?? '');
  }

  /** 模型目录。目录失败时抛出，由 DSH 展示为目录错误，而不是让整个插件挂掉。 */
  async listModels(_provider, signal) {
    const models = await this.options.listModels(signal);
    return models.map((model) => this.modelInfo(model));
  }

  /** 单个模型的完整信息，路由前调用。 */
  async resolveModel(_provider, model) {
    const models = await this.options.listModels();
    const info = models.find((entry) => entry.id === model);
    if (info === undefined) {
      throw new ChatAdapterError(`模型 ${model} 不在 ${this.displayName} 的目录里`, 'UNKNOWN_MODEL');
    }
    return this.resolvedModelInfo(info);
  }

  /** 预解析一次调用；这里不做网络请求，默认配置为空。 */
  async prepareCall(_provider, model, signal) {
    const info = await this.resolveModel(this.provider, model, signal);
    return { model: info, stream: (options) => this.stream({ ...options, model }) };
  }

  modelInfo(model) {
    // DSH 的目录校验要求 name 是非空字符串，否则整个 provider 报
    // "adapter returned invalid or duplicate model metadata"。
    // 上游的占位行会给出空串或 "-"，这里统一退回 id。
    const rawName = typeof model.name === 'string' ? model.name.trim() : '';
    const baseName = rawName === '' || rawName === '-' ? String(model.id) : rawName;
    // DSH 的模型目录没有独立倍率字段；和 dsh-connect-trae 一样把倍率拼进显示名，
    // 让选择器里一眼看到「x0.26」这类消耗倍率。
    const name = Number.isFinite(model.creditMultiplier) ? `${baseName} · x${model.creditMultiplier.toFixed(2)}` : baseName;
    const info = { provider: this.provider, id: model.id, name };
    if (model.description !== undefined) info.description = model.description;
    if (model.inputModalities !== undefined) info.inputModalities = model.inputModalities;
    // 上下文窗口与输出上限必须一起带出去：DSH 切换模型时要靠它算「还剩多少
    // 容量」，缺了就会报 "no context capacity ... configure contextWindow"。
    // 上游不报时用统一声明值（见 lib/context-limits.mjs）：窗口必须显著大于
    // DSH 的 65536 headroom，否则扣完预算 ≤ 0，模型一个都切不过去。
    const contextWindow = Number.isFinite(model.contextWindow) ? model.contextWindow : ADAPTER_CONTEXT_WINDOW;
    const maxTokens = Number.isFinite(model.maxTokens) ? model.maxTokens : ADAPTER_MAX_OUTPUT_TOKENS;
    info.context = { contextWindow };
    info.defaultMaxTokens = maxTokens;
    return info;
  }

  resolvedModelInfo(model) {
    const info = this.modelInfo(model);
    if (Number.isFinite(model.contextWindow)) info.context = { contextWindow: model.contextWindow };
    if (Number.isFinite(model.maxTokens)) info.defaultMaxTokens = model.maxTokens;
    if (model.reasoning !== undefined) info.reasoning = model.reasoning;
    return info;
  }

  /**
   * 一条流式调用。任何失败都以 `finish` 的 error 分块收尾，
   * 而不是把异常抛给上层 —— 那会让整轮对话失去已生成的内容。
   */
  async *stream(options) {
    const state = createStreamState();
    const signal = options.signal;
    const gate = gateFromOptions(options ?? {});
    // 声明了工具时才可能出现「正文里的工具标记」（hy4flash 长上下文复述
    // <tool_calls:…>）。此时正文先攒包：开头不是 '<' 的部分直接放行（肯定是
    // 正文），疑似标记的部分留到流结束，由 finishChunks 统一还原并从正文剔除。
    // 不攒包的话，标记会随 text-delta 实时闪给用户 —— block-end 的文本虽然
    // 会替换增量（DSH BlockAssembler 以 block-end 为准），但过程已经看见了。
    const bufferText = gate.declaredNames.size > 0;
    let pendingText = '';
    let textStarted = false;

    /**
     * 翻译一批上游分块。声明了工具时 text-delta 与它的 block-start 先攒着，
     * 其余分块（推理、工具调用、usage）原样透传。
     * @param {Iterable<object>} chunks translateChunk 的一批输出
     */
    function* emitTranslated(chunks) {
      for (const chunk of chunks) {
        if (chunk.type === 'text-delta') {
          if (!bufferText) {
            yield chunk;
            continue;
          }
          pendingText += chunk.text;
          continue;
        }
        if (chunk.type === 'block-start' && chunk.blockType === 'text') {
          if (!bufferText) {
            yield chunk;
            continue;
          }
          continue; // 第一次放行正文时再补发块头
        }
        yield chunk;
      }
      if (bufferText && pendingText !== '') {
        const head = pendingText.trimStart();
        if (!head.startsWith('<')) {
          if (!textStarted) {
            textStarted = true;
            yield { type: 'block-start', index: TEXT_INDEX, blockType: 'text' };
          }
          yield { type: 'text-delta', index: TEXT_INDEX, text: pendingText };
          pendingText = '';
        }
      }
    }

    if (signal?.aborted === true) {
      state.aborted = true;
      yield* finishChunks(state, gate);
      return;
    }

    try {
      const endpoint = this.options.endpoint();
      if (typeof endpoint !== 'string' || endpoint === '') {
        throw new ChatAdapterError(`${this.displayName} 尚未填写请求地址，请在插件面板的配置里补上`, 'NO_ENDPOINT');
      }

      const models = await this.options.listModels();
      const model = models.find((entry) => entry.id === options.model) ?? { id: options.model };
      const body = this.options.requestBody(options, model);
      // 让子类有机会在发请求前做一致性校验（例如缺设备号、缺登录态）。
      this.options.validate?.(body);

      const customHeaders = await this.options.headers(options.model);
      const has = (name) => Object.keys(customHeaders).some((key) => key.toLowerCase() === name);
      const headers = {
        ...(has('accept') ? {} : { accept: 'text/event-stream' }),
        ...(has('content-type') ? {} : { 'content-type': 'application/json' }),
        ...customHeaders,
      };

      const response = await this.post(endpoint, headers, body, signal);
      const contentType = response.headers.get('content-type') ?? '';

      if (contentType.includes('application/json')) {
        // 有些上游在非流式或出错时回 JSON；按单个分块喂给翻译器。
        const payload = await response.json();
        yield* emitTranslated(translateChunk(payload, state));
      } else {
        const reader = response.body?.getReader();
        if (reader === undefined) throw new ChatAdapterError('上游响应没有响应体', 'EMPTY_BODY');
        try {
          for await (const event of decodeSse(chunksOf(reader))) {
            if (event.done === true) break;
            const parsed = this.options.decodeEvent === undefined ? safeJson(event.data) : this.options.decodeEvent(event, state);
            if (parsed === undefined || parsed === null) continue;
            yield* emitTranslated(translateChunk(parsed, state));
          }
        } finally {
          reader.releaseLock?.();
        }
      }
    } catch (error) {
      if (signal?.aborted === true) state.aborted = true;
      else state.failure = toFailure(error);
    }

    yield* finishChunks(state, gate);
  }

  /** 单次 HTTP 请求，带回状态码与文本化错误。 */
  async post(url, headers, body, signal) {
    const controller = new AbortController();
    const onAbort = () => controller.abort();
    signal?.addEventListener?.('abort', onAbort, { once: true });

    const timer = setTimeout(() => controller.abort(), this.idleTimeoutMs);
    try {
      const response = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: controller.signal,
      });

      if (response.ok) return response;

      const text = await response.text().catch(() => '');
      // 子类可针对某些业务错误（如 channel gate 11128）做一次自愈重试。
      if (typeof this.options.onHttpError === 'function') {
        const retry = await this.options.onHttpError({ status: response.status, text, url, headers, body, signal });
        if (retry !== undefined) return retry;
      }
      throw new ChatAdapterError(
        `${this.displayName} 返回 ${response.status}: ${truncate(text, 300) || response.statusText}`,
        `HTTP_${response.status}`,
        response.status,
      );
    } catch (error) {
      if (error instanceof ChatAdapterError) throw error;
      if (controller.signal.aborted) throw new ChatAdapterError(`${this.displayName} 请求超时`, 'TIMEOUT');
      throw new ChatAdapterError(`${this.displayName} 请求失败: ${truncate(String(error?.message ?? error), 200)}`, 'NETWORK');
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener?.('abort', onAbort);
    }
  }
}

/** 适配器自己的错误类型，带可上报的 code。 */
export class ChatAdapterError extends Error {
  constructor(message, code, status) {
    super(message);
    this.name = 'ChatAdapterError';
    this.code = code;
    if (status !== undefined) this.status = status;
  }
}

/** 归一化成 DSH 的 LlmFailure。 */
export function toFailure(error) {
  if (error instanceof ChatAdapterError) {
    const failure = { message: error.message, code: error.code };
    if (error.status !== undefined) failure.status = error.status;
    return failure;
  }
  return { message: truncate(String(error?.message ?? error), 500), code: 'UNKNOWN' };
}

function safeJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

async function* chunksOf(reader) {
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return;
    if (value !== undefined) yield value;
  }
}

function truncate(text, max) {
  const value = String(text ?? '');
  return value.length <= max ? value : `${value.slice(0, max)}…`;
}

/**
 * DSH 的 `RequestMessage[]` + system → OpenAI `messages`。
 *
 * 差异点：
 * - DSH 用内容块数组，OpenAI 用 content 字符串或部件数组；带图片时必须用部件数组。
 * - DSH 的工具结果是一条 `role: 'tool'` 消息并带 `toolCallId`，OpenAI 需要 `tool_call_id`。
 * - DSH 的 assistant 工具调用在 content 块里，OpenAI 在 `tool_calls` 字段里。
 */
export function toOpenAiMessages(options, resolveImages) {
  const messages = [];
  if (typeof options.system === 'string' && options.system !== '') {
    messages.push({ role: 'system', content: options.system });
  }

  for (const message of options.messages ?? []) {
    const role = message?.role;
    const blocks = Array.isArray(message?.content) ? message.content : [];

    if (role === 'tool') {
      const text = blocks.filter((b) => b?.type === 'text').map((b) => b.text).join('\n');
      messages.push({ role: 'tool', tool_call_id: message.toolCallId ?? message.source?.callId ?? '', content: text });
      continue;
    }

    if (role === 'assistant') {
      const text = blocks.filter((b) => b?.type === 'text').map((b) => b.text).join('');
      const reasoning = blocks.filter((b) => b?.type === 'reasoning').map((b) => b.text).join('');
      const calls = blocks.filter((b) => b?.type === 'tool-call');
      const entry = { role: 'assistant', content: text };
      if (reasoning !== '') entry.reasoning_content = reasoning;
      if (calls.length > 0) {
        entry.tool_calls = calls.map((call) => ({
          id: call.id,
          type: 'function',
          function: { name: call.name, arguments: call.arguments },
        }));
        if (text === '') entry.content = null;
      }
      messages.push(entry);
      continue;
    }

    if (role === 'system' || role === 'developer') {
      messages.push({ role: 'system', content: joinText(blocks) });
      continue;
    }

    // user
    const parts = [];
    let hasImage = false;
    for (const block of blocks) {
      if (block?.type === 'text') parts.push({ type: 'text', text: block.text });
      else if (block?.type === 'image' || block?.type === 'file') {
        const url = resolveImages?.(block);
        if (typeof url === 'string' && url !== '') {
          parts.push({ type: 'image_url', image_url: { url } });
          hasImage = true;
        }
      }
    }
    if (parts.length === 0) messages.push({ role: 'user', content: '' });
    else if (!hasImage) messages.push({ role: 'user', content: parts.map((p) => p.text ?? '').join('\n') });
    else messages.push({ role: 'user', content: parts });
  }

  return messages;
}

function joinText(blocks) {
  return blocks.filter((b) => b?.type === 'text').map((b) => b.text).join('\n');
}
