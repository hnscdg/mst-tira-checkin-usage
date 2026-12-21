/**
 * 浏览器 cookie 解密回归测试。
 *
 * 2026-12-21 实测发现三处问题，全部会让「登录后自动读取浏览器登录态」静默失效：
 * 1. `Local State` 在 User Data 根目录，不在 `<profile>/Local State`；
 * 2. `node:sqlite` 把 BLOB 返回成 Uint8Array，旧的 `Buffer.isBuffer` 判断把整库跳过；
 * 3. cookie 库 schema v24+ 的明文 = SHA256(host_key) + 值，不剥掉前缀会得到带
 *    不可打印字节的「伪 token」——请求直接抛错或 401。
 *
 * 这里用 node:crypto 自己造一条 v10 cookie，验证 decryptCookie 的形状约定。
 */

import { createCipheriv, createHash, randomBytes } from 'node:crypto';

import { decryptCookie } from '../lib/browser-credentials.mjs';

let passed = 0;
let failed = 0;

function check(name, condition, detail) {
  if (condition) {
    passed += 1;
    console.log(`  PASS  ${name}${detail ? ` — ${detail}` : ''}`);
  } else {
    failed += 1;
    console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

const key = randomBytes(32);
const nonce = randomBytes(12);

/** Chrome v10 形状：'v10' + nonce(12) + AES-256-GCM(明文) + tag(16)。 */
function seal(plain) {
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  const ciphertext = Buffer.concat([cipher.update(plain), cipher.final()]);
  return Buffer.concat([Buffer.from('v10', 'latin1'), nonce, ciphertext, cipher.getAuthTag()]);
}

console.log('[1] 新版库：host 摘要前缀被剥掉');
{
  const host = '.example.com';
  const token = 'eyJhbGciOiJIUzI1NiJ9.payload.sig';
  const digest = createHash('sha256').update(host).digest();
  const blob = seal(Buffer.concat([digest, Buffer.from(token, 'utf8')]));
  const plain = decryptCookie(blob, key, host);
  check('剥掉 32 字节 host 摘要', plain === token, JSON.stringify(plain));
  check('首字符就是 JWT 开头', typeof plain === 'string' && plain.startsWith('eyJ'));
}

console.log('[2] 旧版库：明文就是值本身');
{
  const token = 'plain-cookie-value';
  const blob = seal(Buffer.from(token, 'utf8'));
  const plain = decryptCookie(blob, key, '.example.com');
  check('没有前缀时原样返回', plain === token, JSON.stringify(plain));
}

console.log('[3] host 不匹配时不乱剥');
{
  const token = 'value-after-wrong-digest';
  const digest = createHash('sha256').update('.other.com').digest();
  const blob = seal(Buffer.concat([digest, Buffer.from(token, 'utf8')]));
  const plain = decryptCookie(blob, key, '.example.com');
  check('摘要对不上时保留原文（不误伤）', typeof plain === 'string' && plain.endsWith(token), JSON.stringify(plain?.slice(-token.length)));
}

console.log('[4] 无法解密的值返回 undefined');
{
  check('v20 app-bound 跳过', decryptCookie(Buffer.concat([Buffer.from('v20', 'latin1'), nonce, Buffer.alloc(64)]), key) === undefined);
  check('太短的值跳过', decryptCookie(Buffer.from('v10', 'latin1'), key) === undefined);
  const tampered = seal(Buffer.from('x', 'utf8'));
  tampered[tampered.length - 1] ^= 0xff;
  check('tag 被篡改时返回 undefined', decryptCookie(tampered, key) === undefined);
}

console.log('');
if (failed === 0) console.log(`ALL BROWSER-CREDENTIAL CHECKS PASSED (${passed})`);
else {
  console.log(`FAILED: ${failed} of ${passed + failed}`);
  process.exitCode = 1;
}
