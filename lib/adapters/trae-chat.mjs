/**
 * Trae 原生模型适配器：直接走它的私有 SOLO 协议，不回环、不依赖别的插件。
 *
 * - 凭据：从本机 Trae 客户端 storage.json 解密出的登录态
 * - 端点：`https://trae-api-cn.mchost.guru/api/agent/v3/llm_utils_chat`
 * - 请求体：`prepareSoloBody` 同形（messages 内容块化、function/config_name、session_id）
 * - 响应：Trae 自定义命名 SSE（metadata / output / token_usage / done）→ OpenAI chunk
 *
 * 密钥与身份只从磁盘读取，不写进插件文件。
 */

import { createDecipheriv, createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

import { BaseChatAdapter, ChatAdapterError } from './base-chat.mjs';

const SALT_A = Uint8Array.from([82,9,106,213,48,54,165,56,191,64,163,158,129,243,215,251,124,227,57,130,155,47,255,135,52,142,67,68,196,222,233,203,84,123,148,50,166,194,35,61,238,76,149,11,66,250,195,78,8,46,161,102,40,217,36,178,118,91,162,73,109,139,209,37]);
const SALT_B = Uint8Array.from([31,221,168,51,136,7,199,49,177,18,16,89,39,128,236,95,96,81,127,169,25,181,74,13,45,229,122,159,147,201,156,239,160,224,59,77,174,42,245,176,200,235,187,60,131,83,153,97,23,43,4,126,186,119,214,38,225,105,20,99,85,33,12,125]);
const SALT_C = Uint8Array.from([191,192,216,250,122,246,220,97,31,254,98,27,8,72,71,176,135,99,96,18,127,101,203,104,211,102,191,125,37,72,150,156,51,229,121,35,17,153,141,177,110,131,150,128,172,255,254,6,18,140,55,62,236,249,135,64,135,12,117,4,89,149,168,209]);
const SALT_D = Uint8Array.from([246,204,26,232,232,70,129,109,223,146,169,242,23,241,105,145,50,196,165,42,254,120,3,54,244,207,209,85,53,6,138,106,175,148,31,204,186,186,165,182,87,142,49,10,39,110,26,154,86,56,173,125,18,64,198,225,99,99,83,82,191,134,76,170]);
const AUTH_KEY = 'iCubeAuthInfo://icube.cloudide';
const CHAT_BASE = 'https://trae-api-cn.mchost.guru';
const CHAT_PATH = '/api/agent/v3/llm_utils_chat';
const MODELS_PATH = '/api/ide/v1/get_detail_param';
export const TRAE_DEFAULT_FUNCTION = 'solo_work_lite';
const DEFAULT_FUNCTION = TRAE_DEFAULT_FUNCTION;
// 通道顺序与默认 function 对齐 dsh-connect-trae 4.19.21：它的
// `TRAE_CHANNEL_PRIORITY.cn` 是 solo_work_remote → solo_work_lite →
// solo_agent_remote → chat_v3 → solo_coder，默认聊天 function 取
// `TRAE_SOLO_FUNCTION = 'solo_work_lite'`。顺序只决定「同名模型引用哪条通道」，
// 不影响限流：13 个 function 在本账号下是同一个 4011（见 README 的实证小节）。
const DIRECTORY_FUNCTIONS = ['solo_work_remote', 'solo_work_lite', 'solo_agent_remote', 'chat_v3', 'solo_coder'];
// 3004 / 4011 / 4017 是上游限流。重试不会更快恢复：间隔 20 秒复测仍是 4011，
// 且换 function 也一样，所以插件不自动重试。
const RATE_LIMIT_CODES = new Set([3004, 4011, 4017]);
const APP_ID = '6eefa01c-1036-4c7e-9ca5-d891f63bfcd8';
const VERSION_CODE_FALLBACK = '20260716';
const normalizeVersionCode = (value) => (typeof value === 'string' && /^\d+$/.test(value.trim()) ? value.trim() : VERSION_CODE_FALLBACK);

const xor = (a, b) => Uint8Array.from(a.map((value, index) => value ^ b[index]));

function decryptValue(encoded) {
  const buffer = Buffer.from(encoded, 'base64');
  if (buffer.length <= 102) throw new Error('Trae 登录态密文过短');
  const header = buffer.subarray(0, 6);
  const privateType = header[0] === 18 && header[1] === 57 && header[2] === 32 && header[3] === 32 && header[4] === 2 && header[5] === 3;
  const random = buffer.subarray(6, 38);
  const encrypted = buffer.subarray(38);
  const salt = privateType ? xor(SALT_C, SALT_D) : xor(SALT_A, SALT_B);
  const first = createHash('sha512').update(random).digest();
  const derived = createHash('sha512').update(Buffer.concat([first, Buffer.from(salt)])).digest();
  const decipher = createDecipheriv('aes-128-cbc', derived.subarray(0, 16), derived.subarray(16, 32));
  const plain = Buffer.concat([decipher.update(encrypted), decipher.final()]);
  if (!plain.subarray(0, 64).equals(createHash('sha512').update(plain.subarray(64)).digest())) throw new Error('Trae 登录态校验失败');
  return JSON.parse(plain.subarray(64).toString('utf8'));
}

async function readText(path) {
  try { return await readFile(path, 'utf8'); } catch { return undefined; }
}

/** 本机 Trae CN 登录态 + 身份；只读，不落盘。 */
export async function resolveTraeLocal() {
  const appData = process.env.APPDATA ?? join(homedir(), 'AppData', 'Roaming');
  const paths = ['Trae CN', 'TRAE SOLO CN', 'Trae'].map((name) => join(appData, name, 'User', 'globalStorage', 'storage.json'));
  for (const storagePath of paths) {
    const text = await readText(storagePath);
    if (text === undefined) continue;
    let storage;
    try { storage = JSON.parse(text); } catch { continue; }
    const encoded = storage[AUTH_KEY];
    if (typeof encoded !== 'string') continue;
    let auth;
    try { auth = decryptValue(encoded); } catch { continue; }
    const token = typeof auth.token === 'string' ? auth.token : '';
    if (token === '') continue;
    const machineId = storage['telemetry.machineId'] ?? '';
    const deviceId = storage['telemetry.devDeviceId'] ?? '';
    const buildVersion = storage['iCubeLastVersion'] ?? '2.3.118016';
    return {
      token,
      source: 'local',
      extra: {
        accessToken: token,
        userId: typeof auth.userId === 'string' ? auth.userId : '',
        machineId,
        deviceId,
        buildVersion,
        appVersion: buildVersion,
        host: typeof auth.host === 'string' ? auth.host : 'https://api.trae.cn',
        storagePath,
      },
    };
  }
  return undefined;
}

/** Trae 私有请求头，对齐官方客户端实测形状。 */
function traeHeaders(credential, accept) {
  const extra = credential.extra ?? {};
  const requestId = randomUUID();
  const traceId = requestId.replaceAll('-', '').slice(0, 32);
  return {
    Authorization: `Cloud-IDE-JWT ${credential.token}`,
    'X-Ide-Token': credential.token,
    'X-Cloudide-Token': credential.token,
    'x-plugin-channel': 'icube-ai',
    'User-Agent': `Trae/${extra.appVersion ?? 'unknown'}`,
    'x-app-id': APP_ID,
    'x-machine-id': extra.machineId ?? '',
    'x-device-id': extra.deviceId ?? '',
    'x-device-type': 'windows',
    'x-app-version': extra.appVersion ?? '',
    'x-ide-version': extra.appVersion ?? '',
    'x-app-version-code': normalizeVersionCode(extra.buildVersion),
    'x-ide-version-code': normalizeVersionCode(extra.buildVersion),
    'x-ide-version-type': 'stable',
    'x-uid': extra.userId ?? '',
    'x-request-id': requestId,
    'x-trae-request-id': requestId,
    'x-custom-trace-id': traceId,
    'x-flow-traceparent': `04-${traceId}-${traceId.slice(0, 16)}-01`,
    'request-traffic-type': 'prod',
    'Content-Type': 'application/json',
    Accept: accept,
  };
}

/** 把 OpenAI 形态请求转成 Trae SOLO 请求体。 */
function prepareSoloBody(options, modelId, functionName = DEFAULT_FUNCTION) {
  const messages = Array.isArray(options.messages) ? options.messages.map((message) => {
    const next = { ...message };
    if (next.role === 'developer') next.role = 'system';
    if (typeof next.content === 'string') next.content = [{ type: 'text', text: next.content }];
    if (Array.isArray(next.tool_calls)) {
      next.tool_calls = next.tool_calls.map((call) => {
        const record = { ...call };
        if (record.function !== undefined) {
          record.function_call = record.function;
          delete record.function;
        }
        return record;
      });
    }
    return next;
  }) : [];
  const tools = Array.isArray(options.tools) ? options.tools.map((tool) => {
    const record = { ...tool };
    const fn = record.function;
    if (fn !== undefined && typeof fn === 'object' && fn !== null && typeof fn.parameters === 'object') {
      record.function = { ...fn, parameters: JSON.stringify(fn.parameters) };
    }
    return record;
  }) : [];
  return {
    messages,
    model: modelId,
    config_name: modelId,
    function: functionName,
    stream: true,
    session_id: randomUUID(),
    ...tools.length > 0 ? { tools } : {},
  };
}

/**
 * upstream error 事件 → 可读错误。
 *
 * 4011/3004/4017 是限流，但**不能**再归成 HTTP_429：DSH 会按 429 自动退避重试，
 * 而 Trae 的限流窗口按分钟计，重试只会把提示拖成「一直重试中」。
 * 1005 是套餐限制（extra 里带 plan），也不是瞬时错误。
 */
export function classifyTraeError(payload) {
  const code = Number(payload?.code);
  const raw = typeof payload?.message === 'string' ? payload.message.trim() : '';
  if (RATE_LIMIT_CODES.has(code)) {
    return new ChatAdapterError(
      `Trae 拒绝了这次对话（code ${code}）：本账号的 SOLO 聊天通道被上游限流。` +
        '实测同一令牌下 13 个 function（solo_work_remote / solo_work_lite / solo_agent / ' +
        'solo_agent_remote / chat_v3 / solo_coder / chat / code_chat / doc_chat / web_chat / ' +
        'inline_chat / solo_work / solo_work_lite 变体）返回的是同一个 4011，间隔 20 秒复测仍是 4011，' +
        '所以换通道、换模型、换请求头都绕不过去；dsh-connect-trae 用的是同一账号、同一批端点，同样受限。' +
        '等 Trae 侧额度恢复后再试，插件不再自动重试以免加重限流',
      `TRAE_RATE_LIMITED_${code}`,
    );
  }
  if (code === 1001) {
    return new ChatAdapterError(
      'Trae 鉴权失败（code 1001）：本机令牌与设备身份不匹配或已失效，请在 Trae 客户端重新登录后再试',
      'TRAE_UNAUTHORIZED',
    );
  }
  if (code === 1005) {
    let extra = {};
    try { extra = JSON.parse(payload?.extra ?? '{}'); } catch { extra = {}; }
    const plan = Number.isFinite(Number(extra?.plan)) ? `plan ${Number(extra.plan)} ` : '';
    return new ChatAdapterError(
      `Trae 拒绝该模型（code 1005，${plan}套餐限制）：换一个免费模型再试`,
      'TRAE_PLAN_REQUIRED',
    );
  }
  if (code === 4001) {
    return new ChatAdapterError(`Trae 请求参数无效（code 4001）${raw === '' ? '' : ': ' + raw}`, 'TRAE_BAD_REQUEST');
  }
  return new ChatAdapterError(`Trae 上游错误 ${payload?.code ?? ''}: ${raw}`.trim(), `TRAE_${payload?.code ?? 'ERROR'}`);
}

/** Trae 命名事件 → OpenAI chunk，交给 BaseChatAdapter 的通用翻译器。 */
function decodeTraeEvent(event) {
  if (event.data === '[DONE]') return null;
  let payload;
  try { payload = JSON.parse(event.data); } catch { return null; }
  if (payload === null || typeof payload !== 'object') return null;
  if (event.event === 'error') throw classifyTraeError(payload);
  if (event.event === 'token_usage') {
    return {
      usage: {
        prompt_tokens: payload.prompt_tokens ?? 0,
        completion_tokens: payload.completion_tokens ?? 0,
        total_tokens: payload.total_tokens ?? 0,
      },
    };
  }
  if (event.event === 'done' || typeof payload.finish_reason === 'string') return null;
  if (event.event === 'output' || payload.response !== undefined || payload.reasoning_content !== undefined) {
    return {
      choices: [{
        index: 0,
        delta: {
          ...typeof payload.response === 'string' ? { content: payload.response } : {},
          ...typeof payload.reasoning_content === 'string' ? { reasoning_content: payload.reasoning_content } : {},
          ...payload.tool_calls === undefined ? {} : { tool_calls: payload.tool_calls },
        },
      }],
    };
  }
  return null;
}

/** 内部辅助 function，不是可对话模型：混进目录只会让人选错。 */
const INTERNAL_FUNCTIONS = new Set(['title_generation', 'input_optimization', 'fast_apply', 'fast_apply_new']);

/** 仅供诊断脚本复用同一套请求头；生产路径走 traeHeaders。 */
export function traeHeadersForProbe(credential) {
  return traeHeaders(credential, 'application/json');
}


/**
 * 一行 wire 数据是否是可以放进模型选择器的「真模型」。
 *
 * 这四条判据来自 dsh-connect-trae 的实测（其注释记录了 2026-10 的测量数据），
 * 每一条都对应一个上游信号，不是猜的：
 *
 * - `usage === 'chat_completion'`：wire 名册把模型和 IDE 自己的辅助 function
 *   （`summary` / `title_generation` / `fast_apply` / `input_optimization`）
 *   以及账号自建的 custom model 混在一起，后两类都不该出现在选择器里。
 * - `config_source === 1`：`1` 是 Trae 预置；`3` 是账号自己配的模型，带用户自己的
 *   base_url 和 key，插件不该替它计费，所以永不通过。
 * - 有真实显示名：不是空串、不是占位符 `-`、不是裸 config 标识符
 *   （`search_agent_qwen_fast` / `computer_use_subagent`），也不是自己的 id。
 */
function isPickableModel(row) {
  // usage 是「这是模型还是工具」最直接的信号：wire 名册把 summary、
  // title_generation、fast_apply、input_optimization 和账号自建的 custom_model
  // 都混在 chat_completion 旁边。
  if (row?.usage !== 'chat_completion') return false;
  if (row?.config_source !== 1) return false;
  const id = String(row.config_name ?? '');
  if (id === '') return false;
  if (INTERNAL_FUNCTIONS.has(id)) return false;
  const name = displayNameOf(row);
  if (name === '' || name === '-') return false;
  if (name === id.trim()) return false;
  // 裸标识符：没有空格却带下划线，是内部 function 名而不是人读的模型名。
  if (!name.includes(' ') && name.includes('_')) return false;
  return true;
}

function displayNameOf(row) {
  const raw = row?.display_config?.display_name;
  return typeof raw === 'string' ? raw.trim() : '';
}

/**
 * 同名去重时用的能力排序：上下文窗口、输出上限、倍率依次比较。
 *
 * Trae 的名册里同一个模型常有多个 config（`glm-5.2` / `glm-5.2_advisor_default`
 * / `glm-5.2_advisor_doubao`，`minimax-m2` / `minimax-m2-auto`）。它们显示名一样，
 * 全留着选择器里就是三行一模一样、选哪个都不知道有什么区别。只保留能力最强的一行，
 * 而且只在它确实不弱于对手时才压掉对手 —— 能力无法比较时宁可都留着。
 */
function capabilityScore(row) {
  const ctx = Number.isFinite(row.contextWindow) ? row.contextWindow : 0;
  const max = Number.isFinite(row.maxTokens) ? row.maxTokens : 0;
  const rate = Number.isFinite(row.creditMultiplier) ? row.creditMultiplier : 0;
  // 没有 `-auto` / `_advisor` 后缀的是基准 config，同分时优先它。
  const plain = /(-auto$|_advisor)/u.test(row.id) ? 0 : 1;
  return [ctx, max, rate, plain];
}

function atLeastAsCapable(a, b) {
  const left = capabilityScore(a);
  const right = capabilityScore(b);
  for (let i = 0; i < left.length; i += 1) {
    if (left[i] < right[i]) return false;
  }
  return true;
}

/** 模型目录：逐个 function 读 config_info_list，过滤后按显示名去重。 */
export async function listTraeModels(credential, signal) {
  const byId = new Map();
  for (const fn of DIRECTORY_FUNCTIONS) {
    try {
      const response = await fetch(`${CHAT_BASE}${MODELS_PATH}`, {
        method: 'POST',
        headers: traeHeaders(credential, 'application/json'),
        body: JSON.stringify({ function: fn, config_names: null, need_prompt: false, current_config_info: null, poly_prompt: true, mode_type: null, agent_type: null }),
        signal,
      });
      if (!response.ok) continue;
      const payload = await response.json();
      for (const row of Array.isArray(payload?.config_info_list) ? payload.config_info_list : []) {
        const id = typeof row?.config_name === 'string' ? row.config_name : '';
        if (id === '' || byId.has(id)) continue;
        if (!isPickableModel(row)) continue;
        const detail = Array.isArray(row.model_detail_list) ? row.model_detail_list[0] ?? {} : {};
        const context = row.context_window_tokens ?? {};
        // display_contact_config 是字符串，里面套一层 JSON；消耗倍率在 consumption_rate.data.rate。
        let creditMultiplier;
        try {
          const contact = JSON.parse(typeof row.display_contact_config === 'string' ? row.display_contact_config : '{}');
          const consumption = contact?.consumption_rate;
          const rate = consumption?.enable === true ? consumption?.data?.rate : undefined;
          if (typeof rate === 'number' && Number.isFinite(rate) && rate >= 0) creditMultiplier = rate;
        } catch {
          // 没有倍率就不显示，不伪造。
        }
        byId.set(id, {
          id,
          name: displayNameOf(row),
          contextWindow: detail.prompt_max_tokens ?? context.dev ?? undefined,
          maxTokens: detail.max_tokens ?? undefined,
          ...creditMultiplier === undefined ? {} : { creditMultiplier },
          fn,
        });
      }
    } catch {
      // 单个 function 失败不影响其它目录。
    }
  }
  // remote /models 按 name 给出 context_window_tokens.dev/max，
  // 回填 get_detail_param 里缺窗口的行（如 deepseek-v4-flash），避免切换时报
  // "no context capacity"。
  try {
    const response = await fetch('https://solo.trae.cn/api/remote/v1/models', {
      method: 'GET',
      headers: traeHeaders(credential, 'application/json'),
      signal,
    });
    if (response.ok) {
      const payload = await response.json();
      for (const group of Array.isArray(payload?.data?.list) ? payload.data.list : []) {
        for (const model of Array.isArray(group?.models) ? group.models : []) {
          const name = typeof model?.name === 'string' ? model.name : '';
          let row = name === '' ? undefined : byId.get(name);
          if (row === undefined && name !== '') {
            // 拼写不一致：remote "DeepSeek-V4-Flash" vs detail id "sensenova-deepseek-v4-flash"。
            // 标准化（去非字母数字）后做双向包含，只回填仍缺窗口的行。
            const norm = (s) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
            const key = norm(name);
            for (const [id, entry] of byId) {
              if (Number.isFinite(entry.contextWindow)) continue;
              const candidate = norm(id) + norm(entry.name ?? '');
              if (key.length >= 8 && candidate.includes(key)) { row = entry; break; }
            }
          }
          if (row === undefined || Number.isFinite(row.contextWindow)) continue;
          const ctx = model.context_window_tokens ?? {};
          if (Number.isFinite(ctx.dev)) row.contextWindow = ctx.dev;
          else if (Number.isFinite(ctx.max)) row.contextWindow = ctx.max;
        }
      }
    }
  } catch {
    // remote 失败时保留原目录，不影响主流程。
  }
  // 少数别名行上游没给窗口；同族 DeepSeek-V4-Flash 实测 dev=200000。
  // 给保守默认值，避免切换时 compaction 报 "no context capacity"。
  for (const row of byId.values()) {
    if (!Number.isFinite(row.contextWindow)) row.contextWindow = 200000;
  }

  // 同名多 config 只留最强的一行（见 capabilityScore 的注释）。
  const byName = new Map();
  for (const row of byId.values()) {
    const key = row.name.toLowerCase();
    const current = byName.get(key);
    if (current === undefined || atLeastAsCapable(row, current)) byName.set(key, row);
  }
  return [...byName.values()];
}

export function createTraeChatProvider(options = {}) {
  const credentialOf = options.credentialOf;
  const endpointOf = options.endpointOf;
  const modelCache = new Map();

  const credential = async () => {
    const resolved = await credentialOf();
    if (resolved === undefined) throw new ChatAdapterError('Trae 未配置本机登录态', 'NO_CREDENTIAL');
    return resolved;
  };

  return new BaseChatAdapter({
    provider: 'mst-trae',
    displayName: 'Trae',
    // 与声明式适配器一样支持面板里覆盖「对话地址」，用来切换通道/网关。
    endpoint: () => {
      const custom = typeof endpointOf === 'function' ? endpointOf() : '';
      return typeof custom === 'string' && custom.trim() !== '' ? custom.trim() : `${CHAT_BASE}${CHAT_PATH}`;
    },
    headers: async () => traeHeaders(await credential(), 'text/event-stream'),
    listModels: async (signal) => {
      const key = String((await credential()).token).length;
      if (modelCache.has(key)) return modelCache.get(key);
      const models = await listTraeModels(await credential(), signal);
      modelCache.set(key, models);
      return models;
    },
    requestBody: (request_, model) => prepareSoloBody(request_, model.id, model.fn ?? DEFAULT_FUNCTION),
    decodeEvent: (event, state) => decodeTraeEvent(event, state),
    validate: () => {},
    // 限流/套餐限制都不在 BaseChatAdapter 的可重试表里，这里也不再加自动重试：
    // 上游按分钟限流，自动重试只会把一次失败放大成「一直重试中」。
    retryPolicy: { initialDelayMs: 3000, maxDelayMs: 30_000, maxRetries: 0 },
    streamIdleTimeoutMs: 120_000,
  });
}
