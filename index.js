/**
 * mst-tira-checkin-usage — Host half.
 *
 * 一个插件同时做三件事：
 * 1. **签到**：每个平台一个适配器，统一由 `lib/engine.mjs` 调度（每天一次、
 *    首发随机错开、失败退避、设备锁判定）。
 * 2. **用量**：只读查询积分与领取状态，供侧栏面板显示。
 * 3. **模型接入**：把各平台注册成 DSH 的模型 provider，可以直接选用。
 *
 * 凭据从不经过本文件：`ctx.credentials` 负责存储，`ctx.authorization` 负责
 * 浏览器授权。本插件只保留「三级回退顺序」这一个策略。
 *
 * 路由挂在 `/mst-tira` 下，位于 DSH 网关之后，因此不再自己写鉴权——
 * 未登录的请求在进入 handler 之前就已经被拒。
 */

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

import { createAutoCheckin } from './lib/engine.mjs';
import { buildRegistry } from './lib/registry.mjs';
import { readProgress, writeProgress } from './lib/store.mjs';

const ROUTE_PREFIX = '/mst-tira';
const DEFAULT_SETTINGS = { autoCheckin: false, autoCheckinMinuteOfDay: 9 * 60, overrides: {}, authMethods: {} };

export const inject = ['webServer'];

export function apply(ctx) {
  const logger = ctx.logger;
  const dshHome = process.env.DSH_HOME ?? join(homedir(), '.dsh');
  const settingsPath = join(dshHome, '.mst-tira-checkin-usage.json');

  const credentials = optional('credentials');
  const authorization = optional('authorization');

  const registry = buildRegistry({ credentials, authorization, logger });

  function optional(name) {
    try {
      return ctx.get(name);
    } catch {
      return undefined;
    }
  }

  /* ---------------------------------------------------------------- 设置 */

  let cachedSettings;

  async function loadSettings() {
    if (cachedSettings !== undefined) return cachedSettings;
    try {
      const parsed = JSON.parse(await readFile(settingsPath, 'utf8'));
      cachedSettings = { ...DEFAULT_SETTINGS, ...parsed };
    } catch {
      cachedSettings = { ...DEFAULT_SETTINGS };
    }
    return cachedSettings;
  }

  async function saveSettings(patch) {
    const merged = { ...(await loadSettings()), ...(patch ?? {}) };
    cachedSettings = merged;
    // 端点和获取方式都立即生效，不需要重启插件。
    registry.setOverrides(merged.overrides);
    registry.setAuthMethods(merged.authMethods);
    try {
      await mkdir(dirname(settingsPath), { recursive: true });
      await writeFile(settingsPath, JSON.stringify(merged, null, 2), 'utf8');
    } catch (error) {
      logger?.warn?.('mst-tira-checkin-usage: 设置写入失败', error);
    }
    return merged;
  }

  // 启动时把已保存的设置灌进注册表；失败按「全默认」处理。
  void loadSettings().then(
    (settings) => {
      registry.setOverrides(settings.overrides);
      registry.setAuthMethods(settings.authMethods);
    },
    () => {
      registry.setOverrides({});
      registry.setAuthMethods({});
    },
  );

  /* ------------------------------------------------------------ 授权流程 */

  ctx.effect(() => registry.registerFlows(), 'mst-tira-checkin-usage: authorization flows');

  /* -------------------------------------------------------------- 模型接入 */

  if (optional('llm') !== undefined) {
    ctx.effect(() => registry.registerModels(ctx, ctx.get('llm')), 'mst-tira-checkin-usage: model providers');
  }

  /* ---------------------------------------------------------------- 签到循环 */

  // 每 5 分钟醒一次就够了：引擎自己判断「今天跑没跑」「到没到退避时间」，
  // 醒得比这更频繁只会白白读一次进度文件。
  const engine = createAutoCheckin({
    enabled: () => false, // 由 settings 决定，见下方 tick
    now: () => Date.now(),
    read: () => readProgress(dshHome, 'trae'),
    write: (state) => writeProgress(dshHome, 'trae', state),
    run: async () => registry.checkinAll(),
  });

  ctx.effect(() => {
    const timer = setInterval(async () => {
      const settings = await loadSettings();
      if (settings.autoCheckin !== true) return;
      // 用引擎同一套判定，避免自动和手动两条路径行为不一致。
      await engine.tick();
    }, 5 * 60 * 1000);
    return () => {
      clearInterval(timer);
      engine.stop();
    };
  }, 'mst-tira-checkin-usage: auto check-in timer');

  /* ------------------------------------------------------------------ 路由 */

  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: 'prefix',
        path: ROUTE_PREFIX,
        handler: async (req, res) => {
          try {
            const url = new URL(req.url ?? '/', 'http://local');
            const path = url.pathname.replace(/^\/mst-tira\/?/, '');
            const id = url.searchParams.get('id') ?? '';

            if (req.method === 'GET' && path === 'summary') {
              return json(res, 200, await registry.summary());
            }

            if (req.method === 'POST' && path === 'checkin') {
              if (id === '') return json(res, 400, { error: '缺少平台 id' });
              return json(res, 200, { row: await registry.checkin(id) });
            }

            if (req.method === 'POST' && path === 'checkin-all') {
              return json(res, 200, { rows: await registry.checkinAll() });
            }

            if (req.method === 'DELETE' && path === 'credential') {
              if (id === '') return json(res, 400, { error: '缺少平台 id' });
              await registry.clearCredential(id);
              return json(res, 200, { ok: true });
            }

            if (req.method === 'GET' && path === 'settings') {
              return json(res, 200, await loadSettings());
            }

            if (req.method === 'POST' && path === 'settings') {
              const body = await readJson(req);
              return json(res, 200, await saveSettings(body));
            }

            return json(res, 404, { error: '接口不存在' });
          } catch (error) {
            const status = typeof error?.status === 'number' ? error.status : 500;
            return json(res, status, { error: error?.message ?? '服务内部错误' });
          }
        },
      }),
    'mst-tira-checkin-usage: routes',
  );
}

/* -------------------------------------------------------------------- 工具 */

function json(res, status, body) {
  res.statusCode = status;
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.setHeader('cache-control', 'no-store');
  res.end(JSON.stringify(body));
}

async function readJson(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    // 64 KiB 足够放下一个 token 和一小段设置；再大就不是我们的请求。
    if (size > 65_536) throw Object.assign(new Error('请求体过大'), { status: 413 });
    chunks.push(chunk);
  }
  if (chunks.length === 0) return {};
  const text = Buffer.concat(chunks).toString('utf8');
  if (text.trim() === '') return {};
  try {
    return JSON.parse(text);
  } catch {
    throw Object.assign(new Error('请求体不是合法 JSON'), { status: 400 });
  }
}
