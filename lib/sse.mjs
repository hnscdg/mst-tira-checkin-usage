/**
 * SSE（Server-Sent Events）解码器。
 *
 * 上游的流式接口都是 SSE，而 Node 的 fetch 给出的是字节流，切分位置完全随机：
 * 一个 `data:` 行可能被切成两半，`\r\n` 也可能跨 chunk。这个模块的唯一职责是
 * 把这些字节还原成一个个完整事件，**不关心事件内容**。
 *
 * 关键约定：
 * - 事件之间用空行分隔（`\n\n` 或 `\r\n\r\n`）。
 * - 一个事件可以有多行 `data:`，按规范用 `\n` 连接。
 * - `data: [DONE]` 表示正常结束，作为 `done: true` 交出。
 * - 流在事件中途断开时，残余数据**丢弃而不是强行解析** —— 半截 JSON
 *   解析出来是错误数据，会让上层的 assistant 消息永久损坏。
 */

/**
 * @param {AsyncIterable<Uint8Array>} bytes
 * @returns {AsyncGenerator<{data: string, event?: string, done?: boolean}>}
 */
export async function* decodeSse(bytes) {
  const decoder = new TextDecoder();
  let buffer = '';

  for await (const chunk of bytes) {
    buffer += decoder.decode(chunk, { stream: true });

    let boundary = findBoundary(buffer);
    while (boundary !== undefined) {
      const raw = buffer.slice(0, boundary.index);
      buffer = buffer.slice(boundary.index + boundary.length);
      const event = parseEvent(raw);
      if (event !== undefined) yield event;
      boundary = findBoundary(buffer);
    }
  }

  // 刷掉解码器残余，再处理最后一个没有以空行结尾的事件。
  buffer += decoder.decode();
  const tail = parseEvent(buffer);
  if (tail !== undefined) yield tail;
}

/** 找到第一个事件分隔符；`\r\n\r\n` 优先于 `\n\n`。 */
function findBoundary(buffer) {
  const crlf = buffer.indexOf('\r\n\r\n');
  const lf = buffer.indexOf('\n\n');
  if (crlf === -1 && lf === -1) return undefined;
  if (crlf === -1) return { index: lf, length: 2 };
  if (lf === -1) return { index: crlf, length: 4 };
  return crlf < lf ? { index: crlf, length: 4 } : { index: lf, length: 2 };
}

/** 把一段原始文本解析成一个事件；空段（心跳）返回 undefined。 */
export function parseEvent(raw) {
  const dataLines = [];
  let event;
  let sawField = false;

  for (const line of raw.split(/\r?\n/)) {
    if (line === '' || line.startsWith(':')) continue; // 注释是心跳
    const colon = line.indexOf(':');
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? '' : line.slice(colon + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    sawField = true;
    if (field === 'data') dataLines.push(value);
    else if (field === 'event') event = value;
  }

  if (!sawField) return undefined;
  const data = dataLines.join('\n');
  if (data === '[DONE]') return { data, done: true };
  if (data === '' && event === undefined) return undefined;
  return event === undefined ? { data } : { data, event };
}
