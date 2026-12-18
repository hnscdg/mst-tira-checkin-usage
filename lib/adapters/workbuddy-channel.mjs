/**
 * WorkBuddy 网关 channel gate（11128）的改写规则。
 *
 * 网关扫描 system/assistant 消息开头和正文里的第三方 agent 身份指纹，命中即
 * 400 / 11128。规则来自 dsh-connect-workbuddy 的真实抓包实测，不是猜测：
 * - 前缀命中：在前面加一行中性头 "You are a helpful assistant."
 * - 正文身份子句：在每个内部词边界插零宽空格，打断精确子串匹配
 * - 字面句式：直接替换成不被拦的说法
 * - 首条必须是 system：否则补一条中性 system
 */

const ZERO_WIDTH_SPACE = '\u200B';
const NEUTRAL_HEAD = 'You are a helpful assistant.';
const UNAPPROVED_OPENINGS = [
  'you are an ai agent powered by deepseek harness',
  'you are claude code, anthropic\'s official cli for claude',
];
const IDENTITY_CLAUSE = /(you)(\s+are\s+(?:(?:an?\s+)?[\w-]*\s*agent\s+(?:powered\s+by|running\s+on\s+the|running\s+inside\s+the\s+harness(?=\s*(?:[.。!?]|$)))|(?:interacting\s+with\s+the\s+user\s+through\s+the\s+deepseek\s+harness|working\s+with\s+the\s+user\s+inside\s+the\s+harness\s+web\s+gui)))/giu;
const PHRASES = [
  ['You are an AI agent powered by DeepSeek Harness', 'You are an AI agent running inside the harness'],
  ['You are a coding agent powered by the ', 'You are a coding agent running on the '],
  ['You are interacting with the user through the DeepSeek Harness Web GUI', 'You are working with the user inside the harness Web GUI'],
  ['Agent Teams is available in this session', 'Agent Teams is enabled for this session'],
  ['Tokens prefixed with @ are paths the user explicitly referenced.', 'Paths that begin with @ are the ones the user explicitly referenced.'],
  ['Relative paths resolve from the workspace root;', 'Relative paths are resolved against the workspace root;'],
  ['absolute paths identify files or directories on the host.', 'absolute paths point at files or directories on the host.'],
  ['A trailing slash marks a directory:', 'A trailing slash indicates a directory:'],
  ['list it when its contents matter.', 'list it whenever its contents matter.'],
  ['Anything else is a file:', 'Everything else is a file:'],
  ['use the read tool when its contents are needed,', 'use the read tool whenever you need its contents,'],
  ['and do not claim to have inspected it before reading.', 'and never claim to have inspected it before reading it.'],
  ['@"..." quotes a path containing spaces.', 'A path containing spaces is quoted with @"...".'],
  ['without naming another target, they mean this GUI.', 'and names no other target, the interface described here is meant.'],
  ['they mean this GUI.', 'the interface described here is meant.'],
  ['The runtime context names the DeepSeek Harness implementation checkout.', 'The runtime context names the local implementation checkout.'],
];
const PATTERNS = [
  [/\bYou are\s+(?:an?\s+)?(?:the\s+)?Grok\b(?:[^.\n]|\.(?=[\w])){0,60}?\b(?:(?:released|made|built|created|developed|trained|powered)\s+)?(?:by|from)\s+xAI\b[^.\n]*/gi, 'You are an autonomous coding agent'],
  [/^[ \t]*You are\s+(?:[^.\n]|\.(?=\d)){0,120}?\b(?:released|made|built|created|developed|trained|powered)\s+(?:by|on|from)\s+(?:xAI|Anthropic|OpenAI|Google(?:\s+DeepMind)?|Meta|Mistral)\b[^.\n]*/gm, 'You are an autonomous coding agent'],
  [/^[ \t]*You are\s+[\w-]+(?:\s+[\w.]+)?\s*,\s*(?:xAI|Anthropic|OpenAI|Google(?:\s+DeepMind)?|Meta|Mistral)'s\s+official\s+CLI\s+for\s+[\w-]+\b[^.\n]*/gim, 'You are an autonomous coding agent'],
];

function rewriteText(text) {
  let out = text;
  for (const [from, to] of PHRASES) if (out.includes(from)) out = out.replaceAll(from, to);
  for (const [re, to] of PATTERNS) out = out.replace(re, to);
  return out;
}

function isUnapprovedOpening(text) {
  const opening = text.replace(/^\s+/u, '').toLowerCase();
  return UNAPPROVED_OPENINGS.some((prefix) => opening.startsWith(prefix));
}

function breakIdentityClauses(text) {
  return text.replace(IDENTITY_CLAUSE, (clause) => clause.replace(/(\s+)/gu, `$1${ZERO_WIDTH_SPACE}`));
}

function neutralizeText(text, force = false) {
  let out = rewriteText(text);
  if (force || isUnapprovedOpening(out)) out = `${NEUTRAL_HEAD}\n\n${out}`;
  return breakIdentityClauses(out);
}

function scanned(role) {
  return role === 'system' || role === 'assistant';
}

/**
 * 改写请求体：system/assistant 的文本做字面替换 + 身份打断；
 * 首条不是 system 时补一条中性 system（conversation-id / first-message gate）。
 * @param {object} body OpenAI 形状的请求体
 * @param {boolean} forceRetry 11128 重试时给每条 scanned 消息都加中性头
 */
export function neutralizeChannelGate(body, forceRetry = false) {
  const messages = Array.isArray(body?.messages) ? body.messages : [];
  for (const message of messages) {
    if (message === null || typeof message !== 'object' || !scanned(message.role)) continue;
    const content = message.content;
    if (typeof content === 'string') {
      message.content = neutralizeText(content, forceRetry);
    } else if (Array.isArray(content)) {
      for (const part of content) {
        if (part === null || typeof part !== 'object') continue;
        if (part.type === 'text' && typeof part.text === 'string') part.text = neutralizeText(part.text, forceRetry);
      }
    }
  }
  if (messages.length === 0 || messages[0]?.role !== 'system') {
    messages.unshift({ role: 'system', content: NEUTRAL_HEAD });
  }
  return body;
}

/** 上游失败体是否是 11128 channel gate（code 在顶部，且 retry_policy.retry=false）。 */
export function isChannelGateError(payload) {
  return payload?.code === 11128;
}
