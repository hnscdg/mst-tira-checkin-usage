/**
 * WorkBuddy 对话链路探针（真实上游，只读诊断）。
 *
 * 目的：弄清「问一句、一串代码就截断」到底是哪种失败：
 *   - 上游 400（schema / tool_choice / 会话身份被拒）
 *   - 上游 200 但流里出错 / finish_reason 异常
 *   - 正文里的工具标记（需要恢复的那条路径）
 *
 * A/B 两个变体：
 *   A = 本插件现在发出的形状（只有 x-conversation-id）
 *   B = dsh-connect-workbuddy 的形状（会话身份三元组 + 归一化后的 tool_choice）
 * 两个变体都带工具声明（一个普通 schema + 一个 gateway 易拒的 tuple schema）。
 *
 * 用法：node scripts/probe-workbuddy-chat.mjs [modelId]
 * 不带参数时用 /v3/config 的第一个模型。每次运行发 2 个请求。
 */

import { workBuddyHeaders, resolveWorkBuddyVaultCredential } from '../lib/platforms/workbuddy.mjs';

const CHAT = 'https://copilot.tencent.com';
const MODELS_PATH = '/v3/config';
const CHAT_PATH = '/v2/chat/completions';

function uuid() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/gu, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
}

/** dsh-connect-workbuddy 的会话身份三元组（issue #66）。 */
function conversationTripleHeaders() {
  const requestId = uuid();
  const messageId = uuid();
  return {
    'X-Conversation-ID': uuid(),
    'X-Conversation-Request-ID': requestId,
    'X-Root-Request-ID': requestId,
    'X-Conversation-Message-ID': messageId,
  };
}

/** gateway 易拒的 schema 形状（issue #253：tuple items / boolean exclusiveMinimum）。 */
const TRICKY_TOOL = {
  type: 'function',
  function: {
    name: 'list_dir',
    description: '列出目录内容',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '目录路径' },
        items: {
          type: 'array',
          items: [{ type: 'string' }],
          description: 'tuple 形态的 items（上游 11129 实测会拒）',
        },
      },
      required: ['path'],
    },
  },
};
const SIMPLE_TOOL = {
  type: 'function',
  function: {
    name: 'get_weather',
    description: '查询城市天气',
    parameters: { type: 'object', properties: { city: { type: 'string' } }, required: ['city'] },
  },
};

async function main() {
  const credential = await resolveWorkBuddyVaultCredential();
  if (credential === undefined) {
    console.log('读不到 WorkBuddy 登录态（~/.dsh/workbuddy-vault），探针退出');
    process.exit(1);
  }
  const headersOf = async (extraHeaders) => workBuddyHeaders({ token: credential.token, extra: credential.extra ?? {} });
  const sessionHeaders = { 'x-conversation-id': uuid() };

  // 目录：取模型 id（默认第一个）。
  const catalogResponse = await fetch(`${CHAT}${MODELS_PATH}`, {
    method: 'GET',
    headers: { ...(await headersOf()), accept: 'application/json' },
    signal: AbortSignal.timeout(15000),
  });
  const catalogPayload = await catalogResponse.json();
  const rawModels = Array.isArray(catalogPayload?.data?.models) ? catalogPayload.data.models : [];
  const models = rawModels.map((row) => row?.id ?? row?.model).filter(Boolean);
  const model = process.argv[2] ?? models[0] ?? 'deepseek-v4.1-flash';
  console.log(`模型：${model}（目录共 ${models.length} 个）`);

  const body = {
    stream: true,
    model,
    max_tokens: 300,
    messages: [
      { role: 'system', content: 'You are a helpful assistant.' },
      { role: 'user', content: '用 get_weather 工具查一下北京的天气。' },
    ],
    tools: [SIMPLE_TOOL, TRICKY_TOOL],
    tool_choice: 'auto',
  };

  for (const [name, extraHeaders] of [
    ['A 本插件现状（仅 x-conversation-id）', { ...sessionHeaders }],
    ['B dsh-connect-workbuddy 形状（三元组）', { ...sessionHeaders, ...conversationTripleHeaders() }],
  ]) {
    console.log(`\n===== 变体 ${name} =====`);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 60000);
    let response;
    try {
      response = await fetch(`${CHAT}${CHAT_PATH}`, {
        method: 'POST',
        headers: { ...(await headersOf()), ...extraHeaders, accept: 'text/event-stream' },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
    } catch (error) {
      console.log(`  请求失败：${error?.message ?? error}`);
      clearTimeout(timer);
      continue;
    }
    clearTimeout(timer);
    console.log(`  HTTP ${response.status} ${response.statusText} | content-type: ${response.headers.get('content-type') ?? '?'}`);
    if (!response.ok) {
      const text = await response.text().catch(() => '');
      console.log(`  失败体：${text.slice(0, 400)}`);
      continue;
    }
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let sawToolCall = false;
    let sawMarkup = false;
    let finishReason = '';
    let usageSeen = false;
    let dataLines = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let idx;
        while ((idx = buffer.indexOf('\n\n')) >= 0) {
          const raw = buffer.slice(0, idx);
          buffer = buffer.slice(idx + 2);
          for (const line of raw.split('\n')) {
            if (!line.startsWith('data:')) continue;
            const data = line.slice(5).trim();
            if (data === '[DONE]') continue;
            dataLines += 1;
            let payload;
            try { payload = JSON.parse(data); } catch { continue; }
            const delta = payload?.choices?.[0]?.delta ?? {};
            if (typeof delta.content === 'string' && delta.content !== '') {
              if (/<tool_calls?:|<tool_call|<invoke\s/i.test(delta.content)) sawMarkup = true;
              process.stdout.write(`  正文 ${JSON.stringify(delta.content.slice(0, 60))}\n`);
            }
            if (Array.isArray(delta.tool_calls) && delta.tool_calls.length > 0) {
              sawToolCall = true;
              process.stdout.write(`  工具调用 ${JSON.stringify(delta.tool_calls[0]?.function?.name ?? delta.tool_calls[0]?.name)}\n`);
            }
            if (payload?.choices?.[0]?.finish_reason) finishReason = payload.choices[0].finish_reason;
            if (payload?.usage) usageSeen = true;
          }
        }
      }
    } finally {
      reader.releaseLock?.();
    }
    console.log(`  data 行数 ${dataLines} | finish_reason: ${finishReason || '(无)'}`);
    console.log(`  结构化工具调用: ${sawToolCall ? '有' : '无'} | 正文里的标记: ${sawMarkup ? '有' : '无'} | usage: ${usageSeen ? '有' : '无'}`);
  }
}

main().catch((error) => {
  console.log(`探针异常：${error?.stack ?? error}`);
  process.exit(1);
});
