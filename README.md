# mst-tira-checkin-usage

DSH 侧栏插件：**一个面板里完成各平台的每日签到、积分查看，以及直接选用它们的模型**。

支持平台：Trae、WorkBuddy、MiniMax Code、TeleAgent、DuMate、Tabbit、AutoClaw、智谱清言。

## 安装

```bash
# 从 GitHub 源码装
dsh plugin --profile web add github:hnscdg/mst-tira-checkin-usage

# 或从 npm 装（预构建，免 build 授权）
dsh plugin --profile web add mst-tira-checkin-usage
```

装好后侧栏出现「签到与用量」面板，输入框下方常驻显示积分总额。

> 签到只领取**你自己账号已有的权益**，不绕过计费，也不提供免费额度。

## 三个能力

| 能力 | 说明 |
| --- | --- |
| 签到 | 每个平台一个适配器；默认手动触发，「一键全签」逐个串行执行 |
| 用量 | 只读查询积分与今日领取状态，刷新不影响上游计费 |
| 模型 | 每个平台注册成 DSH 的模型 provider，直接在模型选择器里选用 |

## 平台默认配置

每个平台都预填了能查到的真实地址，打开「配置」就能看到并修改：

| 平台 | 对话地址 | 模型目录 | 默认获取方式 |
| --- | --- | --- | --- |
| Trae | 需填 | 需填 | 本地客户端 |
| WorkBuddy | 需填 | 需填 | 本地客户端 |
| MiniMax Code | `api.minimax.chat/v1/text/chatcompletion_v2` | `api.minimax.chat/v1/models` | 本地客户端（登录态读 `~/.minimax/auth`） → 浏览器授权 |
| 智谱清言 | `chatglm.cn/chatglm/backend-api/assistant/stream`（网页版私有协议） | 插件内置（上游无目录接口） | 本地客户端（读客户端 cookie） |
| TeleAgent | `agent.teleai.com.cn/superCowork/sapi/api/v1/chat/completions`（v1 签名） | 插件内置（上游无目录接口） | 星辰桌面客户端（登录态自解）→ 凭据库 → 浏览器授权 |
| Tabbit | `web.tabbit.com/api/v3/chat`（房间订阅式对话，HMAC 签名，直连官网） | `…/proxy/v1/model_config/models`（26 个模型） | 本地客户端（官方 CLI 取登录态） → 浏览器授权 |
| DuMate | 需填（积分与签到已接 BCE 控制台；模型接入在下一阶段） | 需填 | 本地客户端（读客户端 cookie） → 浏览器授权 |
| AutoClaw | 需填（本地 Agent 消费模型，不对外提供接口；可指向 Z.ai 兼容地址） | 需填 | 本地客户端（自动解 safeStorage 凭据） → 浏览器授权 |

Trae / WorkBuddy / 智谱清言 / TeleAgent / Tabbit 的签到、积分与模型，以及 DuMate 的签到与积分**全部由本插件直接实现**，不依赖其它插件：
- Trae：从本机客户端 `storage.json` 解密登录态，走 `llm_utils_chat` 私有 SSE 协议；
- WorkBuddy：从本机客户端登录文件读取凭据（加密时向桌面端取密钥），走 `/v2/chat/completions`；
- 智谱清言：读清言客户端 cookie 里的登录态，走网页版自己的 `assistant/stream` 私有协议；
- TeleAgent：直接解星辰桌面客户端落盘的登录态（AES-GCM + DPAPI），走云网关的 **v1 两轮 HMAC 签名**；
- Tabbit：用妙用自带的**官方命令行**取浏览器登录态，走它自己的 **HMAC 签名对话协议**（不必再跑本机反代）；
- DuMate：读千帆桌面客户端落盘的会话 cookie（AES-GCM 自解），走 BCE 控制台的积分接口；
- MiniMax Code：读客户端 `~/.minimax/auth` 的 OAuth 登录态，按客户端同款签名头
  （`x-signature` + `yy`）调 `code.minimax.cn` 的签到与积分明细接口；
- AutoClaw：积分走资产接口 `/agent-assetmgr/api/v2/wallets/credits/summary`（只需登录态）。
  登录后自动解 `account-credentials.enc`（Chromium safeStorage：DPAPI 取密钥 + AES-256-GCM），
  不需要手动粘贴 token。签到接口 `/asset-operation/api/v2/checkin/*` 额外要求**客户端密钥签名**，
  插件无法伪造（实测 400002），面板会明确标注「签到需在客户端完成」，不把失败装成可用。

模型注册为 `mst-trae` / `mst-workbuddy` / `mst-qingyan` / `mst-teleagent` / `mst-tabbit`，在「设置 → 模型」里直接选用。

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

输入框下方（`conversation.composer.dock` 槽位）常驻显示**积分总额**，后面跟着各平台的分项余额。
每 5 分钟或窗口重新获得焦点时静默刷新；没有已配置的平台时不显示。

## TeleAgent：模型接入与每日打卡

中国电信星辰超级智能体。它**不提供**给第三方的 OpenAI 兼容入口：推理请求必须带
云网关的 v1 签名，积分与签到走另一组只认 `X-Token` 的业务接口。插件把两套鉴权
都实现了，所以模型和积分在同一个面板里。

| 条目 | 凭据 | 能做什么 |
| --- | --- | --- |
| TeleAgent | 星辰登录态（`<tenant>:<JWT>`） | 模型对话（轻量/智能/旗舰三档）、每日打卡领 100 积分、积分余额与套餐 |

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

**模型接入**：`POST https://agent.teleai.com.cn/superCowork/sapi/api/v1/chat/completions`，
响应是 OpenAI 兼容 SSE。上游**没有**模型目录接口，所以模型表是插件内置的
（`chat-nano` 轻量 / `chat-lite` 智能 / `chat-pro` 旗舰；上游真实窗口 100K、输出 16384，
DSH 口径下统一声明为 128K / 8K，理由见「模型接入」一节）。

**每日打卡**：官方口径是「每日打卡另获 100 积分」。插件读每日任务面板判断今天领没领，
再调幂等的领取接口确认；面板上的「签到」按钮点一下就会领，积分余额同步显示。

## Tabbit（妙用）：模型接入与每日签到

Tabbit 是 Chromium 套壳浏览器，AI 对话跑在它自己的后端上。插件**直连官网**
（`web.tabbit.com`），不需要再在本机另外跑一个反代服务。

| 条目 | 凭据 | 能做什么 |
| --- | --- | --- |
| Tabbit | 妙用浏览器登录 cookie（`token` + `user_id`） | 模型对话（26 个模型）、每日签到领额度、剩余额度查询 |

**登录态怎么来**：两条路。

1. **本地客户端（默认）** —— 装了妙用浏览器、并且登录过 web.tabbit.com 的话，
   插件用**妙用自带的官方命令行**（`tabbit-cli`）驱动那个已经登录的浏览器，
   把 HttpOnly 的登录 cookie 取出来 —— **不用手动导出，也不用改浏览器设置**。
   新版 Chromium 的 cookie 库是「应用绑定加密」的，插件读不了解密，走官方通道才是正路。
   取到的登录态会缓存在 `~/.dsh/.mst-tira-checkin-tabbit.json`（约 6 小时），
   失效时自动重取。取不到就自动降级到下面那条路，不算失败。
2. **浏览器授权** —— 点「登录」，插件打开 <https://web.tabbit.com/>，在面板里弹出
   输入框等你贴登录态。接受两种写法：

   - 整串 cookie：`token=<JWT>; user_id=<UID>`（在浏览器的开发者工具里，
     Application → Cookies → `https://web.tabbit.com` 复制即可）
   - `token|user_id` 两段

**模型接入**：Tabbit 的对话是「建会话 → 订阅房间 → 提交一轮」三段式，
不是普通的一问一答。插件按上游协议实现：

1. `POST /panel/session` 建一条会话；
2. `POST /api/v3/chat/rooms/{id}/join` 订阅房间 —— 这是一条 SSE 长连接；
3. `POST /api/v3/chat/rooms/{id}/runs` 提交这一轮；回答从第 2 步那条连接上下来
   （正文增量、思考过程、结束事件都已经翻译成 DSH 认识的增量）。

每个请求都要带 HMAC 签名头（签名覆盖请求体字节），插件已按上游协议实现，
并在签名 key 被换掉（HTTP 499）时自动刷新重试。

多轮对话的处理：每轮对话用一条临时会话，**整段历史作为正文一起发过去**，
所以上下文一定是对的；本轮结束就删掉这条会话 —— 妙用的侧栏不会被插件塞满垃圾会话。
宁可多发一点正文，也绝不让两个对话互相串味。

**上下文窗口**：上游的模型目录不公开每个模型的上下文长度，插件按保守下限 **128K** 声明
（目录里这 26 个模型都至少支持 128K）。DSH 切换模型、做上下文压缩时要用这个数，
缺了会直接报 "no context capacity"；声明偏小只是让压缩更早发生，不会出错。

**Pro 模型**：Tabbit 有一条「把 Tabbit 设为系统默认浏览器 → 解锁 Pro」的路径，
上游靠请求头里一个 UUID 的标记位判断。插件**只在本机确实把 Tabbit 设成了默认浏览器时**
才标这个位（读 Windows 注册表核对），否则如实上报，由上游按自己的规则处理 ——
伪造这个标记等于冒充 Pro 用户，违反服务条款且有封号风险。

**每日签到**：`POST /api/commerce/activity/v1/sign-in`。插件会先读今天的签到状态与
当前用量百分比，再带正确的 `request_no` 去领取，领取结果与剩余额度一并显示。
面板上显示的是**剩余额度百分比**（上游给的是已用百分比，插件做换算）。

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

## 每平台可选凭据获取方式

每个平台行上都有一个**登录**按钮：点了之后插件自己当授权流程的界面——
自动打开要登录的页面，并弹出一个输入框让你把令牌贴回去。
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
（正好等于 headroom）、TeleAgent 声明 100000/16384（只剩 18080），所以这些平台
的模型一个都切不过去。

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
lib/platforms/teleagent.mjs     星辰云网关签名、签到、积分
lib/platforms/tabbit.mjs        妙用：HMAC 签名、签到、额度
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
npm test           # 545 项离线断言（smoke 36 / stream 38 / adapter 208 / chat-stream 18 / dsml 25 / teleagent-tabbit 139 / dumate 81）
npm run probe      # 用本机真实登录态拉一次 Trae 目录，按 DSH 的校验规则逐条检查
node scripts/probe-qingyan.mjs           # 用真实登录态抓一遍清言的 SSE 事件形状
node scripts/probe-qingyan-provider.mjs  # 用真实清言跑一遍 provider（目录/多轮/工具调用）
node scripts/probe-qingyan-checkin.mjs   # 用真实登录态跑一遍清言签到（状态 → 领取 → 积分差）
```

测试全部离线：用假 fetch 喂真实 SSE 字节流，不需要任何平台凭据。

`probe` 需要本机已登录 Trae，会真连一次上游（只读目录，不消耗额度）。

## 版本说明

当前版本 **0.2.0**（2026-12-19）：

- 新增 DuMate 平台（签到、积分）；
- 新增 MiniMax Code 签到、积分与模型目录（4 个真实模型）；
- 新增 AutoClaw 积分自动读取（本机 safeStorage 凭据自动解密）；
- 面板新增签到/积分地址覆盖；
- 修复模型切换失败的上下文预算问题（统一 128K 窗口 + 8K 输出）。

完整变更见 [CHANGELOG.md](./CHANGELOG.md)。

## 说明

- **Trae 4011 / 限流**：4011（以及 3004、4017）是上游按「账号 × 通道 × 时刻」的限流，不是模型选错、也不是凭据失效。适配器把它归一化为可重试的 `HTTP_429`，交给 DSH 退避重试，并加 30 秒冷却避免撞墙；面板「配置」里的对话地址覆盖对 Trae 同样生效，可用于切换通道。
- 自动签到**默认关闭**。开启后每天在随机时段执行一次。
- 签到使用的是你**自己账号**已有的权益，不绕过计费，也不提供免费额度。
- 上游接口属于各平台内部接口，可能随时变更；地址可覆盖就是为了应对这一点。
