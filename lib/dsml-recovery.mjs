/**
 * 工具调用标记泄漏恢复（移植自 dsh-connect-workbuddy 5.40.1 的
 * src/dsml-recovery.ts，MIT，作者 dingminhua；原实现继承自
 * hawklithm/workbuddy2api，MIT）。
 *
 * 背景：长上下文下 hy4flash 会把工具调用写进正文而不是结构化
 * `delta.tool_calls`。本模块把这类文本还原成结构化调用，并严格过四道闸，
 * 避免把「只是在讨论工具标记」的正文误执行成真实调用：
 *   1. 闭合才提交（未闭合一律当正文）
 *   2. 工具名必须在本次请求声明的 tools 里（含 tool_choice pinned、一字近邻修复）
 *   3. 请求没声明任何工具时完全不恢复
 *   4. 必填参数缺失、可疑块一律回滚成正文
 * 另加反劫持：代码块 / 行内反引号 / HTML 注释 / CDATA 里的标记不算调用。
 *
 * 同时认两种标记语法：
 *   - DSML：  <｜DSML｜invoke name="bash">…</｜DSML｜invoke>（单/双竖线、|DSML|、||DSML||、
 *             以及无标记的裸 <invoke name="bash"><arg_key>…<arg_value>…）
 *   - pi-ai： <tool_calls:ID><tool_call:ID>bash<arg_key:ID>k</arg_key:ID><arg_value:ID>v</arg_value:ID></tool_call:ID></tool_calls:ID>
 *             —— 本插件实测会话里 hy4flash 长上下文吐出的形态
 */

import { randomUUID } from 'node:crypto';

const FULLWIDTH_BAR = '\uff5c';
const MARKUP_PREFIXES = [
  `${FULLWIDTH_BAR}${FULLWIDTH_BAR}DSML${FULLWIDTH_BAR}${FULLWIDTH_BAR}`,
  `${FULLWIDTH_BAR}DSML${FULLWIDTH_BAR}`,
  '||DSML||',
  '|DSML|',
];
const KEYWORD_TAGS = ['tool_calls', 'tool-calls', 'toolcalls', 'calls', 'tool_call', 'invoke', 'parameter', 'arg_key', 'arg_value'];
const PROTOCOL_WORDS = new Set([
  'tool_call', 'tool_calls', 'tool-call', 'tool-calls', 'toolcalls',
  'invoke', 'parameter', 'arg_key', 'arg_value', 'arguments', 'cmd',
]);
const WRAPPER_NAMES = new Set(['tool_calls', 'tool-call', 'tool-calls', 'toolcalls', 'calls', 'tool_call', 'invoke']);
const CANONICAL = new Map([
  ['tool_calls', 'tool_calls'], ['tool-calls', 'tool_calls'],
  ['toolcalls', 'tool_calls'], ['calls', 'tool_calls'],
  ['tool_call', 'tool_call'], ['invoke', 'invoke'], ['parameter', 'parameter'],
]);

/** 从 DSH 的 OpenAI tools 数组构造 gate。 */
export function gateFromOptions(options = {}) {
  const declared = new Set();
  const acceptedParameters = new Map();
  const requiredParameters = new Map();
  for (const tool of options.tools ?? []) {
    const fn = tool?.function ?? tool;
    const name = typeof fn?.name === 'string' ? fn.name : '';
    if (name === '') continue;
    declared.add(name);
    const props = fn?.parameters?.properties ?? {};
    acceptedParameters.set(name, new Set(Object.keys(props)));
    const req = fn?.parameters?.required;
    requiredParameters.set(name, Array.isArray(req) ? req : []);
  }
  const tc = options.toolChoice;
  const pinnedToolName =
    tc && typeof tc === 'object' && tc.type === 'function' && typeof tc.function?.name === 'string'
      ? tc.function.name
      : (typeof tc === 'string' && !['auto', 'required', 'none'].includes(tc) ? undefined : undefined);
  return {
    declaredNames: declared,
    acceptedParameters,
    requiredParameters,
    pinnedToolName,
    repairNearMissName: true,
    bareMarkup: true,
  };
}

function isProtocolWord(name) {
  return PROTOCOL_WORDS.has(name.toLowerCase().replace(/-/g, '_').replace(/_/g, '_')) ||
    PROTOCOL_WORDS.has(name.toLowerCase());
}
function canon(name) { return CANONICAL.get(name.toLowerCase()) ?? name.toLowerCase(); }
function oneEdit(a, b) {
  if (a === b) return false;
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0, j = 0, edits = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { i++; j++; continue; }
    if (++edits > 1) return false;
    if (a.length > b.length) i++; else if (a.length < b.length) j++; else { i++; j++; }
  }
  if (i < a.length || j < b.length) edits++;
  return edits === 1;
}
function repairName(name, gate) {
  if (gate.declaredNames.has(name)) return name;
  if (gate.repairNearMissName !== true || name.length < 4) return undefined;
  const hits = [...gate.declaredNames].filter((d) => oneEdit(name, d));
  return hits.length === 1 ? hits[0] : undefined;
}

/** 跳过反引号 / 围栏代码块 / HTML 注释 / CDATA —— 里面的标记是引用，不是调用。 */
function ignoredRanges(text) {
  const ranges = [];
  const n = text.length;
  let i = 0;
  while (i < n) {
    if (text.startsWith('<!--', i)) {
      const end = text.indexOf('-->', i + 4);
      ranges.push([i, end === -1 ? n : end + 3]);
      i = end === -1 ? n : end + 3;
    } else if (text.startsWith('<![CDATA[', i)) {
      const end = text.indexOf(']]>', i + 9);
      ranges.push([i, end === -1 ? n : end + 3]);
      i = end === -1 ? n : end + 3;
    } else if (text.startsWith('```', i)) {
      const end = text.indexOf('```', i + 3);
      ranges.push([i, end === -1 ? n : end + 3]);
      i = end === -1 ? n : end + 3;
    } else if (text[i] === '`') {
      const end = text.indexOf('`', i + 1);
      ranges.push([i, end === -1 ? n : end + 1]);
      i = end === -1 ? n : end + 1;
    } else i++;
  }
  return ranges;
}
const inIgnored = (ranges, pos) => ranges.some(([s, e]) => pos >= s && pos < e);

/** 去掉所有标记块后的正文 —— 用于判断「整轮是否只有标记」。 */
export function stripMarkup(text) {
  if (typeof text !== 'string') return '';
  let work = text;
  // 反复删除"成对标记块"（含内容），直到稳定。
  const pairRe = new RegExp(
    '<(?:[｜|]{1,2}DSML[｜|]{1,2}\\s*)?(tool_calls?|tool-call|toolcalls|calls|invoke|parameter|arg_key|arg_value|arguments|cmd)\\b[^>]*>' +
    '[\\s\\S]*?' +
    '</(?:[｜|]{1,2}DSML[｜|]{1,2}\\s*)?\\1[^>]*>', 'giu');
  const piRe = /<tool_calls?:[0-9a-fA-F]+>[\s\S]*?<\/tool_calls:\1>/g;
  let prev;
  do { prev = work; work = work.replace(piRe, '').replace(pairRe, ''); } while (work !== prev);

  // 删掉剩下的零散标记标签（未成对的开头/闭合），但保留引用块里的（由 ignoredRanges 判定）。
  const ranges = ignoredRanges(work);
  const loneRe = /<\/?(?:[｜|]{1,2}DSML[｜|]{1,2}\s*)?(?:tool_calls?|tool-call|toolcalls|calls|invoke|parameter|arg_key|arg_value|arguments|cmd)\b[^>]*>|<\/?tool_calls?:[0-9a-fA-F]+>|<\/?tool_call:[0-9a-fA-F]+>|<\/?arg_key:[0-9a-fA-F]+>|<\/?arg_value:[0-9a-fA-F]+>/giu;
  let out = '';
  let i = 0;
  let m;
  while ((m = loneRe.exec(work)) !== null) {
    if (inIgnored(ranges, m.index)) continue;
    out += work.slice(i, m.index);
    i = m.index + m[0].length;
  }
  out += work.slice(i);
  return out;
}

/** 整轮是否还有可用正文（去掉标记后非空）。 */
export function hasProse(text) { return stripMarkup(text).trim() !== ''; }

function attrs(str) {
  const out = {};
  for (const m of str.matchAll(/([a-zA-Z_][\w-]*)\s*=\s*"([^"]*)"/g)) out[m[1].toLowerCase()] = m[2];
  return out;
}
function makeCall(name, params) {
  return { id: `call_${randomUUID().replace(/-/g, '').slice(0, 24)}`, name, arguments: JSON.stringify(params) };
}
function passGate(name, params, gate) {
  if (!gate.declaredNames.has(name)) return false;
  const pin = gate.pinnedToolName;
  if (pin && pin !== name) return false;
  const required = gate.requiredParameters?.get(name);
  if (required && required.some((p) => params[p] === undefined)) return false;
  return true;
}

/** DSML / Claude 形态：<invoke name="x"><parameter name="k">v</parameter></invoke> */
function parseDsml(text, gate) {
  const ranges = ignoredRanges(text);
  const calls = [];
  const re = /<(?:([｜|]{1,2}DSML[｜|]{1,2})\s*)?(invoke)\b([^>]*)>/giu;
  let m;
  while ((m = re.exec(text)) !== null) {
    if (inIgnored(ranges, m.index)) continue;
    const attrsText = m[3] ?? '';
    const declared = attrs(attrsText).name;
    const closeRe = new RegExp(`</(?:[｜|]{1,2}DSML[｜|]{1,2}\\s*)?invoke[^>]*>`, 'giu');
    closeRe.lastIndex = re.lastIndex;
    const close = closeRe.exec(text);
    if (!close || inIgnored(ranges, close.index)) continue; // gate 1: 未闭合不提交
    const body = text.slice(re.lastIndex, close.index);
    if (!declared) continue;
    let name = repairName(declared, gate); // gate 2 + 一字近邻
    if (!name) continue;
    const params = {};
    // 形态 A：<parameter name="k">v</parameter> / <arg_key>k</arg_key><arg_value>v</arg_value>
    const pRe = /<(?:[｜|]{1,2}DSML[｜|]{1,2}\s*)?parameter\b([^>]*)>([\s\S]*?)<\/(?:[｜|]{1,2}DSML[｜|]{1,2}\s*)?parameter[^>]*>/giu;
    let p;
    while ((p = pRe.exec(body)) !== null) {
      const key = attrs(p[1]).name;
      if (key) params[key] = p[2].trim();
    }
    const keyRe = /<(?:[｜|]{1,2}DSML[｜|]{1,2}\s*)?arg_key[^>]*>([\s\S]*?)<\/(?:[｜|]{1,2}DSML[｜|]{1,2}\s*)?arg_key[^>]*>/giu;
    const valRe = /<(?:[｜|]{1,2}DSML[｜|]{1,2}\s*)?arg_value[^>]*>([\s\S]*?)<\/(?:[｜|]{1,2}DSML[｜|]{1,2}\s*)?arg_value[^>]*>/giu;
    const keys = [...body.matchAll(keyRe)].map((x) => x[1].trim());
    const vals = [...body.matchAll(valRe)].map((x) => x[1].trim());
    for (let k = 0; k < Math.min(keys.length, vals.length); k++) params[keys[k]] = vals[k];
    // 形态 B（Claude / 官方 "cmd" 用例）：<cmd>ls</cmd> —— 任意非协议标签包裹值
    if (Object.keys(params).length === 0) {
      const tupleRe = /<([a-zA-Z_][\w-]*)>([\s\S]*?)<\/\1>/g;
      let t;
      while ((t = tupleRe.exec(body)) !== null) {
        if (!isProtocolWord(t[1])) params[t[1]] = t[2];
      }
    }
    if (!passGate(name, params, gate)) continue; // gate 2/4
    calls.push(makeCall(name, params));
    re.lastIndex = close.index + close[0].length;
  }
  return calls;
}

/** pi-ai 带 hash 形态（本插件实测）。 */
function parsePiAi(text, gate) {
  const ranges = ignoredRanges(text);
  const calls = [];
  const re = /<tool_calls:([0-9a-fA-F]+)>([\s\S]*?)<\/tool_calls:\1>/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    if (inIgnored(ranges, m.index)) continue;
    const inner = /<tool_call:([0-9a-fA-F]+)>([\s\S]*?)<\/tool_call:\1>/g;
    let c;
    while ((c = inner.exec(m[2])) !== null) {
      const body = c[2];
      // 工具名 = <tool_call:ID> 之后到第一个 '<' 之间的文本。
      const name = body.split('<')[0].trim();
      if (!name) continue;
      const resolved = repairName(name, gate); // gate 2
      if (!resolved) continue;
      const params = {};
      const aRe = /<arg_key:([0-9a-fA-F]+)>([\s\S]*?)<\/arg_key:\1><arg_value:\1>([\s\S]*?)<\/arg_value:\1>/g;
      let a;
      while ((a = aRe.exec(body)) !== null) params[a[2]] = a[3];
      if (!passGate(resolved, params, gate)) continue; // gate 2/4
      calls.push(makeCall(resolved, params));
    }
  }
  return calls;
}

/**
 * 把正文里的工具标记还原成结构化调用。
 * @returns {Array<{id,name,arguments}>} 通过四道闸的调用；没通过一律不还原。
 */
export function recoverToolCalls(text, gate) {
  if (typeof text !== 'string' || !gate || gate.declaredNames.size === 0) return []; // gate 3
  const calls = [...parsePiAi(text, gate), ...parseDsml(text, gate)];
  const seen = new Set();
  return calls.filter((c) => {
    const key = `${c.name}:${c.arguments}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
