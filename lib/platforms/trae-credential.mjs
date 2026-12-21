/*
 * Trae 本地登录态：只供签到与积分接口读取，不依赖聊天适配器。
 * 只读客户端 storage.json；解密失败时让凭据链降级到授权记录。
 */
import { createDecipheriv, createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

const SALT_A = Uint8Array.from([82,9,106,213,48,54,165,56,191,64,163,158,129,243,215,251,124,227,57,130,155,47,255,135,52,142,67,68,196,222,233,203,84,123,148,50,166,194,35,61,238,76,149,11,66,250,195,78,8,46,161,102,40,217,36,178,118,91,162,73,109,139,209,37]);
const SALT_B = Uint8Array.from([31,221,168,51,136,7,199,49,177,18,16,89,39,128,236,95,96,81,127,169,25,181,74,13,45,229,122,159,147,201,156,239,160,224,59,77,174,42,245,176,200,235,187,60,131,83,153,97,23,43,4,126,186,119,214,38,225,105,20,99,85,33,12,125]);
const SALT_C = Uint8Array.from([191,192,216,250,122,246,220,97,31,254,98,27,8,72,71,176,135,99,96,18,127,101,203,104,211,102,191,125,37,72,150,156,51,229,121,35,17,153,141,177,110,131,150,128,172,255,254,6,18,140,55,62,236,249,135,64,135,12,117,4,89,149,168,209]);
const SALT_D = Uint8Array.from([246,204,26,232,232,70,129,109,223,146,169,242,23,241,105,145,50,196,165,42,254,120,3,54,244,207,209,85,53,6,138,106,175,148,31,204,186,186,165,182,87,142,49,10,39,110,26,154,86,56,173,125,18,64,198,225,99,99,83,82,191,134,76,170]);
const AUTH_KEY = 'iCubeAuthInfo://icube.cloudide';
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

/** 本机 Trae CN 登录态；只读，不落盘。 */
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
