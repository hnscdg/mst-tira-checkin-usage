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

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

import { createAutoCheckin } from './lib/engine.mjs';
import { createQingyanRateManager } from './lib/qingyan-rates.mjs';
import { QINGYAN_MODELS, measureQingyanCredit } from './lib/adapters/qingyan-chat.mjs';
import { migrateLegacyCredentialKeys } from './lib/credentials/migrate.mjs';
import { buildRegistry } from './lib/registry.mjs';
import { readProgress, writeProgress } from './lib/store.mjs';

const ROUTE_PREFIX = '/mst-tira';
const DEFAULT_SETTINGS = { autoCheckin: false, autoCheckinMinuteOfDay: 9 * 60, overrides: {}, authMethods: {} };

/**
 * 自动签到的检查间隔：8 小时。
 *
 * 原来是 5 分钟一次。上游（尤其网页版私有接口）把频繁轮询当成异常调用，
 * 商汤小浣熊会直接回 `200109` 把账号临时停用，所以拉长到 8 小时：
 * 一天仍有三次机会，足够覆盖「今天还没签」和一次重试，
 * 又不会让一个闲置的面板整天打上游。
 */
const AUTO_CHECKIN_INTERVAL_MS = 8 * 60 * 60 * 1000;

export const inject = ['webServer'];

export function apply(ctx) {
  const logger = ctx.logger;
  const dshHome = process.env.DSH_HOME ?? join(homedir(), '.dsh');
  const settingsPath = join(dshHome, '.mst-tira-checkin-usage.json');

  /*
   * 先修历史遗留。
   *
   * 早先版本把凭据写成 `mst-tira-checkin:qingyan`，DSH 的凭据库只认
   * `<scope>/<id>`：读到不认识的 key 就整份文件拒绝加载，凭据服务起不来，
   * 桌面端在 welcome 阶段读凭据失败 —— 表现是 DSH 每次启动都崩。
   *
   * 这里把旧 key 就地改名（记录内容不动，凭据不丢）。当次启动救不回来，
   * 因为凭据服务先失败；下一次启动就正常了。
   */
  void migrateLegacyCredentialKeys(dshHome).then(
    (result) => {
      if (result.migrated === true) {
        logger?.warn?.(
          `mst-tira-checkin-usage: 已修复 ${result.keys.length} 条旧格式凭据记录（${result.keys.join('、')}）；请重启一次 DSH`,
        );
      }
    },
    (error) => {
      logger?.warn?.('mst-tira-checkin-usage: 凭据记录修复失败', error);
    },
  );

  /*
   * 宿主服务要「用到时再取」，不能在 apply 阶段取死。
   *
   * cordis 的 ctx.get() 只返回已经 ACTIVE 的服务：插件 apply 的那一刻，
   * 凭据服务 / 授权服务未必就绪，取早了拿到的是 undefined，而且之后
   * 再也不会更新 —— 表现就是「登录按钮点了没反应」。
   */
  const service = (name) => {
    try {
      return ctx.get(name);
    } catch {
      return undefined;
    }
  };

  /**
   * 清言模型积分消耗的实测管理器。
   *
   * 上游不给 per-model 倍率（Trae 的 `consumption_rate.rate` 清言没有对应字段），
   * 所以只能自己量：发一条固定探针，比对前后的积分余额。
   * 声明在 registry 之前是因为要用它的 labelMap，赋值在之后（闭包里晚取）。
   */
  let qingyanRates;

  const registry = buildRegistry({
    credentials: () => service('credentials'),
    authorization: () => service('authorization'),
    logger,
    qingyanCreditLabels: async () => (qingyanRates === undefined ? {} : qingyanRates.labelMap()),
    // 上游风控冷却（如小浣熊 200109）存在这里，重启后仍然生效。
    dshHome,
  });

  qingyanRates = createQingyanRateManager({
    dshHome,
    models: QINGYAN_MODELS,
    logger,
    credentialOf: async () => registry.entry('qingyan')?.chain.resolve(),
    measure: async (model, credential) => measureQingyanCredit({ credential, assistantId: model.assistantId }),
  });

  /**
   * 等宿主服务就绪再做事。
   *
   * 优先用 ctx.inject（cordis 会等依赖到位再跑回调，服务换了还会重跑）；
   * 它不可用时退回轮询。两种方式都不阻塞插件加载：服务永远不来，
   * 结果只是不注册而已。
   */
  function whenService(name, callback) {
    if (typeof ctx.inject === 'function') {
      try {
        ctx.inject([name], () => callback());
        return;
      } catch {
        // 退回轮询。
      }
    }
    let attempts = 0;
    const timer = setInterval(() => {
      attempts += 1;
      if (service(name) === undefined) {
        // 两分钟还没来就别再空转了。
        if (attempts >= 60) {
          clearInterval(timer);
          logger?.warn?.(`mst-tira-checkin-usage: 宿主服务 ${name} 始终不可用`);
        }
        return;
      }
      clearInterval(timer);
      callback();
    }, 2000);
    ctx.effect(() => () => clearInterval(timer));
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

  // 授权流程等授权服务就绪后再注册；服务不来也没关系，面板会走自带兜底。
  whenService('authorization', () => registry.registerFlows());

  /* -------------------------------------------------------------- 模型接入 */

  // 模型接入同理：等 llm 服务就绪再注册 provider。
  whenService('llm', () => {
    const llm = service('llm');
    if (llm === undefined) return;
    registry.registerModels(ctx, llm);
    // 模型积分消耗：缓存过期就实测一次（实测会发探针消息、删掉自建会话）。
    void qingyanRates
      .refreshIfStale()
      .then((changed) => {
        if (changed === true) ctx.emit?.('llm/models-updated', 'mst-qingyan');
      })
      .catch(() => {});
  });

  /* ---------------------------------------------------------------- 签到循环 */

  // 每 8 小时醒一次：引擎自己判断「今天跑没跑」「到没到退避时间」。
  // 拉长间隔是为了不把上游风控喂饱 —— 见 AUTO_CHECKIN_INTERVAL_MS 的说明。
  const engine = createAutoCheckin({
    enabled: () => false, // 由 settings 决定，见下方 tick
    now: () => Date.now(),
    read: () => readProgress(dshHome, 'trae'),
    write: (state) => writeProgress(dshHome, 'trae', state),
    // done 是今天已经领完的平台：交给注册表跳过，不重复请求。
    run: async (done) => registry.checkinAll(done),
  });

  ctx.effect(() => {
    const timer = setInterval(async () => {
      const settings = await loadSettings();
      if (settings.autoCheckin !== true) return;
      // 用引擎同一套判定，避免自动和手动两条路径行为不一致。
      await engine.tick();
    }, AUTO_CHECKIN_INTERVAL_MS);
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

            /* 授权：面板自己当界面，所以登录就发生在面板里。 */

            if (req.method === 'POST' && path === 'authorize') {
              const body = await readJson(req);
              const target = typeof body.id === 'string' && body.id !== '' ? body.id : id;
              if (target === '') return json(res, 400, { error: '缺少平台 id' });
              return json(res, 200, await registry.authorize(target));
            }

            if (req.method === 'GET' && path === 'authorize') {
              if (id === '') return json(res, 400, { error: '缺少平台 id' });
              return json(res, 200, registry.authorizationView(id));
            }

            if (req.method === 'POST' && path === 'authorize/answer') {
              const body = await readJson(req);
              const target = typeof body.id === 'string' && body.id !== '' ? body.id : id;
              if (target === '') return json(res, 400, { error: '缺少平台 id' });
              return json(res, 200, registry.answerAuthorization(target, body.value));
            }

            if (req.method === 'POST' && path === 'authorize/cancel') {
              const body = await readJson(req);
              const target = typeof body.id === 'string' && body.id !== '' ? body.id : id;
              if (target === '') return json(res, 400, { error: '缺少平台 id' });
              return json(res, 200, registry.cancelAuthorization(target));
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
              const before = await loadSettings();
              const saved = await saveSettings(body);
              // 刚打开自动签到时立刻跑一次：签到间隔是 8 小时，否则要等到下一轮才首签。
              if (before.autoCheckin !== true && saved.autoCheckin === true) void engine.tick();
              return json(res, 200, saved);
            }

            if (req.method === 'POST' && path === 'restart') {
              const result = restartHost();
              if (!result.ok) return json(res, 501, { error: result.message });
              return json(res, 200, { ok: true, message: 'DSH 即将重启' });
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

/* -------------------------------------------------------------- 重启 DSH */

/**
 * 找出当前 DSH 的 exe：优先用正在运行的进程自己的路径，
 * 退回 LocalAppData / Program Files 的默认安装位置。找不到就不重启——
 * 先杀进程再启动一个不存在的路径会让 DSH 直接消失。
 */
function resolveDshExecutable() {
  const execPath = typeof process.execPath === 'string' ? process.execPath : '';
  if (/deepseek\s*harness\.exe$/iu.test(execPath) && existsSync(execPath)) return execPath;
  const candidates = [
    join(process.env.LOCALAPPDATA ?? '', 'Programs', 'DeepSeek Harness', 'DeepSeek Harness.exe'),
    join(process.env.ProgramFiles ?? '', 'DeepSeek Harness', 'DeepSeek Harness.exe'),
    join(process.env['ProgramFiles(x86)'] ?? '', 'DeepSeek Harness', 'DeepSeek Harness.exe'),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return undefined;
}

/**
 * 重启 DSH 应用与 Host。
 *
 * 插件没有官方的重启 API，但 Host 侧能拉起独立进程。这里 spawn 一个 detached
 * 的 PowerShell：先睡 1.5 秒让 HTTP 响应回到前端，再 taskkill 掉所有
 * DeepSeek Harness 进程，最后重新启动 exe。
 *
 * 用 detached + unref 让它脱离宿主进程组，否则杀 DSH 时会把自己也带走。
 * 返回 `{ ok: false, message }` 时调用方不应再提示「即将重启」。
 */
function restartHost() {
  const exe = resolveDshExecutable();
  if (exe === undefined) {
    return { ok: false, message: '找不到 DeepSeek Harness 可执行文件，无法自动重启；请手动重启 DSH。' };
  }
  // 内联 PowerShell：延迟 → 杀进程 → 重启。用 -NoProfile 避免加载用户配置拖慢。
  const quoted = exe.replace(/'/gu, "''");
  const ps = [
    'Start-Sleep -Milliseconds 1500;',
    'Stop-Process -Name "DeepSeek Harness" -Force -ErrorAction SilentlyContinue;',
    'Start-Sleep -Milliseconds 800;',
    `Start-Process -FilePath '${quoted}';`,
  ].join(' ');
  try {
    const child = spawn('powershell.exe', ['-NoProfile', '-Command', ps], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    });
    child.unref();
    logger?.warn?.('mst-tira-checkin-usage: 已触发 DSH 重启');
    return { ok: true };
  } catch (error) {
    logger?.warn?.('mst-tira-checkin-usage: 重启触发失败', error);
    return { ok: false, message: `重启触发失败：${error?.message ?? error}` };
  }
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
