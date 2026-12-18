/**
 * TeleAgent 模型适配器：直接走云网关的私有协议，不回环、不依赖别的插件。
 *
 * - 凭据：TeleAgent 登录态（`<tenant>:<JWT>`）+ 本机设备标识
 * - 端点：`https://agent.teleai.com.cn/superCowork/sapi/api/v1/chat/completions`
 * - 鉴权：v1 两轮 HMAC 签名（见 platforms/teleagent.mjs）
 * - 响应：OpenAI 兼容 SSE
 *
 * ⚠️ 签名覆盖的是**实际发出的请求体字节**，所以请求体只能序列化一次：
 * 这里让 `post()` 在发送前用同一份 `JSON.stringify(body)` 结果去算签名。
 */

import { BaseChatAdapter, ChatAdapterError, toOpenAiMessages } from './base-chat.mjs';
import {
  TELEAGENT_INFER_URL,
  TELEAGENT_MODELS,
  buildTeleagentInferHeaders,
  ensureTeleagentIdentity,
} from '../platforms/teleagent.mjs';

/**
 * 会签名请求体的适配器基类。
 *
 * 基类的 `post()` 负责重试、超时与错误归一化；这里只在它前面补一层签名头。
 */
class SignedChatAdapter extends BaseChatAdapter {
  async post(url, headers, body, signal) {
    const signed = await this.options.signHeaders?.(body, url);
    return super.post(url, signed === undefined ? headers : { ...headers, ...signed }, body, signal);
  }
}

/**
 * @param {{credentialOf: () => Promise<object|undefined>, endpointOf?: () => string}} options
 */
export function createTeleagentChatProvider(options = {}) {
  const credentialOf = options.credentialOf;
  const endpointOf = options.endpointOf;

  const credential = async () => {
    const resolved = await credentialOf();
    if (resolved === undefined) {
      throw new ChatAdapterError('TeleAgent 未配置登录态，请在插件面板里点「登录」', 'NO_CREDENTIAL');
    }
    return resolved;
  };

  return new SignedChatAdapter({
    provider: 'mst-teleagent',
    displayName: 'TeleAgent',
    endpoint: () => {
      const custom = typeof endpointOf === 'function' ? endpointOf() : '';
      return typeof custom === 'string' && custom.trim() !== '' ? custom.trim() : TELEAGENT_INFER_URL;
    },
    headers: async () => ({}),
    listModels: async () => TELEAGENT_MODELS.map((model) => ({ ...model })),
    requestBody: (request_, model) => {
      const body = {
        model: model.id,
        messages: toOpenAiMessages(request_),
        stream: true,
      };
      if (Number.isFinite(request_.temperature)) body.temperature = request_.temperature;
      if (Number.isFinite(request_.maxTokens)) body.max_tokens = request_.maxTokens;
      if (Array.isArray(request_.stop) && request_.stop.length > 0) body.stop = request_.stop;
      if (Array.isArray(request_.tools) && request_.tools.length > 0) {
        body.tools = request_.tools.map((tool) => ({
          type: 'function',
          function: { name: tool.name, description: tool.description, parameters: tool.parameters },
        }));
        body.tool_choice = 'auto';
      }
      return body;
    },
    signHeaders: async (body, url) => {
      const resolved = await credential();
      const extra = resolved.extra ?? {};
      // 凭据里没带设备标识时（兜底提取出来的令牌），现取本机身份补上。
      const identity = (extra.installId ?? '') === '' ? await ensureTeleagentIdentity() : undefined;
      const signPath = new URL(url).pathname;
      return buildTeleagentInferHeaders({
        credential: {
          token: resolved.token,
          installId: extra.installId ?? identity?.installId ?? '',
          deviceId: extra.deviceId ?? identity?.deviceId ?? '',
        },
        body: JSON.stringify(body),
        method: 'POST',
        signPath,
      });
    },
    validate: () => {},
    retryPolicy: { initialDelayMs: 3000, maxDelayMs: 30_000, maxRetries: 3 },
    streamIdleTimeoutMs: 120_000,
  });
}
