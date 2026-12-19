/**
 * WorkBuddy 原生模型适配器：直接走 copilot.tencent.com 的私有协议。
 * 凭据来自本机 WorkBuddy 登录态（本插件自己的 vault 读取），不依赖别的插件。
 */

import { randomUUID } from 'node:crypto';

import { BaseChatAdapter, ChatAdapterError, toOpenAiMessages } from './base-chat.mjs';
import { workBuddyHeaders } from '../platforms/workbuddy.mjs';
import { neutralizeChannelGate, isChannelGateError } from './workbuddy-channel.mjs';

const CHAT_BASE = 'https://copilot.tencent.com';
const CHAT_PATH = '/v2/chat/completions';
const MODELS_PATH = '/v3/config';

async function headersFor(credential, accept) {
  return {
    ...await workBuddyHeaders(credential),
    'x-conversation-id': randomUUID(),
    Accept: accept,
  };
}

/**
 * 请求体规范化：DSH 的 content block（含 reasoning/image/tool-call）必须先转成
 * OpenAI 形状，否则上游回 11101 "unsupported content type: reasoning"。
 * 与 dsh-connect-workbuddy 的 prepareChatBody 同方向：developer→system、
 * 补 system 头、reasoning_content 镜像到 reasoning（网关实际消费的字段）。
 */
function prepareBody(options) {
  const messages = toOpenAiMessages(options);
  for (const message of messages) {
    if (message.role === 'assistant' && typeof message.reasoning_content === 'string' && message.reasoning === undefined) {
      message.reasoning = message.reasoning_content;
    }
  }
  const body = {
    stream: true,
    model: options.model,
    messages,
  };
  neutralizeChannelGate(body);
  if (Number.isFinite(options.temperature)) body.temperature = options.temperature;
  if (Number.isFinite(options.maxTokens)) body.max_tokens = options.maxTokens;
  if (Array.isArray(options.tools) && options.tools.length > 0) {
    // DSH 的 tools 是扁平 ToolDefinition 形状（{name, description, parameters}），
    // 上游要 OpenAI 形状。必须重映射：实测原样透传时网关虽回 200，但模型行为
    // 退化（狂发工具调用、0 正文、finish=length），表现为「一个请求就截断」。
    // 与 declarative / teleagent / trae 适配器同一口径。
    body.tools = options.tools.map((tool) => ({
      type: 'function',
      function: {
        name: tool.name,
        description: tool.description,
        parameters: tool.parameters,
      },
    }));
    body.tool_choice = options.toolChoice ?? 'auto';
  }
  return body;
}

/** /v3/config 的 models + agents[cli].models → DSH 模型目录。 */
async function listWorkBuddyModels(credential, signal) {
  const response = await fetch(`${CHAT_BASE}${MODELS_PATH}`, {
    method: 'GET',
    headers: await headersFor(credential, 'application/json'),
    signal,
  });
  if (!response.ok) throw new ChatAdapterError(`WorkBuddy 模型目录返回 ${response.status}`, `HTTP_${response.status}`);
  const payload = await response.json();
  const data = payload?.data ?? payload;
  const envelope = data?.agent ?? data;
  const rawModels = Array.isArray(envelope?.models) ? envelope.models : Array.isArray(data?.models) ? data.models : [];
  const byId = new Map();
  for (const row of rawModels) {
    const id = typeof row?.id === 'string' ? row.id : typeof row?.model === 'string' ? row.model : '';
    if (id === '') continue;
    // 上游 credits 形如 "x0.79 credits" / "x0.05"；无倍率就不显示。
    let creditMultiplier;
    if (typeof row?.credits === 'string') {
      const match = /x\s*([0-9]*\.?[0-9]+)/iu.exec(row.credits);
      const parsed = match === null ? undefined : Number(match[1]);
      if (Number.isFinite(parsed) && parsed >= 0) creditMultiplier = parsed;
    }
    // 上游 contextWindow 可能是数字，也可能是 {defaultLength, supportedLengths:[...]}。
    const cw = row?.contextWindow ?? row?.context_window;
    const contextWindow = typeof cw === 'number' && Number.isFinite(cw)
      ? cw
      : Array.isArray(cw?.supportedLengths) && cw.supportedLengths.length > 0
        ? Math.max(...cw.supportedLengths.filter((n) => Number.isFinite(n)))
        : Number.isFinite(cw?.defaultLength) ? cw.defaultLength : row?.maxInputTokens ?? undefined;
    byId.set(id, {
      id,
      name: typeof row?.name === 'string' && row.name !== '' ? row.name : id,
      contextWindow,
      maxTokens: row?.max_tokens ?? row?.maxTokens ?? row?.maxOutputTokens ?? undefined,
      ...creditMultiplier === undefined ? {} : { creditMultiplier },
    });
  }
  const agents = Array.isArray(envelope?.agents) ? envelope.agents : Array.isArray(data?.agents) ? data.agents : [];
  const cli = agents.find((agent) => agent?.name === 'cli' && Array.isArray(agent.models));
  if (cli !== undefined) {
    const ordered = cli.models
      .filter((id) => typeof id === 'string' && byId.has(id))
      .map((id) => byId.get(id));
    if (ordered.length > 0) return ordered;
  }
  return [...byId.values()];
}

export function createWorkBuddyChatProvider(options = {}) {
  const credentialOf = options.credentialOf;
  let modelCache;

  const credential = async () => {
    const resolved = await credentialOf();
    if (resolved === undefined) throw new ChatAdapterError('WorkBuddy 未配置本机登录态', 'NO_CREDENTIAL');
    return resolved;
  };

  return new BaseChatAdapter({
    provider: 'mst-workbuddy',
    displayName: 'WorkBuddy',
    endpoint: () => `${CHAT_BASE}${CHAT_PATH}`,
    headers: async () => headersFor(await credential(), 'text/event-stream'),
    listModels: async (signal) => {
      if (modelCache !== undefined) return modelCache;
      modelCache = await listWorkBuddyModels(await credential(), signal);
      return modelCache;
    },
    requestBody: (request_, model) => prepareBody({ ...request_, model: model.id }),
    onHttpError: async ({ status, text, url, headers, body, signal }) => {
      if (status !== 400) return undefined;
      let payload;
      try { payload = JSON.parse(text); } catch { return undefined; }
      if (!isChannelGateError(payload)) return undefined;
      // 11128 channel gate：给每条 system/assistant 都加中性头，重试一次。
      const retryBody = neutralizeChannelGate(structuredClone(body), true);
      const response = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(retryBody),
        signal,
      });
      if (!response.ok) {
        const detail = await response.text().catch(() => '');
        throw new ChatAdapterError(`WorkBuddy channel-gate 重试仍失败 ${response.status}: ${String(detail).slice(0, 200)}`, `HTTP_${response.status}`, response.status);
      }
      return response;
    },
    validate: () => {},
    streamIdleTimeoutMs: 120_000,
  });
}
