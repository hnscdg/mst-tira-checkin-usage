/**
 * 智谱清言（chatglm.cn）对话适配器：把清言网页版接成 DSH 的模型 provider。
 *
 * 清言不提供官方 API Key，也不提供 OpenAI 兼容端点；网页版走的是自己的私有协议。
 * 这里的每一条契约都来自 2026-12 的实测（协议形状见下面的「实测结论」），不是照文档猜的。
 *
 * ── 端点 ──────────────────────────────────────────────────────────────
 * POST https://chatglm.cn/chatglm/backend-api/assistant/stream
 *   headers: Authorization: Bearer <access_token> + X-Sign/X-Timestamp/X-Nonce/X-Device-Id
 *   body:    { assistant_id, conversation_id, project_id, chat_type, messages, meta_data }
 *
 * ── 实测结论（2026-12，清言线上环境）────────────────────────────────
 * 1. 响应是 SSE（text/event-stream），每个事件形如
 *    { id, conversation_id, assistant_id, parts, status, meta_data }。
 * 2. 每个事件只带**本次发生变化的部分**（parts 数组通常只有 1 项），
 *    用 part.logic_id 标识是哪一段；同一 logic_id 会在后续事件里继续出现。
 * 3. 同一次请求里，part.content 的 text/think 文本是**增量分片**；
 *    当 part.status 变成 'finish' 时，该 part 的 content 变成**该段的全文快照**。
 *    实测：think 段 13 个分片长度 2,4,2,5,30,38,3,32,38,27,19,16,30，
 *    求和 246 == 结束时的全文长度 246；text 段同理。
 *    所以：增量分片直接拼，结束快照只补「还没发出去的后缀」。
 * 4. part 的 model 字段是上游真实模型名（moe_54 / glm47 / all-tools-glms-glms-v2）。
 * 5. 顶层 status 为 'finish' 表示本轮结束；'intervene' 表示内容被合规拦截。
 *
 * ── 已实测可用的智能体（assistant_id → 上游模型名）────────────────────
 *   65940acff94777010aa6b796 → moe_54                 （清言默认智能体）
 *   69a8eb8b07d52ba3d6ba0baf → glm47
 *   67ac6fcb143f8d2fd00d3ce9 → all-tools-glms-glms-v2
 * 清言没有公开的模型目录接口，所以模型表只能维护在这里；
 * 新增条目必须先实测（发一条消息、确认 status=200 且 model 字段符合预期）。
 *
 * ── 工具调用 ──────────────────────────────────────────────────────────
 * 清言不支持原生 Function Calling。声明了 tools 时，这里用「提示词注入 + 收尾解析」
 * 的办法补上：把工具说明写进 system 段，要求模型只输出
 * {"tool_calls":[{"name":...,"arguments":{...}}]}；收到正文后先攒着，
 * 能确认是工具调用就还原成结构化调用，否则当普通正文放出来。
 * 还原时要求工具名必须在本次请求声明的工具里 —— 没声明的一律不当调用。
 */

import { randomUUID } from 'node:crypto';

import { BaseChatAdapter, ChatAdapterError, toFailure } from './base-chat.mjs';
import { createStreamState, finishChunks, translateChunk } from '../chat-stream.mjs';
import { decodeSse } from '../sse.mjs';
import { gateFromOptions } from '../dsml-recovery.mjs';
import { ADAPTER_CONTEXT_WINDOW, ADAPTER_MAX_OUTPUT_TOKENS } from '../context-limits.mjs';
import { qingyanHeaders, qingyanCreditBalance, QINGYAN_BASE, QINGYAN_PATHS } from '../platforms/qingyan.mjs';

export const QINGYAN_CHAT_PATH = '/chatglm/backend-api/assistant/stream';
export const QINGYAN_CHAT_URL = `https://chatglm.cn${QINGYAN_CHAT_PATH}`;

/** 默认智能体：清言首页默认对话用的那个（上游模型 moe_54）。 */
export const QINGYAN_DEFAULT_ASSISTANT = '65940acff94777010aa6b796';

/**
 * 会话 id 只有形如 24 位十六进制时才会拿去做删除，避免拿脏值误删别人的会话。
 */
const CONVERSATION_ID = /^[0-9a-zA-Z]{24}$/;

/**
 * 清言没有公开的上下文长度。声明值必须显著大于 DSH 的 65536 headroom：
 * 之前声明 65536（正好等于 headroom），切换模型时算出的压力预算为 0，
 * 直接报 "leaving no pressure budget"，三个模型一个都切不过去。
 * 统一抬到 128K 后预算 57344，压缩阈值仍远低于清言的真实窗口。
 */
const CONTEXT_WINDOW = ADAPTER_CONTEXT_WINDOW;

/** 统一声明的单次输出上限；同时把 DSH 压缩前的输出预留固定下来。 */
const MAX_OUTPUT_TOKENS = ADAPTER_MAX_OUTPUT_TOKENS;

/**
 * 已实测可用的模型表。
 *
 * id 是上游自己的模型名（也是 DSH 里显示和选择的 id）；
 * assistantId 是清言侧调用时要带的智能体 id。两者不是一回事，不能互换。
 */
export const QINGYAN_MODELS = [
  {
    id: 'glm47',
    name: 'GLM-4.7',
    assistantId: '69a8eb8b07d52ba3d6ba0baf',
    description: '清言网页版的 GLM-4.7 智能体。',
    contextWindow: CONTEXT_WINDOW,
    maxTokens: MAX_OUTPUT_TOKENS,
  },
  {
    id: 'moe_54',
    name: '智谱清言 MoE',
    assistantId: QINGYAN_DEFAULT_ASSISTANT,
    description: '清言网页版默认智能体（上游模型 moe_54）。',
    contextWindow: CONTEXT_WINDOW,
    maxTokens: MAX_OUTPUT_TOKENS,
  },
  {
    id: 'all-tools-glms-glms-v2',
    name: '清言全能助手',
    assistantId: '67ac6fcb143f8d2fd00d3ce9',
    description: '清言「all-tools」智能体，上游模型 all-tools-glms-glms-v2。',
    contextWindow: CONTEXT_WINDOW,
    maxTokens: MAX_OUTPUT_TOKENS,
  },
];

/**
 * 实测用的固定探针。
 *
 * 要短、要每个模型都能答、答案长度要差不多 —— 否则量到的差异
 * 主要是输出长度差异，而不是模型单价差异。
 */
export const QINGYAN_CREDIT_PROBE = '用一句话介绍你自己。';

/** 等一会儿：余额是异步落账的，读得太早会读到旧值。 */
function delay(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/**
 * 实测一条消息的积分消耗。
 *
 * 上游不给 per-model 倍率（Trae 的 `consumption_rate.rate` 清言没有对应字段），
 * 只能自己量：量一次余额 → 发一条固定探针 → 再量一次余额。
 * 会话用完即删，不留在用户的历史里。
 *
 * @returns {Promise<{credit: number, chars: number}>} credit 是这条消息消耗的积分
 */
export async function measureQingyanCredit({
  credential,
  assistantId,
  endpoint = QINGYAN_CHAT_URL,
  prompt = QINGYAN_CREDIT_PROBE,
  signal,
}) {
  const before = await qingyanCreditBalance(credential, { signal });
  const body = buildQingyanRequestBody({ messages: [{ role: 'user', content: prompt }] }, { assistantId });

  const response = await fetch(endpoint, {
    method: 'POST',
    headers: {
      ...qingyanHeaders(credential),
      accept: 'text/event-stream',
      'X-App-Fr': 'browser_extension',
      'X-Lang': 'zh',
      'X-Request-Id': randomUUID(),
    },
    body: JSON.stringify(body),
    signal,
  });
  if (!response.ok) {
    throw new ChatAdapterError(`清言实测请求返回 ${response.status}`, `HTTP_${response.status}`, response.status);
  }
  const text = await response.text();

  // 每个 logic_id 只记最长的一次：finish 时给的是整段全文快照。
  const lengths = new Map();
  let conversationId = '';
  for (const line of text.split('\n')) {
    if (!line.startsWith('data:')) continue;
    const raw = line.slice(5).trim();
    if (raw === '' || raw === '[DONE]') continue;
    let event;
    try {
      event = JSON.parse(raw);
    } catch {
      continue;
    }
    if (typeof event?.conversation_id === 'string' && event.conversation_id !== '') conversationId = event.conversation_id;
    for (const part of event?.parts ?? []) {
      const key = typeof part?.logic_id === 'string' ? part.logic_id : String(part?.id ?? '');
      let length = 0;
      for (const item of part?.content ?? []) {
        if (typeof item?.text === 'string') length += item.text.length;
        if (typeof item?.think === 'string') length += item.think.length;
      }
      lengths.set(key, Math.max(lengths.get(key) ?? 0, length));
    }
  }
  const chars = [...lengths.values()].reduce((sum, value) => sum + value, 0);

  // 用完即删：只删本轮自己新建的那条会话，id 形状不对就不碰。
  if (CONVERSATION_ID.test(conversationId)) {
    await fetch(`${QINGYAN_BASE}${QINGYAN_PATHS.conversationDelete}`, {
      method: 'POST',
      headers: { ...qingyanHeaders(credential), 'content-type': 'application/json' },
      body: JSON.stringify({ assistant_id: assistantId, conversation_id: conversationId }),
    }).catch(() => {});
  }

  // 余额异步落账：读到变化为止，最多等几轮。
  let after = before;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    await delay(600);
    after = await qingyanCreditBalance(credential, { signal });
    if (after !== before) break;
  }
  const credit = Math.round((before - after) * 100) / 100;
  return { credit: credit > 0 ? credit : 0, chars };
}

/** 按 id 找模型；找不到就退回默认智能体。 */
export function findQingyanModel(id) {
  return QINGYAN_MODELS.find((model) => model.id === id);
}

/* ------------------------------------------------------------------ *
 * 请求体
 * ------------------------------------------------------------------ */

/** 清言的对话标记。与 ChatGLM 官方模板一致：system / user / assistant。 */
const ROLE_MARK = {
  system: '<|system|>',
  user: '<|user|>',
  assistant: '<|assistant|>',
};

/** DSH 的内容块数组 → 纯文本。图片与文件在这一步被丢掉（清言要单独上传文件）。 */
function textOf(message) {
  const blocks = Array.isArray(message?.content) ? message.content : [];
  if (blocks.length === 0) return typeof message?.content === 'string' ? message.content : '';
  return blocks
    .filter((block) => block?.type === 'text')
    .map((block) => block?.text ?? '')
    .join('\n');
}

/**
 * 工具说明：把 DSH 的 tools 数组写进 system 段，并规定输出格式。
 *
 * 清言没有原生 function calling，只能靠提示词约定；所以这段话是这套方案的关键。
 */
export function buildToolPrompt(tools) {
  const list = Array.isArray(tools) ? tools : [];
  if (list.length === 0) return '';
  const described = list
    .map((tool) => {
      const fn = tool?.function ?? tool;
      const name = typeof fn?.name === 'string' ? fn.name : '';
      if (name === '') return '';
      const description = typeof fn?.description === 'string' ? fn.description : '';
      const parameters = fn?.parameters ?? {};
      return `### ${name}\n说明：${description}\n参数：${JSON.stringify(parameters)}`;
    })
    .filter((entry) => entry !== '')
    .join('\n\n');
  if (described === '') return '';
  return [
    '你可以使用下面这些工具：',
    described,
    '',
    '需要调用工具时，你**只**输出一个 JSON 对象，不要输出解释、不要用 Markdown 代码块包裹：',
    '{"tool_calls":[{"name":"工具名","arguments":{"参数名":"参数值"}}]}',
    '一次可以调用多个工具。没有需要调用工具时，就正常回答用户的问题。',
  ].join('\n');
}

/**
 * 把 DSH 的消息列表合并成清言要的**单条** user 消息。
 *
 * 清言的 assistant/stream 接口一次只收一条 user 消息，多轮上下文要自己拼进正文，
 * 角色用 <|user|> / <|assistant|> / <|system|> 标记（与社区实现一致，
 * 见 github.com/ltxlong/HelloGML 的 messagesPrepare）。
 */
export function buildQingyanPrompt(options) {
  const entries = [];
  const systemPrompt = typeof options?.system === 'string' ? options.system.trim() : '';
  const toolPrompt = buildToolPrompt(options?.tools);
  if (systemPrompt !== '' || toolPrompt !== '') {
    entries.push({ role: 'system', text: [systemPrompt, toolPrompt].filter((part) => part !== '').join('\n\n') });
  }

  for (const message of options?.messages ?? []) {
    const role = message?.role;
    const text = textOf(message);
    if (role === 'tool') {
      // 工具结果对清言来说就是上下文，标成 user 最自然。
      const name = typeof message?.name === 'string' ? message.name : '';
      entries.push({ role: 'user', text: `工具 ${name} 的返回结果：\n${text}` });
      continue;
    }
    if (role === 'assistant') {
      entries.push({ role: 'assistant', text });
      continue;
    }
    if (role === 'system' || role === 'developer') {
      entries.push({ role: 'system', text });
      continue;
    }
    entries.push({ role: 'user', text });
  }

  if (entries.length === 0) return '';

  // 只有一条消息时不加标记：清言对纯文本提问的响应最稳。
  if (entries.length === 1) {
    return `${entries[0].text}\n`;
  }

  let prompt = '';
  for (const entry of entries) {
    prompt += `${ROLE_MARK[entry.role]}\n${entry.text}\n`;
  }
  return `${prompt}<|assistant|>\n`;
}

/** 拼出清言要的请求体。 */
export function buildQingyanRequestBody(options, model) {
  const assistantId =
    typeof model?.assistantId === 'string' && model.assistantId !== ''
      ? model.assistantId
      : QINGYAN_DEFAULT_ASSISTANT;
  return {
    assistant_id: assistantId,
    conversation_id: '',
    project_id: '',
    chat_type: 'user_chat',
    messages: [{ role: 'user', content: [{ type: 'text', text: buildQingyanPrompt(options) }] }],
    meta_data: {
      channel: '',
      draft_id: '',
      if_plus_model: true,
      input_question_type: 'xxxx',
      is_networking: true,
      is_test: false,
      platform: 'pc',
      quote_log_id: '',
      cogview: { rm_label_watermark: false },
    },
  };
}

/* ------------------------------------------------------------------ *
 * 工具调用解析
 * ------------------------------------------------------------------ */

/**
 * 从正文里找出包含 `key` 的那个 JSON 对象。
 *
 * 不能直接 JSON.parse 整段正文：模型常常在 JSON 前后带话。
 * 这里从 key 的位置往前找最近的 '{'，再按括号配对（跳过字符串里的括号）截出来。
 */
export function extractJsonObject(text, key) {
  const index = text.indexOf(`"${key}"`);
  if (index === -1) return undefined;
  let start = index;
  while (start > 0 && text[start] !== '{') start -= 1;
  if (text[start] !== '{') return undefined;

  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === '\\') {
      escaped = true;
      continue;
    }
    if (ch === '"') {
      inString = !inString;
      continue;
    }
    if (inString) continue;
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return text.slice(start, i + 1);
    }
  }
  return undefined;
}

/**
 * 解析正文里的工具调用。
 *
 * 闸门只有一条：**工具名必须在本次请求声明的工具里**。
 * 没声明过的名字一律不认 —— 否则模型随口写个 {"tool_calls":[{"name":"rm_rf"}]}
 * 就能让 DSH 去执行一个不存在的工具。
 *
 * @param {string} text 正文
 * @param {Set<string>} declaredNames 本次请求声明的工具名
 * @returns {{calls: Array<{id: string, name: string, arguments: string}>, text: string} | undefined}
 */
export function parseQingyanToolCalls(text, declaredNames) {
  if (typeof text !== 'string' || text.trim() === '') return undefined;
  const json = extractJsonObject(text, 'tool_calls');
  if (json === undefined) return undefined;

  let parsed;
  try {
    parsed = JSON.parse(json);
  } catch {
    return undefined;
  }
  const raw = Array.isArray(parsed?.tool_calls) ? parsed.tool_calls : [];
  if (raw.length === 0) return undefined;

  const calls = [];
  for (const item of raw) {
    const name =
      typeof item?.name === 'string'
        ? item.name
        : typeof item?.function?.name === 'string'
          ? item.function.name
          : '';
    if (name === '' || !declaredNames.has(name)) continue;
    const args = item?.arguments ?? item?.function?.arguments ?? {};
    calls.push({
      id: `call_${randomUUID().replace(/-/g, '').slice(0, 12)}_${calls.length}`,
      name,
      arguments: typeof args === 'string' ? args : JSON.stringify(args ?? {}),
    });
  }
  if (calls.length === 0) return undefined;

  return { calls, text: text.replace(json, '').trim() };
}

/* ------------------------------------------------------------------ *
 * 流式翻译
 * ------------------------------------------------------------------ */

/**
 * 吸收一段正文，返回**应当发出去的新增部分**。
 *
 * 两种输入形状（实测结论）：
 * - 普通事件：增量分片，直接追加。
 * - part.status === 'finish'：该段的全文快照，只补还没发出去的后缀。
 *
 * 另有一条兜底：万一上游把普通事件也改成累积推送（incoming 以 current 开头且更长），
 * 就按累积处理，只发后缀。两条规则都不会重复发同一段字。
 */
export function absorbText(slot, field, incoming, final) {
  if (typeof incoming !== 'string' || incoming === '') return '';
  const current = typeof slot[field] === 'string' ? slot[field] : '';

  if (final) {
    if (incoming.length <= current.length) return '';
    const suffix = incoming.slice(current.length);
    slot[field] = incoming;
    return suffix;
  }

  if (current !== '' && incoming.length > current.length && incoming.startsWith(current)) {
    const suffix = incoming.slice(current.length);
    slot[field] = incoming;
    return suffix;
  }

  slot[field] = current + incoming;
  return incoming;
}

/** 清言专用适配器：覆盖 stream()，其余能力（目录、错误归一化）沿用基类。 */
class QingyanChatAdapter extends BaseChatAdapter {
  async *stream(options) {
    const state = createStreamState();
    const signal = options?.signal;

    if (signal?.aborted === true) {
      state.aborted = true;
      yield* finishChunks(state);
      return;
    }

    /** 每个 logic_id 一份累计文本，用来把增量分片拼成完整段。 */
    const slots = new Map();
    const declaredNames = new Set(
      (options?.tools ?? [])
        .map((tool) => tool?.function?.name ?? tool?.name)
        .filter((name) => typeof name === 'string' && name !== ''),
    );
    const gate = gateFromOptions(options ?? {});

    /** 声明了工具时，正文先攒着，确认不是工具调用再放出来。 */
    let pending = '';
    let flushed = false;
    let looksLikeToolCall = false;

    let conversationId = '';
    let assistantId = QINGYAN_DEFAULT_ASSISTANT;

    try {
      const endpoint = this.options.endpoint();
      if (typeof endpoint !== 'string' || endpoint === '') {
        throw new ChatAdapterError('智谱清言未配置对话地址', 'NO_ENDPOINT');
      }

      const models = await this.options.listModels();
      const model = findQingyanModel(options?.model) ?? { id: options?.model, assistantId: QINGYAN_DEFAULT_ASSISTANT };
      assistantId = model.assistantId ?? QINGYAN_DEFAULT_ASSISTANT;
      const body = this.options.requestBody(options, model);
      this.options.validate?.(body);

      const customHeaders = await this.options.headers(options?.model);
      const has = (name) => Object.keys(customHeaders).some((key) => key.toLowerCase() === name);
      const headers = {
        ...(has('accept') ? {} : { accept: 'text/event-stream' }),
        ...(has('content-type') ? {} : { 'content-type': 'application/json' }),
        ...customHeaders,
      };

      const response = await this.post(endpoint, headers, body, signal);
      const contentType = response.headers.get('content-type') ?? '';
      if (!contentType.includes('text/event-stream')) {
        const text = await response.text().catch(() => '');
        throw new ChatAdapterError(
          `智谱清言返回 ${response.status}: ${text.slice(0, 200) || response.statusText}`,
          `HTTP_${response.status}`,
          response.status,
        );
      }

      const reader = response.body?.getReader();
      if (reader === undefined) throw new ChatAdapterError('智谱清言响应没有响应体', 'EMPTY_BODY');

      try {
        for await (const event of decodeSse(chunksOf(reader))) {
          if (event.done === true) break;
          const payload = safeJson(event.data);
          if (payload === null) continue;
          if (typeof payload.conversation_id === 'string' && payload.conversation_id !== '') {
            conversationId = payload.conversation_id;
          }
          if (payload.status === 'intervene') {
            const detail = typeof payload.last_error?.intervene_text === 'string' ? payload.last_error.intervene_text : '';
            throw new ChatAdapterError(`内容被清言合规策略拦截${detail === '' ? '' : `：${detail}`}`, 'CONTENT_BLOCKED');
          }

          for (const part of Array.isArray(payload.parts) ? payload.parts : []) {
            const key = typeof part?.logic_id === 'string' && part.logic_id !== '' ? part.logic_id : `part-${slots.size}`;
            const slot = slots.get(key) ?? { think: '', text: '' };
            slots.set(key, slot);
            const final = part?.status === 'finish';

            for (const item of Array.isArray(part?.content) ? part.content : []) {
              if (item?.type === 'think') {
                const delta = absorbText(slot, 'think', String(item?.think ?? ''), final);
                if (delta === '') continue;
                for (const chunk of translateChunk({ choices: [{ index: 0, delta: { reasoning_content: delta } }] }, state)) {
                  yield chunk;
                }
                continue;
              }
              if (item?.type !== 'text') continue;

              const delta = absorbText(slot, 'text', String(item?.text ?? ''), final);
              if (delta === '') continue;

              if (declaredNames.size === 0) {
                for (const chunk of translateChunk({ choices: [{ index: 0, delta: { content: delta } }] }, state)) {
                  yield chunk;
                }
                continue;
              }

              // 声明了工具：正文先攒着。
              if (flushed) {
                for (const chunk of translateChunk({ choices: [{ index: 0, delta: { content: delta } }] }, state)) {
                  yield chunk;
                }
                continue;
              }
              pending += delta;
              const head = pending.trimStart();
              if (!head.startsWith('{')) {
                // 不是 JSON 开头：肯定是正文，直接放行。
                for (const chunk of translateChunk({ choices: [{ index: 0, delta: { content: pending } }] }, state)) {
                  yield chunk;
                }
                pending = '';
                flushed = true;
              } else if (pending.includes('"tool_calls"')) {
                looksLikeToolCall = true;
              } else if (pending.length >= 1024) {
                // JSON 开头但一直不像工具调用：放行，别让用户干等。
                for (const chunk of translateChunk({ choices: [{ index: 0, delta: { content: pending } }] }, state)) {
                  yield chunk;
                }
                pending = '';
                flushed = true;
              }
            }
          }
        }
      } finally {
        reader.releaseLock?.();
      }

      // 收尾：攒着的正文要么是工具调用，要么是普通文本。
      if (pending !== '') {
        const parsed = looksLikeToolCall ? parseQingyanToolCalls(pending, declaredNames) : undefined;
        if (parsed === undefined) {
          for (const chunk of translateChunk({ choices: [{ index: 0, delta: { content: pending } }] }, state)) {
            yield chunk;
          }
        } else {
          if (parsed.text !== '') {
            for (const chunk of translateChunk({ choices: [{ index: 0, delta: { content: parsed.text } }] }, state)) {
              yield chunk;
            }
          }
          const toolCalls = parsed.calls.map((call, index) => ({
            index,
            id: call.id,
            type: 'function',
            function: { name: call.name, arguments: call.arguments },
          }));
          for (const chunk of translateChunk(
            { choices: [{ index: 0, delta: { tool_calls: toolCalls }, finish_reason: 'tool_calls' }] },
            state,
          )) {
            yield chunk;
          }
        }
        pending = '';
      }
    } catch (error) {
      if (signal?.aborted === true) state.aborted = true;
      else state.failure = toFailure(error);
    }

    yield* finishChunks(state, gate);

    if (this.options.cleanupConversations === true && CONVERSATION_ID.test(conversationId)) {
      await this.options.deleteConversation?.(conversationId, assistantId).catch(() => {});
    }
  }
}

/** SSE 字节流 → 异步迭代器。 */
async function* chunksOf(reader) {
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return;
    if (value !== undefined) yield value;
  }
}

function safeJson(text) {
  try {
    const parsed = JSON.parse(text);
    return parsed !== null && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * 创建清言的 provider。
 *
 * @param {object} options
 * @param {() => Promise<object|undefined>} options.credentialOf 取清言登录态
 * @param {() => string} [options.endpointOf] 面板里覆盖的对话地址
 * @param {(conversationId: string) => Promise<void>} [options.deleteConversation] 清理测试会话
 * @param {boolean} [options.cleanupConversations] 是否在每轮结束后删掉清言侧的会话
 */
export function createQingyanChatProvider(options = {}) {
  const credentialOf = options.credentialOf;

  const credential = async () => {
    const resolved = await credentialOf();
    if (resolved === undefined) throw new ChatAdapterError('智谱清言未配置登录态', 'NO_CREDENTIAL');
    return resolved;
  };

  const adapter = new QingyanChatAdapter({
    provider: 'mst-qingyan',
    displayName: '智谱清言',
    endpoint: () => {
      const custom = typeof options.endpointOf === 'function' ? options.endpointOf() : '';
      return typeof custom === 'string' && custom.trim() !== '' ? custom.trim() : QINGYAN_CHAT_URL;
    },
    headers: async () => ({
      ...qingyanHeaders(await credential()),
      accept: 'text/event-stream',
      'X-App-Fr': 'browser_extension',
      'X-Lang': 'zh',
      'X-Request-Id': randomUUID(),
    }),
    listModels: async () => {
      // 有实测数据就在模型名后面标出积分消耗（Trae 那边是上游给的倍率，
      // 清言没有这个字段，所以这里用实测值；没有数据就不标，不编）。
      const labels = (await options.creditLabels?.()) ?? {};
      return QINGYAN_MODELS.map((model) => {
        const label = labels[model.id];
        const name = typeof label === 'string' && label !== '' ? `${model.name} · ${label}` : model.name;
        return { ...model, name };
      });
    },
    requestBody: (request_, model) => buildQingyanRequestBody(request_, model),
    validate: () => {},
    streamIdleTimeoutMs: 180_000,
    cleanupConversations: options.cleanupConversations !== false,
    deleteConversation:
      options.deleteConversation ??
      (async (conversationId, assistantId) => {
        // 只删本轮自己新建的那条会话：id 形状不对就放弃，不碰用户的历史。
        if (!CONVERSATION_ID.test(conversationId)) return;
        await fetch(`${QINGYAN_BASE}${QINGYAN_PATHS.conversationDelete}`, {
          method: 'POST',
          headers: { ...qingyanHeaders(await credential()), 'content-type': 'application/json' },
          body: JSON.stringify({ assistant_id: assistantId, conversation_id: conversationId }),
        }).catch(() => {});
      }),
  });

  return adapter;
}
