/**
 * 清言对话协议探测：用本机登录态发一次真实请求，打印事件形状（不打印令牌）。
 *
 * 只打印键名、类型、长度与状态，不打印凭据内容。
 *
 * 用法：node scripts/probe-qingyan.mjs [问题]
 */

import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { extractQingyanLocalCredential, qingyanHeaders } from '../lib/platforms/qingyan.mjs';

const question = process.argv[2] ?? '用一句话介绍你自己';

const cookiePath = join(process.env.APPDATA ?? join(homedir(), 'AppData', 'Roaming'), 'chatglm', 'Network', 'Cookies');
const raw = await readFile(cookiePath).catch(() => undefined);
if (raw === undefined) {
  console.log('本机没有清言客户端 cookie 库，跳过');
  process.exit(2);
}
const credential = extractQingyanLocalCredential(raw.toString('latin1'));
if (credential === undefined) {
  console.log('cookie 库里没有清言登录态，跳过');
  process.exit(2);
}

const ASSISTANT_ID = '65940acff94777010aa6b796';
const URL = 'https://chatglm.cn/chatglm/backend-api/assistant/stream';

const body = {
  assistant_id: ASSISTANT_ID,
  conversation_id: '',
  project_id: '',
  chat_type: 'user_chat',
  messages: [{ role: 'user', content: [{ type: 'text', text: question }] }],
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

const headers = {
  ...qingyanHeaders(credential),
  accept: 'text/event-stream',
  'X-App-Fr': 'browser_extension',
  'X-Lang': 'zh',
  'X-Request-Id': Math.random().toString(16).slice(2) + Math.random().toString(16).slice(2),
};

const response = await fetch(URL, { method: 'POST', headers, body: JSON.stringify(body) });
console.log('HTTP', response.status, response.headers.get('content-type'));

if (!response.ok) {
  console.log((await response.text()).slice(0, 400));
  process.exit(1);
}

const reader = response.body.getReader();
const decoder = new TextDecoder();
let buffer = '';
let index = 0;
let conversationId = '';
const parts = new Map();

for (;;) {
  const { done, value } = await reader.read();
  if (done) break;
  buffer += decoder.decode(value, { stream: true });
  let index2 = buffer.indexOf('\n\n');
  while (index2 !== -1) {
    const raw2 = buffer.slice(0, index2);
    buffer = buffer.slice(index2 + 2);
    const data = raw2.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim()).join('');
    if (data !== '' && data !== '[DONE]') {
      let payload;
      try { payload = JSON.parse(data); } catch { payload = undefined; }
      if (payload !== undefined) {
        if (typeof payload.conversation_id === 'string' && payload.conversation_id !== '') conversationId = payload.conversation_id;
        const partList = Array.isArray(payload.parts) ? payload.parts : [];
        console.log(`#${index} keys=${Object.keys(payload).join(',')} status=${payload.status} parts=${partList.length}`);
        for (const part of partList) {
          const content = Array.isArray(part?.content) ? part.content : [];
          const kinds = content.map((c) => c?.type).join('+');
          const textLen = content.map((c) => String(c?.text ?? c?.think ?? '')).join('').length;
          console.log(`   part logic_id=${part?.logic_id} status=${part?.status} role=${part?.role} model=${part?.model} kinds=${kinds} len=${textLen}`);
          if (typeof part?.logic_id === 'string') parts.set(part.logic_id, { status: part.status, len: textLen, kinds });
          if (process.env.QY_SHOW === '1') {
            for (const c of content) {
              const body = String(c?.text ?? c?.think ?? '');
              console.log(`      [${c?.type}] ${JSON.stringify(body)}`);
            }
          }
        }
        index += 1;
      }
    }
    index2 = buffer.indexOf('\n\n');
  }
}

console.log('--- parts 终态 ---');
for (const [id, v] of parts) console.log(id, JSON.stringify(v));

// 清理测试会话
if (conversationId !== '') {
  const del = await fetch('https://chatglm.cn/chatglm/backend-api/assistant/conversation/delete', {
    method: 'POST',
    headers: { ...qingyanHeaders(credential), 'content-type': 'application/json' },
    body: JSON.stringify({ assistant_id: ASSISTANT_ID, conversation_id: conversationId }),
  });
  const text = await del.text().catch(() => '');
  console.log('cleanup', del.status, text.slice(0, 120));
}
