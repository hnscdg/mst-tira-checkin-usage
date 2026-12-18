/**
 * 凭据获取：按用户选择的方式优先，失败静默降级到其余方式。
 *
 * 默认顺序是 本地客户端配置 → 浏览器授权，理由是越靠前越不需要
 * 用户动手、也越不容易泄露。但每个平台允许单独指定「优先用哪种」：
 * 有人不想让插件读本机磁盘，那就把授权设为第一优先。
 *
 * 关键设计：**首选方式只是优先，不是独占**。首选失败仍然尝试其余方式，
 * 否则一次授权失败就会让插件彻底不可用。
 */

import { readFile } from 'node:fs/promises';

import { clearCredential, credentialKeyOf, readCredential, writeGrantToken } from './keys.mjs';

/** 方式的展示名。 */
export const SOURCE_LABELS = {
  local: '本地客户端',
  authorization: '浏览器授权',
};

/** 固定顺序，用于「首选之外」的降级排列。 */
const FALLBACK_ORDER = ['local', 'authorize'];

export function createCredentialChain({ credentials, authorization, platform, localPaths = [], extractLocal, resolveLocal, preferredMethod }) {
  const key = credentialKeyOf(platform);

  return {
    key,
    platform,

    /** 当前首选的获取方式；未设置时用固定顺序的第一个。 */
    preferred() {
      const value = preferredMethod?.();
      return ['local', 'authorize'].includes(value) ? value : FALLBACK_ORDER[0];
    },

    /**
     * 按「首选 → 其余」的顺序取一个可用 token。
     * @returns {Promise<{token: string, source: string, extra?: object} | undefined>}
     */
    async resolve() {
      for (const method of this.order()) {
        const resolved = await this.tryMethod(method);
        if (resolved !== undefined) return resolved;
      }
      return undefined;
    },

    /** 首选在前，其余按固定顺序补齐，不重复。 */
    order() {
      const preferred = this.preferred();
      return [preferred, ...FALLBACK_ORDER.filter((method) => method !== preferred)];
    },

    /** 只尝试一种方式。 */
    async tryMethod(method) {
      if (method === 'local') return this.readLocal();
      // authorize 从 DSH 凭据库读授权记录。
      return readCredential(credentials, platform);
    },

    /** 只探测本地客户端，不触碰授权流程。 */
    async readLocal() {
      if (typeof resolveLocal === 'function') {
        const resolved = await resolveLocal();
        if (resolved !== undefined) return resolved;
      }
      if (localPaths.length === 0) return undefined;
      for (const path of localPaths) {
        const text = await readTextFile(path);
        if (text === undefined) continue;
        const resolved = extractLocal?.(text, path);
        if (typeof resolved === 'string' && resolved !== '') return { token: resolved, source: 'local' };
        if (typeof resolved === 'object' && resolved !== null && typeof resolved.token === 'string' && resolved.token !== '') {
          return { token: resolved.token, source: 'local', ...(resolved.extra === undefined ? {} : { extra: resolved.extra }) };
        }
      }
      return undefined;
    },

    /** 当前可用性摘要，供界面显示，不含 token 本身。 */
    async describe() {
      const resolved = await this.resolve();
      return {
        configured: resolved !== undefined,
        source: resolved?.source,
        sourceLabel: resolved === undefined ? undefined : SOURCE_LABELS[resolved.source] ?? resolved.source,
        preferred: this.preferred(),
        credentialKey: key,
        methods: this.methods(),
      };
    },

    /** 该平台可用的获取方式，界面据此渲染下拉框。 */
    methods() {
      const methods = [];
      if (localPaths.length > 0) methods.push('local');
      methods.push('authorize');
      return methods;
    },

    async clear() {
      await clearCredential(credentials, platform);
    },

    /** 授权流程回调里用，落成 grant 记录。 */
    async commitGrant(token, extra) {
      await writeGrantToken(credentials, platform, token, extra);
    },

    /**
     * 注册浏览器授权流程。
     *
     * 由 DSH 驱动浏览器授权：notify 一个授权页 URL，然后等用户把回调里的
     * 凭证交回来（多数平台没有开放 OAuth，按「先给链接、再要凭证」处理）。
     */
    registerFlow(spec = {}) {
      if (authorization?.registerFlow === undefined) return () => {};

      if (typeof spec.authorizeUrl !== 'string' || spec.authorizeUrl === '') return () => {};
      const methods = [{ id: 'authorize', label: '浏览器授权' }];

      const controller = this;
      let dispose;
      try {
        dispose = authorization.registerFlow({
          key,
          label: spec.label ?? platform,
          methods,
          async run(session) {
            session.notify({
              message: `在浏览器完成 ${spec.label ?? platform} 登录，然后回到这里提交回调中的凭证。`,
              url: spec.authorizeUrl,
            });
            const value = await session.prompt({
              kind: 'secret',
              message: '提交授权回调中的凭证（token 或 code）',
              placeholder: spec.placeholder ?? 'token / code',
            });
            await session.commit({ kind: 'grant', payload: { token: value.trim(), via: 'authorize' } });
          },
        });
      } catch {
        // DUPLICATE_FLOW 等冲突不该让插件起不来。
        return () => {};
      }

      controller.disposeFlow = typeof dispose === 'function' ? dispose : () => {};
      return controller.disposeFlow;
    },
  };
}

async function readTextFile(path) {
  try {
    return await readFile(path, 'utf8');
  } catch {
    return undefined;
  }
}
