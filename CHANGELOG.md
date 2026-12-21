# 变更记录

本文件记录插件的重要变更；版本号遵循语义化版本。

## [0.4.0] - 2026-12-21

### 移除

- 移除所有平台的模型对话接入：不再注册 DSH LLM adapter、可配置 provider 或模型发现，不再发送清言模型积分探针；侧栏移除模型入口、对话/模型目录地址、按当前模型显示积分的控件。平台只保留签到、积分及对应凭据链。历史模型源码、模型适配器与探针已从仓库删除（含 `lib/adapters/*-chat.mjs`、`lib/chat-stream.mjs`、`lib/platforms/autoclaw.mjs` 与 `scripts/probe-model*.mjs`），npm 发布文件清单也不再包含这些路径。
- 移除 AutoClaw 平台接入：签到需客户端签名，无法在插件中完成；侧栏不再展示该平台，也不再查询其积分或读取其本地登录态。已有宿主凭据与历史设置不自动删除。
- 移除 WorkBuddy 平台接入：客户端登录态由它自己加密保存，插件读取的 `~/.dsh/workbuddy-vault` 需 `dsh-connect-workbuddy` 写入（本机不存在），浏览器 `codebuddy.cn` cookie 为 app-bound v20 加密无法解密；2026-12-21 实测确认读取不出。删除 `lib/platforms/workbuddy.mjs`、平台目录条目与相关测试，平台数改为五个。
- **移除 TeleAgent（星辰 / 中国电信）通道**：该通道的第三方调用触发上游风控，账号被
  限制 / 封停。为避免继续触发平台风控、保住账号可用，删除平台目录项、`mst-teleagent`
  模型 provider、注册表分支，以及 `lib/platforms/teleagent.mjs` 与
  `lib/adapters/teleagent-chat.mjs`；并已就此向平台提交书面说明与保证书。
  其余平台（Trae / MiniMax Code / DuMate / 智谱清言 / 商汤小浣熊）不受影响。

### 调整

- 余额仅从积分接口展示，查询失败单独显示原因，不以签到奖励代替余额。Trae 本地登录态读取从聊天适配器拆出，保留签到和积分功能。
- 插件设置只保留 `autoCheckin`、`autoCheckinMinuteOfDay`、`overrides`、`authMethods` 四个字段，历史设置文件里的其它顶层字段（含旧对话/模型目录地址）不再写回。
- 市场索引条目 `docs/market/index-entry.json` 的描述与关键词与 `entry.yml` 对齐：只描述签到与积分，去掉 model provider 表述、已移除的 AutoClaw 与 `llm` 关键词。
- 商汤小浣熊支持直接读桌面客户端登录态：`~/.office-raccoon/agent/config/auth.json` 的明文 `access_token`（JWT）作为本地凭据，用 Bearer 查积分、用 desktop 客户端头发登录心跳；过期 JWT 自动跳过，降级到浏览器授权或粘贴 `xhx_token`。

### 新增

- **登录后自动读取浏览器登录态**：点「登录」打开页面后，插件自动去 Chrome / Edge /
  Tabbit 的 cookie 库（DPAPI 解密）与 Local Storage leveldb 里找令牌（清言 / DuMate /
  商汤小浣熊），读到直接提交，不再要人翻开发者工具。cookie 库被浏览器独占锁住时退回
  localStorage；都读不到才退回手动粘贴。

### 修复

- **Trae 积分地址被测试污染**：`adapter-test` 的 `/settings` 测试把 `overrides.trae.usageUrl`
  写成 `https://example.invalid/credits` 并落到用户真实设置，导致积分一直请求失败；
  已清理该覆盖，并让测试在临时 `DSH_HOME` 下运行。
- **MiniMax Code 缺少 `authHeaders`**：删除模型代码时误删 `Bearer` 基础头，通用用量
  路径抛 `spec.authHeaders is not a function`；已补回，签名头仍由 `minimaxRequest` 叠加。
- **AutoClaw「已登录但积分报用户未登录」**：客户端升级 / 双版本并存时，插件只读旧目录
  `%APPDATA%\AutoClaw-official\accounts\*.enc`（access token 已过期），实际在用的
  `%APPDATA%\AutoClaw\auth.json` 读不到；且该 token 自带 `Bearer ` 前缀又被拼一层，
  上游回 `410000`。现在两个目录都读、`account-credentials.enc` 与 `auth.json`/`token-cache.json`
  两种格式都解，按 JWT `exp` 优先选未过期的令牌。

## [0.3.3] - 2026-12-20

### 移除

- **移除 TeleAgent 的模型使用**：官方对非客户端调用模型接口有限流/封号限制，
  继续接入模型会让账号面临被封风险。不再注册 `mst-teleagent` provider，
  平台目录里 `endpoints.chat/models` 置空，删除 `lib/adapters/teleagent-chat.mjs`；
  签到与积分（低频只读的业务接口）保留，模型使用请下载官方 App / 客户端。
  README、市场条目文案同步补上封号说明。

### 变更

- **面板平台列表按能力分组**：能注册模型的平台排在上组（强调色标题），
  只能签到/查积分的排在下组（中性色标题 + 分隔线），并各自带一行说明，
  避免把不提供模型的平台误当成"待配置模型"。

## [0.3.2] - 2026-12-20

### 新增

- **重新接入商汤小浣熊的签到与积分（不提供模型）**：每日额度由服务端 00:00（北京时间）
  自动发放，插件用登录心跳（`/api/web/auth/v1/devices_current_heartbeat`）确认到账并把
  额度有效期续到 7 天；积分余额（`/api/web/points/v1/balance`）与流水可查。
  **不注册模型 provider**：官方对非客户端请求做了限制，从插件这类非官方客户端调用
  模型接口会被限流甚至封号（本账号 2026-12-19 曾被回封，HTTP 429 + 200109），
  模型使用请下载官方 App / 客户端；积分查询与登录心跳是只读/低频请求，不受该限制。
  `package.json` 补声明 `engines.dsh >= 0.2.3`（注册 HTTP 路由的准入要求，
  移除市场条目里的路由准入披露说明）。

### 修复

- **「登录」按钮对本地优先平台形同虚设**：点了只会发起浏览器授权流程，但 MiniMax Code /
  AutoClaw 这类「本地客户端优先」的平台，粘贴的 token 永远轮不到使用（本地读取覆盖它），
  用户以为登录了实际没生效。现在按钮按三级顺序走：**先读本地客户端登录态**（读到即刷新面板，
  不开页面不弹输入框）→ **读不到才走授权粘贴**（提示查找本地 token）→ **两条路都没拿到
  才提示去客户端内重新登录**。宿主新增 `POST /mst-tira/refresh-local` 只读本地登录态。

## [0.3.1] - 2026-12-19

### 移除

- **移除商汤小浣熊（RaccoonWork）通道**：官方已回封账号，继续接入没有意义。
  删除平台目录项、`mst-xiaohuanxiong` provider 注册、`lib/platforms/xiaohuanxiong.mjs`
  平台模块，以及 README / 市场条目文案里的相关说明。注册表里的 restricted 冷却机制
  保留（它与平台无关，任何平台返回受限错误时仍然生效）。冷却表测试改为只测通用表行为。

### 修复

- **WorkBuddy「一个请求就截断」的第二个根因**：`workbuddy-chat.mjs` 的 `prepareBody`
  把 DSH 的扁平 tools（`{name, description, parameters}`）**原样**塞进请求体，而上游
  要 OpenAI 形状（`{type:'function', function:{…}}`）。实测（2026-12-19，真实上游）：
  扁平形状虽然回 200，但模型行为退化——153 个工具调用块、0 正文、`finish=length`
  顶满 max_tokens，在 DSH 里就是「说一句然后截断」。declarative / teleagent / trae
  适配器都做了重映射，唯独 WorkBuddy 漏了。现在按同一口径重映射，adapter-test
  新增形状断言。此前「正文里的工具标记」修复（gate 传递 + 攒包）保留，两者叠加。

- **WorkBuddy「问一句、一串代码就结束」**：两处一起修。
  1. `BaseChatAdapter.stream()` 收尾时调用 `finishChunks(state)` 没有传 gate
     （本次请求声明的工具白名单），长上下文下 hy4flash 把工具调用写成正文标记
     （`<tool_calls:ID>…`）时无法还原成结构化调用：标记原样当正文、turn 直接
     completed、工具从未执行。现在基类与清言专用适配器一致地传 gate，命中白名单的
     标记还原成真实工具调用。
  2. 只修还原还不够：标记会随 `text-delta` 实时发给用户（DSH 的 BlockAssembler
     以 `block-end` 的文本为准替换增量，最终消息虽干净，但过程已经闪给用户）。
     现在声明了工具的请求里，正文先攒包：开头不是 `<` 的部分直接放行，疑似标记的
     留到流结束统一还原 —— 全程不再泄漏标记。
  adapter-test 新增基类传 gate + 攒包的回归断言（标记还原、正文剔除、按工具调用
  收尾、未声明工具不还原）。

### 测试与文档

- `npm run build` 在 `client.js` 被运行中的 DSH 占用（EPERM）时自动构建到
  `client.js.new` 并提示重启后替换，不再直接失败；
- **移除「重启 DSH」按钮与整条链路**：按钮从未显示、点击无反应（GUI 服务进程不是
  「DeepSeek Harness」进程名，按进程名杀不到它），排查后仍不可靠，直接删除：前端
  `restartDsh` API / 按钮 / i18n 文案，宿主 `POST /mst-tira/restart` 路由与
  `restartHost()` / `resolveDshExecutable()` 一并移除。宿主代码改动的生效方式改为
  手动重启 DSH（README 已说明）。
- adapter-test 移除小浣熊目录/解析/心跳断言，restriction-test 改为只测通用冷却表；
- README / 市场条目文案移除商汤小浣熊，版本说明改为 0.3.1。

## [0.3.0] - 2026-12-19

### 新增

- **商汤小浣熊模型接入**：对话端点 `/api/web/llm/v2/chat/completions` 为 OpenAI 兼容格式，
  2026-12-19 实测三个模型均返回标准 `chat.completion`：GLM-5.3 Flash（`sn-glm-5-3-flash`）、
  小浣熊 Agent（`raccoon-090dd3`）、DeepSeek V4.1 Flash（`sn-deepseek-v4-1-flash-1017`）。
  上游无模型目录接口（404），改由内置 `XHX_MODELS` 提供；注册进 provider 目录与模型发现。
  原先「协议未验证、本轮不接入」的判断据此推翻。

- **「重新加载插件」按钮**：签到与用量页面顶部新增按钮，点击走 DSH 前端标准整页重载
  （`location.reload()`，与宿主 `reloadPage` 一致），用于应用最新的 client.js。宿主 index.js
  的改动仍需重启 DSH，按钮 title 已说明。

- **「重启 DSH」按钮**：设置区新增重启按钮（带二次确认），点后调 Host 路由 `POST /mst-tira/restart`。
  Host 侧 spawn 一个 detached PowerShell：延迟 1.5 秒让响应返回，`Stop-Process` 掉所有
  `DeepSeek Harness` 进程，再 `Start-Process` 重新拉起 exe。用于让宿主 lib/ 改动生效——
  这是前端「重新加载插件」按钮做不到的（那个只重载 client.js）。

- **商汤小浣熊（RaccoonWork）平台接入**：积分余额（`/api/web/points/v1/balance`）与流水
  （`/api/web/points/v2/bills`）查询；「签到」= 登录心跳
  （`/api/web/auth/v1/devices_current_heartbeat`）确认每日额度到账并续期 7 天。
  凭据为登录后的 `xhx_token`（或整串 cookie），面板粘贴即可。
- **小浣熊模型清单**：记录网页真实模型值 `sensenova-u1-pro` / `sensenova-u1.6` /
  `sensenova-u1.5-lite`；office agent 对话协议未验证，暂不注册模型 provider，
  避免把未测协议冒充可用。

### 修复

- **「重启 DSH」不再写死本机路径**：改用 `process.execPath`（须为 `DeepSeek Harness.exe`）或
  LocalAppData / Program Files 下的默认安装位解析可执行文件；解析不到时返回 501 并提示手动重启，
  不再「先杀掉 DSH 再启动一个不存在的路径」。

- **Trae 4011 归因纠正（实测复核）**：13 个 function（`solo_work_remote` / `solo_work_lite` /
  `solo_agent` / `solo_agent_remote` / `chat_v3` / `solo_coder` / `chat` / `code_chat` /
  `doc_chat` / `web_chat` / `inline_chat` / `solo_work` 等）在同一令牌下全部返回
  `4011 exceeded the rate limit`，间隔 20 秒与跨 1 小时复测不变；用 `ExchangeToken` 换新令牌后
  结果相同；`dsh-connect-trae` 状态文件里的 `userId` 与本机相同、用的是同一批端点。结论是
  **账号级 SOLO 通道限流**，与「通道选错」「令牌陈旧」「客户端已改 v5」无关。`classifyTraeError`
  据此改写提示，通道顺序与默认 function 对齐 `dsh-connect-trae`（`solo_work_lite`），并新增
  `1001` 鉴权失败的单独归类。README 增加完整证据链（含 `create_agent_task` 因提示词模板加密
  而不可复现的记录）。

- **Trae 模型一直提示「重试中/限流」**：默认通道改为客户端实际在用的 `solo_agent_remote`；
  上游 `4011` 不再伪装成 HTTP 429 自动重试（也不再有 30 秒自我冷却），改为明确的
   「上游限流」提示；`1005` 标为套餐限制（带 plan 号），`4001` 标为参数错误。
  （2026-12-19 复核：当时「客户端已改用 `/api/agent/v5/generate`、旧通道被限流」的推断不成立，
  `4011` 是账号级限流，详见上方最新一条与 README 的实证小节。）

- **请求频率降到 8 小时一轮**：自动签到与输入框积分读数原先都是 5 分钟一轮，一天近 300 次上游请求，
  叠加「换窗口就重拉」，正是上游把这些调用判成异常的形状。现在签到引擎每 8 小时醒一次
  （当天签完即停），积分读数也改为 8 小时、窗口聚焦只在超时后才重拉；刚打开自动签到会立即跑一轮。

- **小浣熊 `429` / `200109` 视为「账号受限」而不是可重试的失败**：上游回
  `{"error":{"code":200109,"message":"检测到异常调用或非官方客户端访问，账号已临时限制使用"}}`
  时，插件不再退避重试、也不伪装请求头（换头只会加重判定），而是记下解禁时间（按 6 小时保守估算），
  冷却期内签到与积分**一个请求都不发**，面板显示「账号受限 · 预计 HH:MM 解除」并禁用签到按钮。
  冷却记录存 `~/.dsh/.mst-tira-restrictions.json`（只有解禁时间与说明，无凭据），重启后仍生效。

### 移除

- **移除 Tabbit 通道**：IM 模型与浏览器环境限制无法在插件内解决，删除平台目录项、provider 注册、Tabbit 平台/适配器模块与专属脚本；README 与市场文案同步移除。

### 测试与文档

- adapter-test 新增 Trae 通道与错误分类断言，新增小浣熊目录、解析与心跳流程断言（234 项全过）；
- 新增 `scripts/restriction-test.mjs`，覆盖冷却表读写、200109 识别、冷却期零请求（30 项全过）；
- `npm test` / `typecheck` / `build` 通过。
- README 增加小浣熊的登录态、积分口径与模型现状说明。

## [0.2.0] - 2026-12-19

### 新增

- **DuMate（百度搭子）平台接入**：每日登录签到、积分余额查询，凭据复用 BCE 控制台登录态（本地客户端 cookie 或浏览器粘贴）。
- **MiniMax Code 签到与积分**：接入 `code.minimax.cn` 的签到状态/领取与积分明细接口，按客户端同款签名头（`x-signature` + `yy`）请求；本机登录态自动读取 `~/.minimax/auth`，过期后可粘贴 token。
- **MiniMax Code 模型目录**：改为读取 Code 客户端 `/minimax-cloud/api/v1/config`，可列出 MiniMax-M4、MiniMax-M3.1-Flash、MiniMax-M3、DeepSeek-Flash-1214 四个真实模型。
- **AutoClaw 积分自动读取**：自动解密客户端 safeStorage 凭据（DPAPI 密钥 + AES-256-GCM），无需手动粘贴 token；积分走资产接口 `/agent-assetmgr/api/v2/wallets/credits/summary`。
- **面板端点覆盖**：配置项新增「签到状态地址 / 签到领取地址 / 积分地址」，所有平台都可按需改地址（如切换区域站点）。

### 修复

- **模型切换失败**：统一内置模型声明为 128K 上下文窗口 + 8K 输出，扣掉压缩 headroom 后仍有正预算；`BaseChatAdapter` 补齐缺失的窗口兜底，解决清言、TeleAgent 等平台“无法切换模型”。
- **MiniMax 积分读不到**：修正认证方式（Bearer，而非 `token` 头）、补桌面参数 `timezone_offset`/`client`、递归读取三层登录态目录、按 `remaining_amount` 解析积分。
- **AutoClaw 签到不可用**：上游签到接口要求客户端密钥签名（无签名返回 400002），插件无法伪造；面板如实标注「签到需在客户端完成」，不再静默失败。

### 测试与文档

- 新增 DuMate、AutoClaw、MiniMax 的适配器与解析测试；`npm test` 覆盖 smoke / stream / adapter / chat-stream / dsml / teleagent-tabbit / dumate 七组。
- 新增 `docs/model-test-report.md`：清言模型现状与五平台模型实测结论。
- README 同步各平台的登录态、端点与限制说明。

## [0.1.0]

初始版本：Trae、WorkBuddy、智谱清言、TeleAgent、Tabbit 的签到、积分与模型接入。
