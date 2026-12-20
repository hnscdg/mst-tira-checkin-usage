# mst-tira-checkin-usage

DSH 侧栏插件：**一个面板里查看各平台的签到与积分，并选用已接入平台的模型**。

支持平台：Trae、WorkBuddy、MiniMax Code、TeleAgent、DuMate、AutoClaw、智谱清言。

## 安装

```bash
# 从 GitHub 源码装
dsh plugin --profile web add github:hnscdg/mst-tira-checkin-usage

# 或从 npm 装（预构建，免 build 授权）
dsh plugin --profile web add mst-tira-checkin-usage
```

装好后侧栏出现「签到与用量」面板；输入框下方显示当前所选模型所属平台的积分（无可用余额时不显示）。

> 签到只领取**你自己账号已有的权益**，不绕过计费，也不提供免费额度。

### 面板中的两个按钮

面板顶部有**「重新加载插件」**按钮：重载 `client.js`（与宿主 `reloadPage` 一致），前端改动即刻生效。宿主 `lib/` 与 `index.js` 的改动需要**手动重启 DSH**（退出后重新打开）——插件不再内置重启按钮。

## 三个能力

| 能力 | 说明 |
| --- | --- |
| 签到 | 平台分别适配；默认手动触发，「一键全签」逐个串行执行。AutoClaw 签到需在其客户端完成 |
| 用量 | 只读查询积分与今日领取状态，刷新不影响上游计费 |
| 模型 | 已接入模型的平台注册成 DSH 的模型 provider，可在模型选择器里选用；DuMate、AutoClaw 尚未接入对话 |

## 平台默认配置

能查到真实地址的平台都已预填，打开「配置」就能看到并修改；DuMate / AutoClaw 的对话地址留空待填：

| 平台 | 对话地址 | 模型目录 | 默认获取方式 |
| --- | --- | --- | --- |
| Trae | `trae-api-cn.mchost.guru/api/agent/v3/llm_utils_chat` | `trae-api-cn.mchost.guru/api/ide/v1/get_detail_param` | 本地客户端 |
| WorkBuddy | `copilot.tencent.com/v2/chat/completions` | `copilot.tencent.com/v3/config` | 复用 `dsh-connect-workbuddy` 的本地凭据库 → 浏览器授权 |
| MiniMax Code | `api.minimax.chat/v1/text/chatcompletion_v2` | `code.minimax.cn/minimax-cloud/api/v1/config?client=desktop` | 本地客户端（登录态读 `~/.minimax/auth`） → 浏览器授权 |
| 智谱清言 | `chatglm.cn/chatglm/backend-api/assistant/stream`（网页版私有协议） | 插件内置（上游无目录接口） | 本地客户端（读客户端 cookie） |
| TeleAgent | **不提供**（官方限制非客户端调用模型） | **不提供** | 星辰桌面客户端（登录态自解）→ 凭据库 → 浏览器授权 |
| DuMate | 需填（积分与签到已接 BCE 控制台；模型接入在下一阶段） | 需填 | 本地客户端（读客户端 cookie） → 浏览器授权 |
| AutoClaw | 需填（本地 Agent 消费模型，不对外提供接口；可指向 Z.ai 兼容地址） | 需填 | 本地客户端（自动解 safeStorage 凭据） → 浏览器授权 |
| 商汤小浣熊 | **不提供**（官方限制非客户端调用模型） | **不提供** | 浏览器授权（粘贴 `xhx_token`） |

Trae / WorkBuddy / 智谱清言的签到、积分与模型，以及 DuMate、TeleAgent、商汤小浣熊的签到与积分由本插件实现接口逻辑。**WorkBuddy 的本地自动登录复用 `dsh-connect-workbuddy` 写入的凭据库**；也可在面板里手动提供登录态：
- Trae：从本机客户端 `storage.json` 解密登录态，走 `llm_utils_chat` 私有 SSE 协议。
  本账号的 SOLO 聊天通道目前被上游限流，所有 function 一律 `4011`（实证见下文
  「Trae 为什么发不出消息」）；插件不自动重试，并把 `4011` / `1001` / `1005` 分别报成
  「账号级限流」「鉴权失败」「套餐限制」。签到与模型目录走的是别的接口，不受影响。
- WorkBuddy：从 `~/.dsh/workbuddy-vault/<region>/<accountId>.json` 读取另一插件保存的登录态，令牌临期时尝试刷新并写回凭据库；对话走 `/v2/chat/completions`；
- 智谱清言：读清言客户端 cookie 里的登录态，走网页版自己的 `assistant/stream` 私有协议；
- TeleAgent：直接解星辰桌面客户端落盘的登录态（AES-GCM + DPAPI），只用来调签到与积分的业务接口（**不提供模型**，理由见下节）；
- DuMate：读千帆桌面客户端落盘的会话 cookie（AES-GCM 自解），走 BCE 控制台的积分接口；
- MiniMax Code：读客户端 `~/.minimax/auth` 的 OAuth 登录态，按客户端同款签名头
  （`x-signature` + `yy`）调 `code.minimax.cn` 的签到与积分明细接口；
- AutoClaw：积分走资产接口 `/agent-assetmgr/api/v2/wallets/credits/summary`（只需登录态）。
  登录后自动解 `account-credentials.enc`（Chromium safeStorage：DPAPI 取密钥 + AES-256-GCM），
  不需要手动粘贴 token。签到接口 `/asset-operation/api/v2/checkin/*` 额外要求**客户端密钥签名**，
  插件无法伪造（实测 400002），面板会明确标注「签到需在客户端完成」，不把失败装成可用。
- 商汤小浣熊：积分余额与流水走 `xiaohuanxiong.com/api/web/points/*`；签到 = 登录心跳
  （`/api/web/auth/v1/devices_current_heartbeat`）确认每日额度到账并把有效期续到 7 天。

模型注册为 `mst-trae` / `mst-workbuddy` / `mst-qingyan`，在「设置 → 模型」里选用。
TeleAgent、商汤小浣熊**不注册模型**（理由见各自小节）。

## 智谱清言：签到与积分

插件只保留智谱**清言**（chatglm.cn 网页版）这一条线：读本机客户端登录态，
用它查每日登录积分是否到账、查积分余额，并直接当模型用。

| 条目 | 凭据 | 能做什么 |
| --- | --- | --- |
| 智谱清言 | chatglm.cn 网页版登录态 | 每日登录积分到账确认、积分余额、直接对话 |

**清言的令牌怎么拿**：两条路，插件都会试。

1. **本地客户端（默认）** —— 装了清言桌面客户端的话，插件直接读它的 cookie 库
   （`%APPDATA%\chatglm\Network\Cookies`）。这两个 cookie 在客户端里是**明文**存的，
   所以读一次就能同时拿到 access_token 与 refresh_token，不用碰浏览器。
   客户端运行时会独占那个文件，读不到就自动降级到下一条路，不算失败。
2. **浏览器授权** —— 点平台行上的「登录」按钮，插件会打开 <https://chatglm.cn/>，
   并在面板里弹出一个输入框等着你贴令牌。取值方法（在那个页面的开发者工具里）：

   - `chatglm_token` cookie —— 访问令牌（约 24 小时）
   - `chatglm_refresh_token` cookie —— 刷新令牌（约 50 天，可选；填了才能自动续期）
   - `localStorage['chatglm-deid']` —— 设备号（可选；不填则从令牌的 JWT 里解析）

   把它们用 `|` 拼起来，贴进面板弹出的输入框：

   ```
   access_token|refresh_token|device_id
   ```

   三段都可以省。**只粘 refresh_token 也行**：插件发现令牌不可用时会拿它去换
   access_token 并回写，约 50 天不用再粘。只粘 access_token 也能用，
   只是约 24 小时后要重新粘一次。

### 直接拿清言当模型用

清言不提供官方 API Key，但**网页版自己有对话接口**，插件直接把它接成了 DSH 的模型 provider：

| 项 | 说明 |
| --- | --- |
| 端点 | `POST https://chatglm.cn/chatglm/backend-api/assistant/stream`（SSE） |
| 鉴权 | 复用签到那套登录态：`Authorization: Bearer <access_token>` + `X-Sign` / `X-Timestamp` / `X-Nonce` / `X-Device-Id` |
| 模型 | `GLM-4.7`、`智谱清言 MoE (moe_54)`、`清言全能助手` |
| 怎么用 | 设置 → 模型 → 添加 provider「智谱清言 (签到与用量)」→ 选模型 |

上游**没有公开的模型目录接口**，所以这张表是插件内置的（每个条目都实测过：能发消息、
能拿到回复、模型名与表里一致）。清言改版要换智能体 id 时，改
`lib/adapters/qingyan-chat.mjs` 里的 `QINGYAN_MODELS` 即可。

协议是清言自己定义的，不是 OpenAI 兼容，插件里做了这几件事（都有实测记录）：

- **多轮上下文**：清言一次只收一条 user 消息，历史要自己拼。插件把整段历史合成一条，
  角色用 `<|system|>` / `<|user|>` / `<|assistant|>` 标记（与社区实现一致）。
- **流式分片**：每个 SSE 事件只带**这次变化的部分**，用 `part.logic_id` 区分；
  正文是增量分片，而 `part.status` 变成 `finish` 时该段会再给一次**全文快照**。
  插件按「分片直接拼、快照只补后缀」处理，不会把正文重发一遍。
- **思考过程**：`think` 类型的内容单独进 reasoning 块，不混进正文。
- **工具调用**：清言**没有原生 Function Calling**。声明了工具时，插件把工具说明写进 system 段，
  要求模型输出 `{"tool_calls":[...]}`，收到后再还原成结构化调用——**只有本次请求里声明过的
  工具名才会被还原**，其余一律当普通正文。
- **会话清理**：清言每轮对话都会在「最近对话」里留一条记录，插件在每轮结束后删掉自己刚建的那条。

已知限制（都实测过）：**图片与文件不会上传**（清言要单独调文件上传接口），
多模态消息只保留文字；工具调用靠提示词约定，模型不听话时会退化成普通回答。

上游的每日登录积分是**服务器每天 00:00 自动发放**的（积分流水里是一条「登录赠送」，+200）。
上游没有「今日是否已领」的只读接口，只有那个幂等的领取接口：领过了再调会返回 `status=10001`，
插件显示「今日已签」而不是报失败。

面板里的「今日已签」按**积分流水**判定（`GET /chatglm/member-api/member/score_record`，只读）：
流水里有今天的「登录赠送」就是已经到账。这条判定不依赖插件进程内的记忆，
**重启 DSH 之后依然正确**；面板上的「签到」按钮仍会调一次幂等的领取接口做确认。

### 模型名后面的积分消耗

Trae 的模型在 DSH 里带「· x0.78」这样的倍率，那是上游给的
`consumption_rate.rate`（每 token 消耗积分的倍率）。**清言上游没有这个字段** ——
前端主 bundle、96 个懒加载分块、各种模型目录接口都翻过，没有定价数据，
积分流水里也只有总额没有单价。

所以插件改成**实测**：模型列表刷新时若缓存已过期（默认一天），
就给每个模型发一条固定探针消息（`用一句话介绍你自己。`），
比对前后的积分余额，差值就是这条消息的消耗；结果缓存在
`%USERPROFILE%\.dsh\.mst-tira-checkin-qingyan-rates.json`，
模型名后面跟着 `· 不扣积分` 或 `· 约 0.35 积分/条`。

实测结论（2026-12-18）：清言的**普通对话不扣积分** —— 三个模型各发一条，
余额 12482.28 纹丝不动，积分流水里连记录都没有。真正扣积分的是
AgentMore / 群聊 / 伙伴任务，而且按 token 用量算，上游不按模型定价，
所以这里能给的只是「普通对话的实测消耗」，**不是上游官方倍率**。

实测会在你的清言账号里建一条短会话（用完即删），目前实测本身不扣积分。

输入框下方（`conversation.composer.dock` 槽位）显示**当前所选模型所属平台的积分余额**，而非各平台总额。
每 8 小时刷新一次；窗口重新获得焦点时，只有距上次读取超过 8 小时才重拉
（原先每 5 分钟一次，加上自动签到后一天近 300 次请求，是上游判定「异常调用」的直接原因）。
当前 provider 没有可用积分数据时不显示余额。

## TeleAgent：每日打卡与积分（不提供模型）

中国电信星辰超级智能体。插件只接**签到与积分**，不注册模型。

**为什么不提供模型**：官方对非客户端请求做了限制——从插件这类非官方客户端调用
星辰的模型接口，会被限流甚至封号。积分查询与每日打卡走的是只认 `X-Token` 的
业务接口，低频只读，不触发该限制，所以代为签到与查积分保留；**模型使用请下载
官方 App / 客户端**，本插件不再注册它的模型 provider。

| 条目 | 凭据 | 能做什么 |
| --- | --- | --- |
| TeleAgent | 星辰登录态（`<tenant>:<JWT>`） | 每日打卡领 100 积分、积分余额与套餐 |

**登录态怎么来**：三条路，插件按顺序都会试。

1. **星辰桌面客户端（默认）** —— 本机装了官方桌面客户端（v3.x）并且登录过的话，
   插件直接解它落盘的登录态：`~/.local/share/TeleAgent`（客户端自定义的 userData）
   里 `users/<账号>/app-auth/token.json` 的 `encryptedToken` 是 Chromium os_crypt
   `v10` 格式（AES-256-GCM），密钥在 `Local State` 里由 DPAPI 保护 ——
   插件在 Node 里解 AES-GCM、借 PowerShell 解 DPAPI，**不驱动客户端**。
   设备身份（installId/deviceId）也用客户端自己的 `app-auth/device-meta.json`，
   和真实客户端一致，不容易撞风控。客户端重新登录 / 令牌轮换后自动跟随
   （按 token.json 的修改时间缓存，平时不重复跑 DPAPI）。
2. **其它 DSH 插件写下的记录** —— 装过 `dsh-connect-teleagent` / `dsh-codearts-auth`
   的话，它们的登录态写在 `~/.dsh/.credentials.yaml` 里，插件直接复用。
   没有现成设备标识时，插件会自己生成并持久化一个（installId）：它是设备身份
   不是机密，换掉等于换了一台机器，会提高上游风控命中率，所以生成一次就固定。
3. **浏览器授权** —— 点平台行上的「登录」，插件会打开 <https://www.teleai.com.cn/>，
   并在面板里弹出输入框等你贴令牌。接受三种写法：

   - `token` —— 裸令牌（`<tenant>:<JWT>` 或纯 JWT）
   - `token|device_id|install_id` —— 三段，用 `|` 分隔（后两段可省）
   - 整条回调链接，包括 `teleai-cowork://auth?token=…` 这条 deeplink

   ⚠️ 官方客户端用 `teleai-cowork://` 协议取走 token，**地址栏里本来就没有 token**。
   只有 `code` 的回调地址是死路：插件会明确告诉你下一步（在 Network 面板勾选
   「保留日志」，找到 `cowork/auth?code=…` 那条请求的 Location 或响应体），
   而不是笼统地报「没找到 token」。

**每日打卡**：官方口径是「每日打卡另获 100 积分」。插件读每日任务面板判断今天领没领，
再调幂等的领取接口确认；面板上的「签到」按钮点一下就会领，积分余额同步显示。

## DuMate（百度搭子）：每日登录签到与积分

DuMate 是百度千帆的桌面客户端（Electron，内部名 `qianfan-desktop-app`）。
它的积分与签到不在对话网关上，而在 **BCE 控制台**（console.bce.baidu.com）：
客户端登录百度账号后，用控制台会话 cookie 调 `/api/dumate/points/*`。
插件把这条链路接进了面板：显示可用积分，并支持每天领「每日登录积分」。

| 条目 | 凭据 | 能做什么 |
| --- | --- | --- |
| DuMate | BCE 控制台登录态（cookie） | 每日登录签到领积分、可用积分与套餐查询 |

**登录态怎么来**：两条路，插件都会试。

1. **本地客户端（默认）** —— 装了 DuMate 桌面客户端、并且登录过的话，插件直接读
   它落盘的会话 cookie（`%APPDATA%\DuMate\auth.json`，AES-256-GCM 加密的 cookie
   数组，密钥是同目录 `.cookie-key` 的 32 字节 —— 与客户端自己的加解密约定一致，
   插件自己解开，不用驱动客户端）。客户端没登录过就读不到，静默降级到下一条路。
2. **浏览器授权** —— 点平台行上的「登录」，插件打开 <https://console.bce.baidu.com/>，
   在面板里弹出输入框等你贴登录态。接受两种写法：

   - 整串 cookie（推荐）：在开发者工具 → Application → Cookies →
     `https://console.bce.baidu.com` 全量复制。必须含 `BDUSS`（百度登录态）与
     `bce-user-info`（插件把它作为 `csrftoken` 请求头回传 —— 这是上游自己的
     CSRF 取值规则，POST 靠它过 CSRF）
   - `BDUSS 值|csrftoken 值` 两段，用 `|` 分隔

**每日签到**：`GET api/dumate/points/loginBonusInfo` 判断今天领没领
（`hasIssued`，再对一遍 `signInDays` 日期列表），没领就 `POST api/dumate/points/loginBonus`
领取；上游对「今天已领」回业务码，插件回读确认到账后按幂等成功显示「今日已签」。

**积分口径**：`GET api/dumate/points/quota_overview`，面板显示的是
`totalPoints − usedPoints`（可用积分），套餐（Pro / Max / 团队版）一并带出。
每日登录积分的数额由服务端定（当前版本 500/天），以领取结果为准。

对话接入（`dumate-svc.baidu.com` 网关的模型目录与对话）是下一阶段：
先把积分与签到核对清楚，再动模型。

## 商汤小浣熊：签到与积分（不提供模型）

商汤办公小浣熊（RaccoonWork，`xiaohuanxiong.com`）只接**签到与积分**，不注册模型。

**为什么不提供模型**：官方对非客户端请求做了限制——从插件这类非官方客户端调用
小浣熊的模型接口，会被限流甚至封号（本账号 2026-12-19 就因这类调用被回封：
HTTP 429 + `200109`「检测到异常调用或非官方客户端访问」）。积分查询与登录心跳是
只读/低频请求，不触发该限制，所以代为签到与查积分保留；**模型使用请下载官方
App / 客户端**，本插件不再注册它的模型 provider。

| 条目 | 凭据 | 能做什么 |
| --- | --- | --- |
| 商汤小浣熊 | `xhx_token`（登录后从 Cookie 里复制，或整串 cookie 粘贴） | 每日额度到账确认（登录心跳续期 7 天）、积分余额与流水 |

**它的「签到」是什么**：上游没有「点一下签到」的按钮——每日额度由服务端在
00:00（北京时间）自动发放，当日登录（心跳）把额度有效期从「当天 24:00」延长到
7 天。所以插件里的「签到」= 发一次登录心跳，再读流水确认今天那笔 `daily_grant`
到账；没到账就如实说明，不伪造。

**凭据怎么拿**：小浣熊没有本地客户端登录态可读，只能粘贴——在浏览器登录
xiaohuanxiong.com 后，从开发者工具里复制 Cookie 中的 `xhx_token`（旧版是
`*raccoon_token`），整串 cookie 粘贴也可以。

## 每平台可选凭据获取方式
## 每平台可选凭据获取方式

每个平台行上都有一个**登录**按钮，点了之后按三级顺序走（与凭据链一致）：

1. **先读本地客户端登录态** —— 多数平台装了客户端就够。读到就直接刷新面板，
   提示「已从本地客户端读取登录态」，不开页面、不弹输入框；
2. **本地读不到才走授权流程** —— 插件自己当授权流程的界面：打开要登录的页面，
   并弹出一个输入框让你把令牌贴回去（查找本地 token 的兜底）；
3. **两条路都没拿到登录态** —— 面板提示去客户端内重新登录后再试。

不需要再去宿主的设置里找授权入口。

每个平台还有一行「凭据获取方式」下拉框，选项按平台实际可用性显示：

- **本地客户端**（有本机客户端的平台才有）— 默认，读已保存的登录态
- **浏览器授权** — 走 DSH `ctx.authorization`

**首选只是优先，不是独占**：选中的方式失败后会自动按
本地 → 授权 的顺序降级，不会因为一次失败就让平台不可用。
切换后立即生效，存在 DSH 设置里，不用重启插件。

### 宿主没有授权服务时，面板自己接管

宿主提供 `ctx.authorization` 时，登录走宿主的流程；
拿不到这个服务时（部分 DSH 版本没有提供），插件**不会**把登录按钮变成死按钮，
而是由面板自己跑同一条流程：打开要登录的页面 → 弹出输入框 → 提交后写进
`ctx.credentials`。两条路的交互形状完全一样，面板不用区分；
凭据的存放位置也没变（始终是宿主的凭据库，不是插件自己的文件）。

宿主服务是**用到时再取**的：cordis 的 `ctx.get()` 只返回已经 ACTIVE 的服务，
插件启动那一刻取容易拿到 `undefined` 并且再也不会更新——这正是
「登录按钮点了没反应」的根因。现在改成用到时现取，
并在服务就绪后（`ctx.inject`）补注册授权流程。

## 凭据：两级回退

始终按这个顺序尝试，前一级失败**静默降级**到下一级：

1. **本地客户端配置** —— 读 Trae / WorkBuddy / MiniMax 桌面端已保存的登录态。
   本机实测这些客户端把 token 加密存储，所以这一级是尽力而为。
2. **浏览器授权** —— 走 DSH 的 `ctx.authorization`，由它开授权页、收结果。

### 凭据记录的格式（踩过的坑）

凭据写在宿主的 `~/.dsh/.credentials.yaml` 里，key 必须是 **`<scope>/<id>`** 两段
（`mst-tira-checkin/qingyan`），每段匹配 `^[a-z][a-z0-9-]*$`。

这不是风格问题：DSH 的凭据库在启动时按这个语法解析每一条记录，**读到不认识的 key 就整份文件拒绝加载**，
凭据服务起不来，桌面端在 welcome 阶段读凭据失败 —— 表现是 **DSH 每次启动都崩**，而且崩在插件之外，很难查到头上。

插件启动时会自动把早先写坏的记录原地改名（只改 key 那一行，凭据内容不动），改完**重启一次** DSH 就恢复；
桌面端已经起不来时也可以手工跑：

```bash
node scripts/repair-credentials.mjs        # 默认修 ~/.dsh/.credentials.yaml
```

**凭据从不写入插件自己的文件**：`ctx.credentials` 负责存储，
`ctx.authorization` 负责获取。签名进度的 JSON 只存日期、账号 id 和重试状态。

## 签到引擎（`lib/engine.mjs`）

三条规则都来自上游实测，不是猜测：

- **首发随机错开 20 分钟**：零点那一分钟最挤，撞上「参与用户太多」后，
  同一个设备号当天基本不再放行。
- **指数退避 + 抖动**：抖动只加不减，避免所有机器同时重试复现拥挤。
- **设备号按账号派生**：默认一台设备每天只能给一个账号领；
  派生 16 位数字设备号后可以逐账号领取，且同一账号每天稳定不变。

## 模型接入（`lib/adapters/base-chat.mjs`）

直接实现 DSH 原生的 `LlmAdapter`，**不需要本地 shim 或回环端口**：

```
上游 SSE 字节流 → lib/sse.mjs 解码 → lib/chat-stream.mjs 翻译 → DSH StreamChunk
```

覆盖了任意位置切断、CRLF、多行 data、心跳注释、`[DONE]`、tool_calls 增量累积、
usage 上报、以及「上游报错时不中断已生成内容，而是以 error 分块收尾」。

### 上下文窗口为什么统一声明 128K

DSH 的 `compaction-basic` 在切换模型前先算「还剩多少容量」：

```
可用预算 = contextWindow − 65536(headroom) − 输出预留(maxTokens)
```

预算 ≤ 0 时直接拒绝切换（`MODEL_SWITCH_COMPACTION_FAILED`，界面提示「无法切换模型」），
预算太小则连系统提示都装不下（`no safe compaction range`）。此前清言声明 65536
（正好等于 headroom），模型因而切不过去。

现在内置模型表统一声明 **128K 窗口 + 8K 输出**（`lib/context-limits.mjs`）：
扣掉 headroom 后仍有 57344 的预算，压缩阈值也仍落在上游真实窗口（64K/100K/128K）
之内，不会把上游吃不下的上下文送上去。Trae、WorkBuddy 仍以上游返回的真实窗口和
输出上限为准，只在缺失时用这组值兜底。

## 端点可覆盖

目录里的接口地址只是默认值。所有平台都可以在面板「配置」里改地址（比如切到国际版站点）；
AutoClaw 的积分、MiniMax Code 的签到/积分都预填了实测地址：

- **对话地址** —— 填上后模型立刻可选，不需要重启插件
- **模型目录地址** —— 不填则退回上次缓存
- **签到状态 / 领取地址** —— 两个都填才算支持签到；填了覆盖值就以覆盖值为准
- **积分地址** —— 单独覆盖用量查询地址（例如换区域站点）

## 目录结构

```
index.js                  Host：路由 /mst-tira、模型注册、自动签到定时器
client.js                 构建产物（改 src-react 后跑 npm run build）
lib/engine.mjs            签到引擎：错开、退避、设备锁
lib/store.mjs             进度存储（不含凭据）
lib/sse.mjs               SSE 解码
lib/chat-stream.mjs       上游分块 → DSH StreamChunk
lib/dsml-recovery.mjs      DSML 工具调用块的识别与恢复
lib/adapters/base-chat.mjs      LlmAdapter 基类
lib/adapters/declarative.mjs    声明式适配器（签到 + 用量 + 模型）
lib/adapters/trae-chat.mjs      Trae 私有 SSE 协议适配
lib/adapters/qingyan-chat.mjs    清言 assistant/stream 私有协议适配
lib/adapters/workbuddy-chat.mjs WorkBuddy /v2/chat/completions 适配
lib/adapters/workbuddy-channel.mjs WorkBuddy 渠道类适配
lib/credentials/keys.mjs        凭据记录读写（grant / api-key）
lib/credentials/chain.mjs       三级回退 + 授权流程注册
lib/platforms/catalog.mjs       平台目录（数据 + 解析函数）
lib/platforms/workbuddy.mjs     WorkBuddy 登录态与签到动作
lib/platforms/qingyan.mjs       清言网页版：签名、签到、积分流水、令牌续期
lib/platforms/teleagent.mjs     星辰登录态、签到、积分（模型签名仅作协议记录）
lib/platforms/dumate.mjs        百度搭子：BCE 控制台 cookie、签到、积分
lib/qingyan-rates.mjs        清言模型积分消耗：实测与缓存
lib/registry.mjs          注册表：装配、汇总、签到、模型注册
src-react/                侧栏界面
scripts/                  构建与测试
```

## 开发

```bash
npm run build      # 构建 client.js
npm run typecheck  # tsc --noEmit
npm run probe      # 用本机真实登录态拉一次 Trae 目录，按 DSH 的校验规则逐条检查
node scripts/probe-qingyan.mjs           # 用真实登录态抓一遍清言的 SSE 事件形状
node scripts/probe-qingyan-provider.mjs  # 用真实清言跑一遍 provider（目录/多轮/工具调用）
node scripts/probe-qingyan-checkin.mjs   # 用真实登录态跑一遍清言签到（状态 → 领取 → 积分差）
```

测试全部离线：用假 fetch 喂真实 SSE 字节流，不需要任何平台凭据。

`probe` 需要本机已登录 Trae，会真连一次上游（只读目录，不消耗额度）。

### 模型可用性实测脚本

```bash
node scripts/probe-model-live.mjs deepseek-v4.1-flash            # 普通问答
node scripts/probe-model-live.mjs deepseek-v4.1-flash --with-tools   # 带工具声明，验证结构化工具调用
node scripts/probe-model-reasoning.mjs                            # reasoning 档位探测
node scripts/probe-workbuddy-chat.mjs                             # A/B 对比本插件与 dsh-connect-workbuddy 的请求形状
```

前两个用本机 WorkBuddy 登录态经本插件的 provider 真实跑一次，输出耗时、finish、usage、
正文与工具调用——判断「模型是否可用、工具链路是否通」的最快方式。真实请求会消耗少量额度。

## WorkBuddy 发消息被截断的两层根因（2026-12-19 实证）

1. **工具标记泄漏**：长上下文下模型把工具调用写成正文标记（`<tool_calls:…>`）。
   基类适配器收尾没传 gate（工具白名单）导致无法还原成结构化调用；只还原不够，
   标记还会随 text-delta 实时闪给用户。修复：所有适配器传 gate，声明工具时正文先攒包。
2. **扁平 tools 透传**：`workbuddy-chat.mjs` 把 DSH 的扁平 tools（`{name, description, parameters}`）
   原样发上游，上游要 OpenAI 形状。实测扁平形状回 200 但模型退化（狂发工具调用、
   0 正文、`finish=length`）——就是「一个请求然后截断」。修复：与 declarative/teleagent/trae 同一口径重映射。

实测：修复后 `deepseek-v4.1-flash` 普通问答 ~1.4s 返回（finish=stop），带工具声明时正常
产出 `get_weather({"city":"上海"})` 结构化调用（finish=tool-calls），长回答 423 字完整无截断。

## 部署注意：client.js 被运行中的 DSH 占用

DSH 运行时从磁盘加载 `client.js` 并占住写锁（EPERM），此时 `npm run build` 会退到
`client.js.new`。**完全退出 DSH**（所有窗口 + 托盘/后台进程）后跑一次 `npm run build`
即可替换；或开机后先别开 DSH、在终端先构建，再打开 DSH 并点「重新加载插件」。

## Trae 为什么发不出消息（2026-12-19 实证）

结论：**不是插件选错通道，是本账号的 SOLO 聊天通道被上游限流**。

1. **13 个 function 返回同一个错误**。同一令牌打 `POST /api/agent/v3/llm_utils_chat`，`function` 依次取
   `solo_agent_remote`、`solo_work_remote`、`solo_work_lite`、`solo_agent`、`chat_v3`、`solo_coder`、
   `chat`、`code_chat`、`doc_chat`、`web_chat`、`inline_chat`、`solo_work` 及其变体，全部是
   `HTTP 200` + `event:error`，内容一致：
   `{"code":4011,"message":"We're sorry, your requests have exceeded the rate limit. Please wait and try again later."}`。
2. **不是瞬时抖动**：间隔 20 秒连打两次仍是 4011，跨 1 小时复测仍是 4011。
3. **不是模型问题**：`get_detail_param` 能正常列出 `deepseek-v4.1-flash`（`deepseek-v4.1-flash__dev`）等模型，换模型结果相同。
4. **不是令牌陈旧**：照 `dsh-connect-trae` 的 `ExchangeToken` 流程，用本机 `refreshToken` 换出新令牌
   （HTTP 200，返回 `Token`/`UserJwt`/`TokenExpireAt`），再打同一端点依旧被拒。
5. **不是插件差异**：`dsh-connect-trae` 4.19.21 的状态文件 `~/.dsh/.trae-connect-state.json` 里
   `userId=728341597137044`，与本机 `storage.json` 是**同一个账号**；它用的同样是
   `llm_utils_chat` + `get_detail_param`（见其 `lib/index.js` 的 `prepareSoloBody`、`TRAE_CHANNEL_PRIORITY`），
   并不存在能绕过限流的另一条通道。插件的通道顺序与默认 function 已对齐它的
   `solo_work_remote → solo_work_lite → solo_agent_remote → chat_v3 → solo_coder` / `solo_work_lite`。

### 试过但走不通的两条岔路

- **`create_agent_task`（agent 任务通道）**：这条通道**没有** 4011，能返回 `task_created` →
  `model_config` → `agent_status`。补齐 `plugin_channel: 'icube-ai'`、`agent_version: '1'`、
  `os_type: 'windows'` 后它停在
  `8000001 failed to render user input message: ... no user input prompt template found for agent type: solo_coder`。
  `get_detail_param` 的 `metadata.encrypted_prompt_set` 里确实有 `trae_agent_solo_coder.*` 的
  `master_agent` / `misc` / `compact_prompt` 模板，但 `prompt_template` 是高熵密文（首字节随机，
  与登录态的 `iCubeAuthInfo` AES 格式不同），只有客户端自身能解；把 `user_input_prompt` /
  `initial_prompt` / `sequential_prompt` / `prompts{...}` 直接塞进请求体，服务端一律忽略
  （错误里 `prompt status: userInputPrompt:, initial:, sequential:` 始终为空）。纯插件复现不了，
  所以没有接。
- **其它端点**：`/api/agent/v3/llm_chat`、`/api/agent/v3/chat`、`/api/agent/v3/solo_chat`、
  `/api/agent/v1/chat/completions`、`/api/bot/v1/chat` 全部 404；`/api/llm/v1/chat/completions`
  存在，但要 Trae 自己的 API Key（`401 invalid_api_key`），IDE 登录态换来的令牌不通用。

### 当前行为

- 目录与签到照常：`get_detail_param`、`/api/remote/v1/models`、签到接口都不在限流范围。
- 聊天失败会明确报「账号级限流」，不再暗示是通道选错；**不自动重试**，避免加重限流。
- 等 Trae 侧额度恢复（或换一个有额度的账号登录客户端）即可，插件不用改代码。

## 版本说明

当前版本 **0.3.3**（2026-12-20）：

本版变更：

- **移除 TeleAgent 的模型使用**：官方对非客户端调用模型有限流/封号风险，
  不再注册 `mst-teleagent` provider；签到与积分保留，模型请用官方 App。
- **面板平台列表按能力分组**：可接入模型的在上组、仅签到/积分的在下组，
  各自带说明，避免把不提供模型的平台误当成"待配置模型"。

0.3.2（2026-12-20）：重新接入商汤小浣熊的签到与积分（不提供模型），
修复「登录」按钮对本地优先平台形同虚设的问题（三级顺序：先本地 → 再粘贴 → 再提示客户端重登）。

0.3.1（2026-12-19）本版变更：

- **移除商汤小浣熊通道**：官方已回封账号，继续接入没有意义。删除平台目录项、
  provider 注册与 `lib/platforms/xiaohuanxiong.mjs`；注册表里的 restricted 冷却机制
  保留（任何平台返回受限错误时仍然生效）。已配置过小浣熊凭据的用户，面板里那条
  平台行不再出现，凭据记录可自行从凭据库删除。
- **修复 WorkBuddy 对话截断/工具调用失败的两层根因**（实测见上文「WorkBuddy 发消息
  被截断的两层根因」）：
  1. 基类适配器收尾不传 gate → 正文里的工具标记无法还原成结构化调用；现所有适配器
     传 gate，声明工具时正文先攒包，全程不泄漏标记。
  2. `workbuddy-chat.mjs` 把 DSH 扁平 tools 原样透传 → 模型退化（0 正文、
     `finish=length`）；现按 OpenAI 形状重映射。
  实测 `deepseek-v4.1-flash` 普通问答、带工具声明、长回答均正常。
- **移除「重启 DSH」按钮与整条链路**：按钮从未显示、点击无反应（GUI 服务进程不是
  「DeepSeek Harness」进程名，按进程名杀不到它），排查后仍不可靠，直接删除：
  前端 `restartDsh` API / 按钮 / i18n 文案，宿主 `POST /mst-tira/restart` 路由与
  `restartHost()` / `resolveDshExecutable()` 一并移除。宿主代码改动的生效方式改为
  **手动退出后重新打开 DSH**。
- **构建降级**：`client.js` 被运行中的 DSH 占用（EPERM）时自动构建到 `client.js.new`
  并提示，不再直接失败；完全退出 DSH 后重跑 `npm run build` 即可替换。
- 新增模型实测脚本：`scripts/probe-model-live.mjs`（普通问答 / `--with-tools` 工具链路）、
  `scripts/probe-model-reasoning.mjs`、`scripts/probe-workbuddy-chat.mjs`（A/B 请求形状对比）。
- adapter-test 新增 WorkBuddy 回归断言（基类传 gate、工具标记还原、扁平 tools 重映射），
  移除小浣熊断言；restriction-test 改为只测通用冷却表。全套离线测试 231+ 项通过。

沿用 0.3.0 的能力：

- 新增「重新加载插件」按钮：重载 client.js（宿主改动仍需退出重开 DSH）；
- 移除 Tabbit 通道（IM 模型与浏览器环境限制无法在插件内解决）。

沿用 0.2.0 的能力：

- 新增 DuMate 平台（签到、积分）；
- 新增 MiniMax Code 签到、积分与模型目录（4 个真实模型）；
- 新增 AutoClaw 积分自动读取（本机 safeStorage 凭据自动解密）；
- 面板新增签到/积分地址覆盖；
- 修复模型切换失败的上下文预算问题（统一 128K 窗口 + 8K 输出）。
- Trae：通道顺序与默认 function 对齐 `dsh-connect-trae`（`solo_work_lite`），并把 `4011`
  归因为账号级限流（附 13 个 function 的复现证据），新增 `1001` 鉴权失败的单独提示。

完整变更见 [CHANGELOG.md](./CHANGELOG.md)。

## 说明

- **Trae 4011 / 限流**：4011（以及 3004、4017）是**账号级**上游限流，换 function、换模型、换令牌都绕不过去（证据见上文「Trae 为什么发不出消息」）。插件不再把它伪装成 429，也不再自动重试与冷却，而是明确报「账号级限流」。
- 自动签到**默认关闭**。开启后每 8 小时检查一次，当天签完就不再请求上游（原先 5 分钟一轮，属于过度请求）。
- 签到使用的是你**自己账号**已有的权益，不绕过计费，也不提供免费额度。
- 上游接口属于各平台内部接口，可能随时变更；地址可覆盖就是为了应对这一点。
