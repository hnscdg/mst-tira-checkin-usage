/**
 * Tabbit 模型适配器：直接对 Tabbit 后端说话，不依赖本机另外跑一个代理。
 *
 * ── 上游协议（2026-12 实测） ────────────────────────────────────────
 * Tabbit 的对话不是「一个请求回一段流」，而是三段式：
 *
 * 1. `POST /panel/session`                建一条会话 → `{chat_session_id}`
 * 2. `POST /api/v3/chat/rooms/{id}/join`  订阅房间 → SSE 长连接
 * 3. `POST /api/v3/chat/rooms/{id}/runs`  提交一轮 → `{run_id, status:"QUEUED"}`
 *
 * 回答从第 2 步那条 SSE 连接上下来（`assistant_message_delta` 逐段正文、
 * `event_message_chunk` 是思考过程、`run_completed` 是结束），上游跑完
 * 自己断流。
 *
 * 这个适配器把上面三步合成一次「流式调用」：
 * 先开订阅，等快照发完再提交本轮，然后把上游事件翻译成 DSH 认识的增量。
 *
 * ── 会话怎么管 ─────────────────────────────────────────────────────
 * 每轮对话建一条临时会话，**用完就删**（`DELETE /proxy/v0/chat/sessions/{id}`），
 * 用户的 Tabbit 侧栏不会被插件塞满垃圾会话。代价是 Tabbit 侧看不到多轮上下文，
 * 所以每轮都把整段对话作为正文发过去 —— 上下文一定是对的。
 *
 * ── 凭据 ───────────────────────────────────────────────────────────
 * Tabbit 浏览器的登录 cookie（token + user_id）。登录态由官方 CLI 从本机
 * 浏览器里取，用户不用手工导出（见 platforms/tabbit-local.mjs）。
 */

import { randomUUID } from 'node:crypto';

import { BaseChatAdapter, ChatAdapterError } from './base-chat.mjs';
import {
  TABBIT_CN_BASE,
  TABBIT_FALLBACK_MODELS,
  TABBIT_MODELS_PATH,
  buildTabbitJoinBody,
  buildTabbitRunBody,
  createTabbitSession,
  deleteTabbitSession,
  escapeHtml,
  fetchTabbitSignKey,
  flatTabbitCredential,
  normalizeTabbitEvent,
  parseTabbitModels,
  tabbitDeviceIdHash,
  tabbitModelContext,
  tabbitHeaders,
  tabbitJoinUrl,
  tabbitRequest,
  tabbitRunsUrl,
  tabbitSignatureHeaders,
} from '../platforms/tabbit.mjs';

/** 模型目录缓存：别每次对话都去问一遍上游。 */
const modelCache = { at: 0, models: [] };
const MODEL_CACHE_TTL_MS = 5 * 60 * 1000;

/** 单轮对话的上限：上游最多 90 秒没动静就当它卡住了。 */
const STREAM_IDLE_TIMEOUT_MS = 90_000;

/**
 * @param {{credentialOf: () => Promise<object|undefined>, endpointOf?: () => string, modelsEndpointOf?: () => string}} options
 */
export function createTabbitChatProvider(options = {}) {
  const credentialOf = options.credentialOf;
  const endpointOf = options.endpointOf;
  const modelsEndpointOf = options.modelsEndpointOf;

  const credential = async () => {
    const resolved = await credentialOf();
    if (resolved === undefined) {
      throw new ChatAdapterError('Tabbit 未配置登录态，请在插件面板里点「登录」', 'NO_CREDENTIAL');
    }
    return flatTabbitCredential(resolved);
  };

  return new TabbitChatAdapter({
    provider: 'mst-tabbit',
    displayName: 'Tabbit',
    endpoint: () => {
      const custom = typeof endpointOf === 'function' ? endpointOf() : '';
      return typeof custom === 'string' && custom.trim() !== ''
        ? custom.trim()
        : `${TABBIT_CN_BASE}/api/v3/chat`;
    },
    headers: async () => tabbitHeaders(await credential()),
    credential: async () => credential(),
    listModels: async (signal) => {
      const custom = typeof modelsEndpointOf === 'function' ? modelsEndpointOf() : '';
      const url = typeof custom === 'string' && custom.trim() !== '' ? custom.trim() : `${TABBIT_CN_BASE}${TABBIT_MODELS_PATH}`;
      if (Date.now() - modelCache.at < MODEL_CACHE_TTL_MS && modelCache.models.length > 0) {
        return modelCache.models.map((model) => ({ ...model }));
      }
      try {
        const resolved = await credential();
        const payload = await tabbitRequest(
          url,
          { method: 'GET', headers: tabbitHeaders(resolved) },
          'Tabbit 模型目录',
          { credential: resolved, signal },
        );
        const models = parseTabbitModels(payload);
        if (models.length > 0) {
          modelCache.at = Date.now();
          modelCache.models = models;
          return models.map((model) => ({ ...model }));
        }
      } catch {
        // 目录读不到时退回内置表，让模型仍然可选。
      }
      return TABBIT_FALLBACK_MODELS.map((model) => tabbitModelContext(model));
    },
    requestBody: (request_, model) => buildTabbitRequestBody(request_, model),
    decodeEvent: (event) => decodeTabbitEvent(event),
    validate: () => {},
    retryPolicy: { initialDelayMs: 3000, maxDelayMs: 30_000, maxRetries: 2 },
    streamIdleTimeoutMs: 120_000,
  });
}

/**
 * Tabbit 的对话适配器：把「订阅房间 + 提交一轮」合成一次流式调用。
 */
class TabbitChatAdapter extends BaseChatAdapter {
  /**
   * 覆写基类的单次请求：这里要连着做三件事（建会话 → 订阅 → 提交），
   * 所以不能是「一次 fetch 换一段流」那么简单。
   */
  async post(url, headers, body, signal) {
    const resolved = await this.options.credential();
    const flat = flatTabbitCredential(resolved);
    let base = TABBIT_CN_BASE;
    try {
      base = new URL(url).origin;
    } catch {
      // 地址不合法就用国内版兜底。
    }
    const sessionId = await createTabbitSession(flat, signal);

    const signKey = await fetchTabbitSignKey({ base, credential: flat, signal });
    const joinBody = JSON.stringify(buildTabbitJoinBody({
      pageInstanceId: randomUUID(),
      deviceIdHash: tabbitDeviceIdHash(flat.userId),
    }));

    const controller = new AbortController();
    const onAbort = () => controller.abort();
    signal?.addEventListener?.('abort', onAbort, { once: true });

    let joinResponse;
    try {
      joinResponse = await fetch(tabbitJoinUrl(base, sessionId), {
        method: 'POST',
        headers: {
          ...tabbitHeaders(flat),
          ...tabbitSignatureHeaders(signKey, joinBody),
          'trace-id': randomUUID(),
        },
        body: joinBody,
        signal: controller.signal,
      });
    } catch (error) {
      await deleteTabbitSession(flat, sessionId);
      throw new ChatAdapterError(`Tabbit 连接失败: ${truncate(String(error?.message ?? error), 200)}`, 'NETWORK');
    }

    if (!joinResponse.ok) {
      const text = await joinResponse.text().catch(() => '');
      await deleteTabbitSession(flat, sessionId);
      signal?.removeEventListener?.('abort', onAbort);
      throw new ChatAdapterError(
        `Tabbit 会话订阅失败（HTTP ${joinResponse.status}）${text === '' ? '' : `: ${truncate(text, 200)}`}`,
        `HTTP_${joinResponse.status}`,
        joinResponse.status,
      );
    }
    if (joinResponse.body === null) {
      await deleteTabbitSession(flat, sessionId);
      signal?.removeEventListener?.('abort', onAbort);
      throw new ChatAdapterError('Tabbit 没有返回事件流', 'EMPTY_BODY');
    }

    const stream = new ReadableStream({
      start: (controller2) => {
        runTabbitStream({
          controller: controller2,
          reader: joinResponse.body.getReader(),
          sessionId,
          flat,
          base,
          signKey,
          runBody: body,
          abort: controller,
          signal,
          onAbort,
        });
      },
      cancel: () => {
        controller.abort();
      },
    });

    return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
  }
}

/**
 * 订阅 → 提交 → 归一化输出。
 *
 * 上游事件先归一化成标准 SSE 帧，再交给基类的 SSE 解码器，
 * 于是 `decodeEvent` 看到的形态和别的平台一样。
 */
async function runTabbitStream({
  controller,
  reader,
  sessionId,
  flat,
  base,
  signKey,
  runBody,
  abort,
  signal,
  onAbort,
}) {
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  let buffer = '';
  let runPosted = false;
  let finished = false;
  let errored = false;

  const emit = (frame) => {
    if (finished || errored) return;
    try {
      controller.enqueue(encoder.encode(frame));
    } catch {
      // 下游已经收摊了。
    }
  };

  const postRun = async () => {
    if (runPosted) return;
    runPosted = true;
    const payload = JSON.stringify(runBody);
    const response = await fetch(tabbitRunsUrl(base, sessionId), {
      method: 'POST',
      headers: {
        ...tabbitHeaders(flat),
        ...tabbitSignatureHeaders(signKey, payload),
        'trace-id': randomUUID(),
      },
      body: payload,
      signal: abort.signal,
    });
    if (!response.ok) {
      const text = await response.text().catch(() => '');
      // 429 时读 Retry-After：DSH 的 llm-retry 用它决定等多久再重试，
      // 不读的话只能按自己的退避算，容易在上游冷却期内反复撞墙。
      const error = new ChatAdapterError(
        `Tabbit 提交消息失败（HTTP ${response.status}）${text === '' ? '' : `: ${truncate(text, 200)}`}`,
        `HTTP_${response.status}`,
        response.status,
      );
      if (response.status === 429) {
        const retryAfter = Number(response.headers.get('retry-after'));
        if (Number.isFinite(retryAfter) && retryAfter > 0) {
          error.providerRetryAfterMs = retryAfter * 1000;
        }
      }
      throw error;
    }
    await response.text().catch(() => '');
  };

  try {
    for (;;) {
      const read = await readWithTimeout(reader, STREAM_IDLE_TIMEOUT_MS);
      if (read.timeout === true) {
        throw new ChatAdapterError('Tabbit 长时间没有新输出，已中断', 'TIMEOUT');
      }
      if (read.done === true) break;

      buffer += decoder.decode(read.value, { stream: true });
      let index = buffer.indexOf('\n\n');
      while (index >= 0) {
        const raw = buffer.slice(0, index);
        buffer = buffer.slice(index + 2);
        const event = parseSseFrame(raw);
        if (event !== undefined) {
          // 等上游把快照发完再提交，避免第一条消息与快照竞争。
          if (!runPosted && (event.event === 'snapshot_end' || event.event === 'run_queued')) {
            await postRun();
          }
          const frame = normalizeTabbitEvent(event);
          if (frame !== undefined) emit(frame);
          if (event.event === 'run_completed') {
            finished = true;
            break;
          }
          if (event.event === 'run_failed' || event.event === 'error' || event.event === 'run_error') {
            throw new ChatAdapterError('Tabbit 本轮执行失败', 'TABBIT_RUN_FAILED');
          }
        }
        index = buffer.indexOf('\n\n');
      }
      if (finished) break;
    }
  } catch (error) {
    errored = true;
    try {
      controller.error(error instanceof ChatAdapterError ? error : new ChatAdapterError(String(error?.message ?? error), 'NETWORK'));
    } catch {
      // 已经关掉了。
    }
  } finally {
    finished = true;
    try {
      await reader.cancel();
    } catch {
      // 已经断了。
    }
    signal?.removeEventListener?.('abort', onAbort);
    await deleteTabbitSession(flat, sessionId);
    if (!errored) {
      try {
        controller.close();
      } catch {
        // 已经关上了。
      }
    }
  }
}

/** 读一次；超过上限没有数据就报超时。 */
async function readWithTimeout(reader, timeoutMs) {
  let timer;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve({ timeout: true }), timeoutMs);
  });
  try {
    return await Promise.race([reader.read(), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/** 解析一段 SSE 原文（事件名 + data）。 */
export function parseSseFrame(raw) {
  let event;
  const dataLines = [];
  for (const line of String(raw ?? '').split(/\r?\n/)) {
    if (line === '' || line.startsWith(':')) continue;
    const colon = line.indexOf(':');
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? '' : line.slice(colon + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    if (field === 'event') event = value;
    else if (field === 'data') dataLines.push(value);
  }
  if (event === undefined) return undefined;
  return { event, data: dataLines.join('\n') };
}

/**
 * DSH 的请求 → Tabbit 的提交体。
 *
 * Tabbit 的房间自带上文，而我们的房间是临时的，所以整段对话拼成一条正文发过去：
 * 上下文绝对正确，也不会出现两个对话串味。
 */
export function buildTabbitRequestBody(request_, model) {
  const messages = Array.isArray(request_?.messages) ? request_.messages : [];
  const content = buildTranscript(request_, messages);
  const displayName = model?.displayName ?? model?.name ?? model?.id ?? '默认';
  return buildTabbitRunBody({
    content,
    model: displayName,
    clientRunId: `tab_${randomUUID()}`,
    clientMessageId: `tab_${randomUUID()}`,
    htmlContent: `<p>${escapeHtml(content).replace(/\n/g, '<br>')}</p>`,
  });
}

/** 整段历史拼成一条正文。 */
export function buildTranscript(request_, messages) {
  const lines = [];
  if (typeof request_?.system === 'string' && request_.system !== '') {
    lines.push(`[系统] ${request_.system}`);
  }
  for (const message of messages) {
    const role = message?.role === 'assistant' ? '助手' : message?.role === 'tool' ? '工具' : '用户';
    const text = textOf(message);
    if (text === '') continue;
    lines.push(`[${role}] ${text}`);
  }
  return lines.join('\n');
}

function textOf(message) {
  const blocks = Array.isArray(message?.content) ? message.content : [];
  if (blocks.length === 0) return typeof message?.content === 'string' ? message.content : '';
  return blocks
    .filter((block) => block?.type === 'text')
    .map((block) => String(block.text ?? ''))
    .join('\n');
}

/**
 * 归一化后的 SSE 帧 → OpenAI 分片。
 *
 * 事件名对照（上游原始名 → 这里）：
 * thinking      思考过程      → reasoning_content
 * message_chunk 正文增量      → content
 * done          本轮结束      → finish_reason
 * error         出错          → 抛错
 */
export function decodeTabbitEvent(event) {
  const name = event?.event ?? 'message_chunk';
  const payload = safeJson(event?.data);

  if (name === 'error') {
    const detail = payload?.message ?? payload?.error ?? 'Tabbit 上游出错';
    throw new ChatAdapterError(`Tabbit 上游错误: ${String(detail).slice(0, 200)}`, 'TABBIT_ERROR');
  }

  if (name === 'thinking') {
    const text = typeof payload?.content === 'string' ? payload.content : '';
    if (text === '') return null;
    return { choices: [{ index: 0, delta: { reasoning_content: text } }] };
  }

  if (name === 'message_chunk' || name === '') {
    const text = typeof payload?.content === 'string' ? payload.content : '';
    if (text === '') return null;
    return { choices: [{ index: 0, delta: { content: text } }] };
  }

  if (name === 'done') {
    return { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] };
  }

  return null;
}

function safeJson(text) {
  if (typeof text !== 'string' || text === '') return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function truncate(text, max) {
  const value = String(text ?? '');
  return value.length <= max ? value : `${value.slice(0, max)}…`;
}
