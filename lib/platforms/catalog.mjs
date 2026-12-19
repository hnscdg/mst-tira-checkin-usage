/**
 * 平台目录。
 *
 * 这里只放**数据**和小型纯函数（解析响应），不放流程控制 —— 流程在
 * `lib/adapters/declarative.mjs` 里统一实现，新增平台不需要改流程。
 *
 * 每个平台标 `verified`：
 * - `true`  默认值直接可用（接口地址和响应形状已确认）
 * - `false` 机制可用，但默认地址只是占位，需要用户在设置里填真实地址或用浏览器授权
 *
 * 诚实比好看重要：与其猜一个接口地址让请求一直 404，不如明确标出「这里要你填」。
 */

import { homedir } from 'node:os';
import { join } from 'node:path';

import { resolveTraeLocal } from '../adapters/trae-chat.mjs';
import { QINGYAN_CHAT_URL } from '../adapters/qingyan-chat.mjs';
import {
  extractQingyanLocalCredential,
  parseQingyanBalance,
  parseQingyanClaim,
  parseQingyanGrant,
  parseQingyanStatus,
  qingyanHeaders,
  qingyanRequest,
  resolveQingyanCheckinStatus,
  QINGYAN_BASE,
  QINGYAN_PATHS,
} from './qingyan.mjs';
import {
  TELEAGENT_API_BASE,
  TELEAGENT_CHECK_TASK_PATH,
  TELEAGENT_CREDENTIALS_FILE,
  TELEAGENT_DAILY_LOGIN_TYPE,
  TELEAGENT_DAY_TASK_PATH,
  TELEAGENT_INFER_URL,
  TELEAGENT_JET_HUB_STATE,
  TELEAGENT_USER_CENTER_PATH,
  claimTeleagentCheckin,
  extractTeleagentLocal,
  parseTeleagentCheckinStatus,
  parseTeleagentClaim,
  parseTeleagentCredits,
  parseTeleagentGrant,
  resolveTeleagentCheckinStatus,
  resolveTeleagentLocal,
  teleagentHeaders,
  teleagentRequest,
} from './teleagent.mjs';
import {
  TABBIT_CN_BASE,
  TABBIT_MODELS_PATH,
  TABBIT_SIGN_IN_PATH,
  TABBIT_SIGN_IN_STATUS_PATH,
  TABBIT_USAGE_PATH,
  claimTabbitCheckin,
  extractTabbitLocal,
  parseTabbitCheckinStatus,
  parseTabbitClaim,
  parseTabbitGrant,
  parseTabbitModels,
  parseTabbitUsage,
  resolveTabbitCheckinStatus,
  resolveTabbitLocal,
  resolveTabbitUsage,
  tabbitRequest,
  tabbitSpecHeaders,
} from './tabbit.mjs';
import {
  DUMATE_CONSOLE_BASE,
  DUMATE_LOGIN_BONUS_INFO_PATH,
  DUMATE_LOGIN_BONUS_PATH,
  DUMATE_QUOTA_OVERVIEW_PATH,
  claimDumateCheckin,
  dumateHeaders,
  extractDumateLocal,
  parseDumateClaim,
  parseDumateGrant,
  parseDumateCheckinStatus,
  parseDumateUsage,
  resolveDumateCheckinStatus,
  resolveDumateLocal,
  resolveDumateUsage,
  dumateLocalPaths,
  dumateRequest,
} from './dumate.mjs';
import {
  AUTOCLAW_API_BASE,
  AUTOCLAW_CHECKIN_UNAVAILABLE_REASON,
  AUTOCLAW_CREDITS_SUMMARY_PATH,
  AUTOCLAW_LOCAL_PATHS,
  autoclawRequest,
  extractAutoclawLocal,
  parseAutoclawUsage,
} from './autoclaw.mjs';
import {
  MINIMAX_CODE_BASE,
  MINIMAX_CONFIG_PATH,
  MINIMAX_CREDIT_DETAILS_PATH,
  MINIMAX_SIGNIN_CLAIM_PATH,
  MINIMAX_SIGNIN_STATUS_PATH,
  claimMinimaxCheckin,
  extractMinimaxLocal,
  minimaxRequest,
  parseMinimaxCheckinStatus,
  parseMinimaxModels,
  parseMinimaxUsage,
} from './minimax.mjs';
import { tabbitLocalPaths } from './tabbit-local.mjs';
import {
  parseWorkBuddyCheckinStatus,
  parseWorkBuddyClaim,
  parseWorkBuddyUsage,
  resolveWorkBuddyVaultCredential,
  workBuddyHeaders,
  workBuddyUsageBody,
} from './workbuddy.mjs';

const home = homedir();
const dshHome = process.env.DSH_HOME ?? join(home, '.dsh');
const appData = process.env.APPDATA ?? join(home, 'AppData', 'Roaming');
const localAppData = process.env.LOCALAPPDATA ?? join(home, 'AppData', 'Local');

/**
 * 本地登录态候选路径。
 *
 * 本机实测的目录是 `%APPDATA%\Trae CN`、`%APPDATA%\TRAE SOLO CN`、`%APPDATA%\WorkBuddy`、
 * `%APPDATA%\MiniMax`。这些客户端把 token 加密存在 VSCode 风格的 storage 里，
 * 没有明文；因此这里只是**尽力而为**：能读到明文就用，读不到就走浏览器授权，
 * 不算失败。
 */
function dataDirs(...names) {
  return names.flatMap((name) => [
    join(appData, name, 'Local Storage', 'config.db'),
    join(appData, name, 'User', 'globalStorage', 'storage.json'),
    join(appData, name, 'Network', 'Cookies'),
  ]);
}

const TRAE_LOCAL_PATHS = [
  ...dataDirs('Trae CN', 'TRAE SOLO CN', 'TRAE SOLO', 'Trae'),
  join(home, '.trae', 'auth.json'),
  join(home, '.trae', 'token.json'),
  join(dshHome, '.trae-auth.cn.json'),
];

/**
 * dsh-connect-trae 保存的本机 Trae 登录态：credentials[] 里每项带 host / accessToken。
 * 取第一个国内账号的 accessToken；该文件每次刷新都会被那个插件重写，所以这里只读即可。
 */
export function extractTraeLocalToken(text) {
  if (typeof text !== 'string' || text === '') return undefined;
  try {
    const parsed = JSON.parse(text);
    const credentials = Array.isArray(parsed?.credentials) ? parsed.credentials : [];
    for (const item of credentials) {
      const token = typeof item?.accessToken === 'string' ? item.accessToken : undefined;
      if (token === undefined || token === '') continue;
      const host = typeof item?.host === 'string' ? item.host : '';
      if (host === '' || host.includes('trae.cn')) return token;
    }
  } catch {
    // 不是 JSON 就退回通用提取（由 chain 的 extractLocal 处理）。
  }
  return undefined;
}

const WORKBUDDY_LOCAL_PATHS = [...dataDirs('WorkBuddy'), join(home, '.workbuddy', 'auth.json')];

const MINIMAX_LOCAL_PATHS = [...dataDirs('MiniMax'), join(home, '.minimax', 'auth.json')];

/**
 * 清言桌面客户端（Electron）的 cookie 库。
 *
 * 它的 chatglm_token / chatglm_refresh_token 是**明文**存的，
 * 所以直接读文件就能拿到登录态 —— 不用浏览器，也不用手粘。
 * 客户端运行时会独占这个文件，读不到就静默降级到浏览器授权。
 */
const QINGYAN_LOCAL_PATHS = [join(appData, 'chatglm', 'Network', 'Cookies')];

/** 从任意文本里捞一个像 JWT / bearer token 的串。 */
export function extractTokenFromText(text) {
  if (typeof text !== 'string' || text === '') return undefined;

  // 先试结构化 JSON：很多客户端把 token 放在固定字段里。
  const byField = /"(?:access_?token|accessToken|token|apiKey|api_key|key)"\s*:\s*"([^"]{16,})"/i.exec(text);
  if (byField !== null) return byField[1];

  // 再试 JWT。
  const jwt = /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/.exec(text);
  if (jwt !== null) return jwt[0];

  return undefined;
}

/** 通用的 OpenAI 兼容模型列表解析。 */
export function parseOpenAiModels(payload) {
  const rows = Array.isArray(payload?.data) ? payload.data : Array.isArray(payload) ? payload : [];
  const models = [];
  for (const row of rows) {
    const id = typeof row?.id === 'string' ? row.id : typeof row?.model === 'string' ? row.model : undefined;
    if (id === undefined || id === '') continue;
    models.push({
      id,
      name: typeof row?.name === 'string' && row.name !== '' ? row.name : id,
      contextWindow: numberOr(row?.context_window ?? row?.contextWindow ?? row?.context_length),
      maxTokens: numberOr(row?.max_tokens ?? row?.maxTokens),
    });
  }
  return models;
}

function numberOr(value) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined;
}

/**
 * 一个平台的完整描述。
 *
 * @typedef {object} PlatformSpec
 * @property {string} id
 * @property {string} displayName
 * @property {string} description
 * @property {boolean} verified
 * @property {string[]} localPaths
 * @property {{authorizeUrl?: string, placeholder?: string}} auth
 * @property {{chat?: string, models?: string}} endpoints
 * @property {(credential: {token: string}) => Record<string,string>} authHeaders
 * @property {(payload: unknown) => object[]} parseModels
 * @property {null | {statusUrl: string, claimUrl: string, needsDeviceId?: boolean}} checkin
 * @property {null | {url: string, parse: (payload: unknown) => object}} usage
 */

/** @type {PlatformSpec[]} */
export const PLATFORMS = [
  {
    id: 'trae',
    displayName: 'Trae',
    description: '国内版与国际版并行，支持每日签到与积分查询。',
    verified: true,
    localPaths: TRAE_LOCAL_PATHS,
    extractLocal: extractTraeLocalToken,
    resolveLocal: resolveTraeLocal,
    auth: { authorizeUrl: 'https://www.trae.cn/', placeholder: 'Authorization token' },
    endpoints: {
      chat: 'https://trae-api-cn.mchost.guru/api/agent/v3/llm_utils_chat',
      models: 'https://trae-api-cn.mchost.guru/api/ide/v1/get_detail_param',
    },
    authHeaders: (credential) => ({
      Authorization: `Cloud-IDE-JWT ${credential.token}`,
      'User-Agent': 'Mozilla/5.0',
      Origin: 'https://www.trae.cn',
      Referer: 'https://www.trae.cn/',
    }),
    parseModels: parseOpenAiModels,
    checkin: {
      statusUrl: 'https://api.trae.cn/trae/api/v2/ug/checkin_credits/status',
      claimUrl: 'https://api.trae.cn/trae/api/v2/ug/checkin_credits/claim',
      needsDeviceId: true,
    },
    usage: {
      url: 'https://api.trae.cn/trae/api/v2/pay/web_user_ent_usage',
      body: '{"require_usage":true}',
      parse: parseTraeUsage,
    },
  },
  {
    id: 'workbuddy',
    displayName: 'WorkBuddy',
    description: '国内区每日签到与积分查询；复用 dsh-connect-workbuddy 保存的本地登录态。',
    verified: true,
    localPaths: WORKBUDDY_LOCAL_PATHS,
    resolveLocal: resolveWorkBuddyVaultCredential,
    auth: { authorizeUrl: 'https://www.workbuddy.cn/', placeholder: 'access token' },
    endpoints: {
      chat: 'https://copilot.tencent.com/v2/chat/completions',
      models: 'https://copilot.tencent.com/v3/config',
    },
    authHeaders: workBuddyHeaders,
    parseModels: parseOpenAiModels,
    checkin: {
      statusUrl: 'https://www.codebuddy.cn/v2/billing/meter/checkin-activity-status',
      claimUrl: 'https://www.codebuddy.cn/v2/billing/meter/daily-checkin',
      parseStatus: parseWorkBuddyCheckinStatus,
      parseClaim: parseWorkBuddyClaim,
    },
    usage: {
      url: 'https://www.codebuddy.cn/v2/billing/meter/get-user-resource',
      bodyOf: workBuddyUsageBody,
      parse: parseWorkBuddyUsage,
    },
  },
  {
    id: 'minimax',
    displayName: 'MiniMax Code',
    description:
      'MiniMax Code：对话走 OpenAI 兼容接口；每日签到与积分查询走 Code 客户端登录态（本机自动读取或粘贴 token）。',
    verified: true,
    localPaths: MINIMAX_LOCAL_PATHS,
    // 这类登录态不落在 localPaths 的 VSCode 风格文件里，直接按 OAuth 目录解析，
    // 用 resolveLocal 避免对每个候选文件重复读一遍。
    resolveLocal: extractMinimaxLocal,
    auth: {
      authorizeUrl: 'https://platform.minimaxi.com/',
      placeholder: 'MiniMax Code 登录 token',
      prompt:
        '粘贴 MiniMax Code 的登录 token（装了客户端时插件会自动读 ~/.minimax/auth 下的登录态，过期后再粘一次）',
    },
    // 国内站与海外站地址不同，这里用国内站；海外站把域名换成 api.minimax.io。
    endpoints: {
      // 对话仍走官方 OpenAI 兼容地址；模型目录改成 Code 客户端自己的 /config
      // （实测返回 MiniMax-M4 / MiniMax-M3.1-Flash / MiniMax-M3 / DeepSeek-Flash）。
      chat: 'https://api.minimax.chat/v1/text/chatcompletion_v2',
      models: `${MINIMAX_CODE_BASE}${MINIMAX_CONFIG_PATH}?client=desktop`,
    },
    authHeaders: (credential) => ({ authorization: `Bearer ${credential.token}` }),
    parseModels: parseMinimaxModels,
    // 签到与积分在 Code 站点（code.minimax.cn），需要客户端同款签名头（见 ./minimax.mjs）。
    checkin: {
      statusUrl: `${MINIMAX_CODE_BASE}${MINIMAX_SIGNIN_STATUS_PATH}?client=desktop`,
      claimUrl: `${MINIMAX_CODE_BASE}${MINIMAX_SIGNIN_CLAIM_PATH}?client=desktop`,
      statusMethod: 'GET',
      claimMethod: 'POST',
      claim: claimMinimaxCheckin,
      parseStatus: parseMinimaxCheckinStatus,
    },
    usage: {
      url: `${MINIMAX_CODE_BASE}${MINIMAX_CREDIT_DETAILS_PATH}?client=desktop`,
      method: 'GET',
      parse: parseMinimaxUsage,
    },
    request: minimaxRequest,
  },
  {
    id: 'qingyan',
    displayName: '智谱清言',
    description:
      '清言网页版：每日登录积分由服务器每天 00:00 自动发放，插件只读确认到账 + 积分余额查询 + 直接对话（普通对话实测不扣积分）；优先读本机客户端登录态。',
    verified: true,
    localPaths: QINGYAN_LOCAL_PATHS,
    extractLocal: extractQingyanLocalCredential,
    auth: {
      authorizeUrl: 'https://chatglm.cn/',
      placeholder: 'access_token[|refresh_token[|device_id]]',
      prompt: '粘贴 chatglm.cn 的 access_token（可带 refresh_token 与 device_id，用 | 分隔）',
      parseGrant: parseQingyanGrant,
    },
    // 清言网页版没有 OpenAI 兼容端点，但有官方自己的 assistant/stream 接口：
    // 直接用它就能在 DSH 里选到清言模型（见 lib/adapters/qingyan-chat.mjs）。
    endpoints: { chat: QINGYAN_CHAT_URL, models: '' },
    authHeaders: qingyanHeaders,
    parseModels: parseOpenAiModels,
    checkin: {
      // 上游没有「今日是否已领」的只读接口：daily_login_score 本身就是领取动作。
      // 而「登录赠送」每天 00:00 由服务器自动发，所以状态探测改读积分流水（只读），
      // 领取仍然调 daily_login_score（幂等：已领会回 10001）。
      statusUrl: `${QINGYAN_BASE}${QINGYAN_PATHS.scoreRecord}`,
      claimUrl: `${QINGYAN_BASE}${QINGYAN_PATHS.dailyLogin}`,
      statusMethod: 'GET',
      claimMethod: 'POST',
      resolve: resolveQingyanCheckinStatus,
      parseStatus: parseQingyanStatus,
      parseClaim: parseQingyanClaim,
    },
    usage: {
      url: `${QINGYAN_BASE}${QINGYAN_PATHS.userInfo}`,
      method: 'GET',
      parse: parseQingyanBalance,
    },
    // 清言把业务状态放在 JSON 的 status 里（未登录是 400 + 40003），自己处理。
    request: qingyanRequest,
  },
  {
    id: 'teleagent',
    displayName: 'TeleAgent',
    description:
      '中国电信星辰超级智能体：v1 签名接入模型（轻量/智能/旗舰三档），支持每日打卡领积分（每日 100 分）与积分余额查询。',
    verified: true,
    localPaths: [TELEAGENT_CREDENTIALS_FILE, TELEAGENT_JET_HUB_STATE],
    extractLocal: extractTeleagentLocal,
    resolveLocal: resolveTeleagentLocal,
    auth: {
      authorizeUrl: 'https://www.teleai.com.cn/',
      placeholder: 'token|device_id|install_id',
      prompt: '粘贴 TeleAgent 登录令牌：token|device_id|install_id（用 | 分隔，后两段可省）',
      parseGrant: parseTeleagentGrant,
    },
    // 网关没有模型目录接口，目录是内置的（见 lib/adapters/teleagent-chat.mjs）。
    endpoints: { chat: TELEAGENT_INFER_URL, models: '' },
    authHeaders: teleagentHeaders,
    parseModels: parseOpenAiModels,
    checkin: {
      statusUrl: `${TELEAGENT_API_BASE}${TELEAGENT_DAY_TASK_PATH}`,
      claimUrl: `${TELEAGENT_API_BASE}${TELEAGENT_CHECK_TASK_PATH}?type=${TELEAGENT_DAILY_LOGIN_TYPE}`,
      statusMethod: 'GET',
      claimMethod: 'GET',
      resolve: resolveTeleagentCheckinStatus,
      claim: claimTeleagentCheckin,
      parseStatus: parseTeleagentCheckinStatus,
      parseClaim: parseTeleagentClaim,
    },
    usage: {
      url: `${TELEAGENT_API_BASE}${TELEAGENT_USER_CENTER_PATH}`,
      method: 'GET',
      parse: parseTeleagentCredits,
    },
    // 业务状态放在 JSON 的 code 里（不是 HTTP 状态码），自己处理。
    request: teleagentRequest,
  },
  {
    id: 'tabbit',
    displayName: 'Tabbit',
    description:
      '妙用浏览器内置模型：直接对接 web.tabbit.com（不必再跑反代），支持每日签到领额度与剩余额度查询。',
    verified: true,
    localPaths: tabbitLocalPaths(),
    extractLocal: extractTabbitLocal,
    resolveLocal: resolveTabbitLocal,
    auth: {
      authorizeUrl: 'https://web.tabbit.com/',
      placeholder: 'cookie 或 token|user_id',
      prompt: '粘贴 Tabbit 登录态：整串 cookie（token=…; user_id=…）或 token|user_id',
      parseGrant: parseTabbitGrant,
    },
    endpoints: {
      // 对话地址是「房间 + 订阅 + 提交」三段式，实际由专用适配器拼；
      // 这里给出站点根，面板里改它等于换站点（国内版 / 国际版）。
      chat: `${TABBIT_CN_BASE}/api/v3/chat`,
      models: `${TABBIT_CN_BASE}${TABBIT_MODELS_PATH}`,
    },
    authHeaders: tabbitSpecHeaders,
    parseModels: parseTabbitModels,
    checkin: {
      statusUrl: `${TABBIT_CN_BASE}${TABBIT_SIGN_IN_STATUS_PATH}`,
      claimUrl: `${TABBIT_CN_BASE}${TABBIT_SIGN_IN_PATH}`,
      statusMethod: 'GET',
      claimMethod: 'POST',
      resolve: resolveTabbitCheckinStatus,
      claim: claimTabbitCheckin,
      parseStatus: parseTabbitCheckinStatus,
      parseClaim: parseTabbitClaim,
    },
    usage: {
      url: `${TABBIT_CN_BASE}${TABBIT_USAGE_PATH}`,
      method: 'GET',
      resolve: resolveTabbitUsage,
      parse: parseTabbitUsage,
    },
    // 每个请求都要带 HMAC 签名（签名覆盖请求体字节），所以请求自己发。
    request: tabbitRequest,
  },
  {
    id: 'dumate',
    displayName: 'DuMate',
    description:
      '百度搭子（千帆桌面版）：每日登录签到领积分与可用积分查询，凭据复用 BCE 控制台登录态（本地客户端 cookie 或浏览器粘贴）。',
    verified: true,
    localPaths: dumateLocalPaths(),
    extractLocal: extractDumateLocal,
    resolveLocal: resolveDumateLocal,
    auth: {
      authorizeUrl: 'https://console.bce.baidu.com/',
      placeholder: '整串 cookie 或 BDUSS 值|csrftoken 值',
      prompt: '粘贴 console.bce.baidu.com 的登录 cookie（需含 BDUSS 与 bce-user-info），或按 BDUSS 值|csrftoken 值粘贴',
      parseGrant: parseDumateGrant,
    },
    // 积分与签到都在 BCE 控制台上（不是对话网关）；对话接入（dumate-svc 网关）是下一步。
    endpoints: { chat: '', models: '' },
    authHeaders: dumateHeaders,
    parseModels: parseOpenAiModels,
    checkin: {
      statusUrl: `${DUMATE_CONSOLE_BASE}${DUMATE_LOGIN_BONUS_INFO_PATH}`,
      claimUrl: `${DUMATE_CONSOLE_BASE}${DUMATE_LOGIN_BONUS_PATH}`,
      statusMethod: 'GET',
      claimMethod: 'POST',
      resolve: resolveDumateCheckinStatus,
      claim: claimDumateCheckin,
      parseStatus: parseDumateCheckinStatus,
      parseClaim: parseDumateClaim,
    },
    usage: {
      url: `${DUMATE_CONSOLE_BASE}${DUMATE_QUOTA_OVERVIEW_PATH}`,
      method: 'GET',
      resolve: resolveDumateUsage,
      parse: parseDumateUsage,
    },
    // 登录态失效表现为 302 跳登录页 / 401，业务码在 JSON 里，自己处理。
    request: dumateRequest,
  },
  {
    id: 'autoclaw',
    displayName: 'AutoClaw',
    description:
      '智谱桌面 Agent：积分走资产接口（AutoClaw 登录态）；签到接口要求客户端签名，插件只如实说明、不冒充可用。',
    verified: true,
    localPaths: AUTOCLAW_LOCAL_PATHS,
    // 客户端凭据是 safeStorage 加密的；本机登录后自动解出 access token。
    resolveLocal: extractAutoclawLocal,
    auth: {
      authorizeUrl: 'https://autoclaw.zhipuai.cn/',
      placeholder: 'AutoClaw 登录 token（maasToken）',
      prompt: '粘贴 AutoClaw 的登录 token（z.ai / 智谱账号的 access token；客户端登录后可从登录态中取得）',
    },
    endpoints: { chat: '', models: '' },
    authHeaders: (credential) => ({ authorization: `Bearer ${credential.token}` }),
    parseModels: parseOpenAiModels,
    // 签到要客户端签名（zhipu_client_sign），插件无法伪造；积分查询只校验登录态。
    checkin: null,
    checkinUnavailableReason: AUTOCLAW_CHECKIN_UNAVAILABLE_REASON,
    usage: {
      url: `${AUTOCLAW_API_BASE}${AUTOCLAW_CREDITS_SUMMARY_PATH}?biz_app_id=autoclaw`,
      method: 'GET',
      parse: parseAutoclawUsage,
    },
    request: autoclawRequest,
  },
];

export function findPlatform(id) {
  return PLATFORMS.find((platform) => platform.id === id);
}

/**
 * 该平台实际可用的凭据获取方式。
 *
 * `local` 只在真的有本地客户端时才列出——给一个永远读不到的选项比不给更糟。
 * `authorize` 在没有本地客户端时作为唯一来源。
 */
export function authMethodsOf(spec) {
  const methods = [];
  if (Array.isArray(spec.localPaths) && spec.localPaths.length > 0) methods.push('local');
  if (typeof spec.auth?.authorizeUrl === 'string' && spec.auth.authorizeUrl !== '') methods.push('authorize');
  return methods;
}

/** 默认方式：有本地客户端就用本地，否则浏览器授权。 */
export function defaultAuthOf(spec) {
  const methods = authMethodsOf(spec);
  if (methods.includes('local')) return 'local';
  if (methods.includes('authorize')) return 'authorize';
  return methods[0] ?? 'local';
}

/**
 * Trae 用量响应（抓包实测字段，不做别名兼容）：
 * user_entitlement_pack_list[] 每项：
 *   entitlement_base_info.quota.credits_limit —— 额度
 *   entitlement_base_info.end_time            —— Unix 秒，0/缺失视为不过期
 *   usage.credits_amount                      —— 已用
 * 剩余 = Σ max(0, limit - used)，过期包跳过。
 */
export function parseTraeUsage(payload) {
  const packs = Array.isArray(payload?.user_entitlement_pack_list) ? payload.user_entitlement_pack_list : [];
  const now = Date.now() / 1000;
  let limit = 0;
  let consumed = 0;
  let total = 0;
  for (const pack of packs) {
    const info = pack?.entitlement_base_info ?? {};
    const cap = info.quota?.credits_limit;
    if (typeof cap !== 'number' || !Number.isFinite(cap) || cap <= 0) continue;
    const end = info.end_time;
    if (typeof end === 'number' && end > 0 && end < now) continue;
    const used = pack?.usage?.credits_amount;
    const usedValue = typeof used === 'number' && Number.isFinite(used) ? used : 0;
    limit += cap;
    consumed += usedValue;
    total += Math.max(0, cap - usedValue);
  }
  return { total, limit, consumed };
}
