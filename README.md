# mst-tira-checkin-usage

DSH 侧栏插件：**统一查看各平台签到状态与积分余额，并手动或定时领取每日权益**。

支持平台：Trae、MiniMax Code、DuMate、智谱清言、商汤小浣熊。此插件不注册、提供或调用任何平台的对话模型。

## 安装

```bash
# 从 GitHub 源码装
dsh plugin --profile web add github:hnscdg/mst-tira-checkin-usage

# 或从 npm 装（预构建，免 build 授权）
dsh plugin --profile web add mst-tira-checkin-usage
```

装好后侧栏出现「签到与用量」面板；积分只在各平台行显示，余额查询失败会显示错误原因，不再根据当前选中的模型显示积分。

> 签到只领取**你自己账号已有的权益**，不绕过计费，也不提供免费额度。

### 面板中的重新加载按钮

面板顶部的「重新加载插件」只重载前端 `client.js`；`index.js` 和 `lib/` 的变更须完全退出 DSH 后重新打开。

## 两项能力

| 能力 | 说明 |
| --- | --- |
| 签到 | 平台分别适配；默认手动触发，「一键全签」逐个串行执行。自动签到默认关闭 |
| 积分 | 只读查询可用余额与今日领取状态；余额读不到时显示错误，不用签到奖励冒充余额 |

## 平台默认配置

侧栏「配置」只保留签到状态、领取和积分地址；没有对话地址、模型目录或模型 provider：

| 平台 | 签到与积分来源 | 默认凭据获取方式 |
| --- | --- | --- |
| Trae | `api.trae.cn` 签到与权益用量接口 | 本地客户端 → 浏览器授权 |
| MiniMax Code | `code.minimax.cn/minimax-cloud/api/v1` | 本地客户端 `~/.minimax/auth` → 浏览器授权 |
| 智谱清言 | `chatglm.cn/chatglm/member-api` 签到与 `user-api/user/info` 积分 | 本地客户端 cookie → 浏览器授权 |
| DuMate | `console.bce.baidu.com/api/dumate/points` | 本地客户端 cookie → 浏览器授权 |
| 商汤小浣熊 | `xiaohuanxiong.com/api/web/points` 积分与登录心跳 | 本地客户端 `~/.office-raccoon/agent/config/auth.json` → 浏览器授权 |

这五个平台的签到与积分由本插件实现，也可在面板里手动提供登录态：
- Trae：从本机客户端 `storage.json` 读取登录态，查询签到与权益用量，不调用聊天接口。
- 智谱清言：读清言客户端 cookie 里的登录态，查询每日登录积分到账与积分余额。
- DuMate：读千帆桌面客户端落盘的会话 cookie（AES-GCM 自解），走 BCE 控制台的签到与积分接口。
- MiniMax Code：读客户端 `~/.minimax/auth` 的 OAuth 登录态，按客户端同款签名头（`x-signature` + `yy`）调 `code.minimax.cn` 的签到与积分明细接口。
- 商汤小浣熊：积分余额与流水走 `xiaohuanxiong.com/api/web/points/*`；签到 = 登录心跳（`/api/web/auth/v1/devices_current_heartbeat`）确认每日额度到账并把有效期续到 7 天。已登录桌面客户端时，直接读 `~/.office-raccoon/agent/config/auth.json` 里的明文 `access_token`（JWT，按 exp 校验），用 Bearer 调接口并用心跳的 desktop 客户端头；客户端未登录或 token 过期时才需要浏览器授权或粘贴 `xhx_token`。


## 智谱清言：签到与积分

插件只保留智谱**清言**（chatglm.cn 网页版）这一条线：读本机客户端登录态，
用它查每日登录积分是否到账及积分余额，不再作为模型使用。

| 条目 | 凭据 | 能做什么 |
| --- | --- | --- |
| 智谱清言 | chatglm.cn 网页版登录态 | 每日登录积分到账确认、积分余额查询 |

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

上游的每日登录积分是**服务器每天 00:00 自动发放**的（积分流水里是一条「登录赠送」，+200）。
上游没有「今日是否已领」的只读接口，只有那个幂等的领取接口：领过了再调会返回 `status=10001`，
插件显示「今日已签」而不是报失败。

面板里的「今日已签」按**积分流水**判定（`GET /chatglm/member-api/member/score_record`，只读）：
流水里有今天的「登录赠送」就是已经到账。这条判定不依赖插件进程内的记忆，
**重启 DSH 之后依然正确**；面板上的「签到」按钮仍会调一次幂等的领取接口做确认。

## AutoClaw：已移除

AutoClaw 签到接口需要客户端签名，插件无法完成。当前平台目录不再包含 AutoClaw：面板不展示、不查其积分，也不读取其本地登录态。已保存在 DSH 宿主中的凭据与历史设置不自动清理。

## WorkBuddy：已移除

WorkBuddy 的客户端登录态由它自己加密保存，插件读取的 `~/.dsh/workbuddy-vault` 需要 `dsh-connect-workbuddy` 插件写入；本机没有该凭据库，浏览器侧 `codebuddy.cn` 的 cookie 又是 app-bound v20 加密，插件无法解密。2026-12-21 实测确认读取不出后，平台目录不再包含 WorkBuddy：面板不展示、不查其积分，也不读取其本地登录态。已保存在 DSH 宿主中的凭据与历史设置不自动清理。

## TeleAgent 通道：已移除

**TeleAgent（星辰 / 中国电信）不再接入**：该通道的第三方调用触发上游风控，账号被
限制 / 封停。为避免继续触发平台风控、保住账号可用，插件删除了整条通道——平台目录项、
`mst-teleagent` 模型 provider、注册表分支，以及 `lib/platforms/teleagent.mjs` 与
`lib/adapters/teleagent-chat.mjs`；并已就此向平台提交书面说明与保证书。其余平台不受影响。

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

DuMate 的模型对话不在此插件的功能范围内。

## 商汤小浣熊：签到与积分

商汤办公小浣熊（RaccoonWork，`xiaohuanxiong.com`）保留**签到与积分**，不接入模型。

**为什么不提供模型**：官方对非客户端请求做了限制——从插件这类非官方客户端调用
小浣熊的模型接口，会被限流甚至封号（本账号 2026-12-19 就因这类调用被回封：
HTTP 429 + `200109`「检测到异常调用或非官方客户端访问」）。积分查询与登录心跳是低频业务接口；本插件不接入任何平台的模型对话。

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

## 凭据获取方式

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

### 登录后自动读取浏览器登录态

点「登录」后，插件尝试从 Chrome / Edge / Tabbit 读取清言、DuMate 或商汤小浣熊的站点登录态；读不到时会在面板中提示手动粘贴，令牌不要发到聊天或日志中。

- **cookie**：Chrome / Edge / Tabbit 的 cookie 库用 DPAPI 保护，插件复制一份解密读出
  （`chatglm_token` / `BDUSS` / `xhx_token`）。
- **localStorage**：cookie 库被浏览器独占锁住时（浏览器开着），改读 Local Storage 的
  leveldb，捞站点存的 JWT。

**限制**：部分浏览器将 cookie 以 app-bound v20 加密，或在使用时锁定数据库；这类登录态插件未必能自动读取。未取得登录态时按面板提示手动提交，不应误以为网页登录等于插件已授权。

## 凭据：两级回退

始终按这个顺序尝试，前一级失败**静默降级**到下一级：

1. **本地客户端配置** —— 读 Trae / MiniMax 等桌面端已保存的登录态。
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

## 端点可覆盖

目录里的业务接口地址是默认值；面板「配置」只允许覆盖签到状态、签到领取和积分查询三个地址。历史保存的对话/模型目录地址会在读取设置时剔除，不再用于请求，也不返回给面板：

- **签到状态 / 领取地址** —— 两个都填才算支持签到；覆盖后按新地址执行
- **积分地址** —— 覆盖用量查询地址（如切换区域站点）

## 目录结构

```
index.js                       宿主：路由 /mst-tira、授权、自动签到定时器
client.js                      构建产物（修改 src-react 后运行 npm run build）
lib/engine.mjs                 签到引擎：错开、退避、设备锁
lib/store.mjs                  进度存储（不含凭据）
lib/adapters/declarative.mjs   签到与积分适配器
lib/credentials/keys.mjs       授权凭据记录读写
lib/credentials/chain.mjs      凭据回退 + 授权流程
lib/platforms/catalog.mjs     五个平台的签到与积分目录
lib/platforms/trae-credential.mjs  Trae 本地登录态读取
lib/platforms/request-error.mjs    业务请求错误类型
lib/platforms/qingyan.mjs      清言签到、余额与令牌续期
lib/platforms/dumate.mjs       DuMate 签到与积分
lib/platforms/minimax.mjs      MiniMax Code 签到与积分
lib/platforms/xiaohuanxiong.mjs 小浣熊积分与登录心跳
lib/registry.mjs               注册表：装配、汇总与签到
src-react/                     侧栏界面
scripts/                       构建及离线测试
```

历史模型适配器、模型积分探针与诊断脚本已随本次移除从仓库删除（`lib/adapters/*-chat.mjs`、`lib/chat-stream.mjs`、`lib/sse.mjs`、`lib/dsml-recovery.mjs`、`lib/context-limits.mjs`、`lib/qingyan-rates.mjs`、`lib/platforms/autoclaw.mjs`、`scripts/probe-model*.mjs` 等）。仓库不再保留可运行的模型调用代码，也不再向 npm 发布这些路径。

## 开发

```bash
npm run typecheck  # TypeScript 类型检查
npm test           # 离线测试签到、积分、授权和风控
npm run build      # 重新生成 client.js
```

不运行真实上游探针；不需要平台凭据即可完成这些离线测试。

## 部署注意：client.js 被运行中的 DSH 占用

DSH 运行时从磁盘加载 `client.js` 并占住写锁（EPERM），此时 `npm run build` 会退到
`client.js.new`。**完全退出 DSH**（所有窗口 + 托盘/后台进程）后跑一次 `npm run build`
即可替换；或开机后先别开 DSH、在终端先构建，再打开 DSH 并点「重新加载插件」。

## 历史记录

本 README 只描述当前的签到与积分功能；旧版本的模型实现及故障记录见 [CHANGELOG.md](./CHANGELOG.md) 和历史实测报告，均不代表当前插件提供模型。

2026-12-21 的未发布改动（移除模型与 WorkBuddy、修复 Trae / MiniMax、增加小浣熊客户端凭据读取）见 [docs/changes-2026-12-21.md](./docs/changes-2026-12-21.md)。

## 说明

- 自动签到**默认关闭**。开启后每 8 小时检查一次，当天签完就不再请求上游。
- 签到使用的是你**自己账号**已有的权益，不绕过计费，也不提供免费额度。
- 上游签到与积分接口可能随平台调整而变更；必要时可在面板中覆盖业务地址。
