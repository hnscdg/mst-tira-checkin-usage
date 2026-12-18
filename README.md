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
| MiniMax Code | `api.minimax.chat/v1/text/chatcompletion_v2` | `api.minimax.chat/v1/models` | 本地客户端 |
| 智谱清言 | `open.bigmodel.cn/api/paas/v4/chat/completions` | `…/v4/models` | 浏览器授权 |
| TeleAgent | `ai.ctaigw.cn/coding/v1/chat/completions` | `…/v1/models` | 浏览器授权 |
| Tabbit | `localhost:8787/v1/chat/completions`（需先跑 Tabbit2API） | `…/v1/models` | 浏览器授权 |
| DuMate | 需填（官方是标准 OpenAPI，非 OpenAI 协议） | 需填 | 浏览器授权 |
| AutoClaw | 需填（本地 Agent 消费模型，不对外提供接口） | 需填 | 浏览器授权 |

Trae / WorkBuddy 的签到、积分与模型**全部由本插件直接实现**，不依赖其它插件：
- Trae：从本机客户端 `storage.json` 解密登录态，走 `llm_utils_chat` 私有 SSE 协议；
- WorkBuddy：从本机客户端登录文件读取凭据（加密时向桌面端取密钥），走 `/v2/chat/completions`。

模型注册为 `mst-trae` / `mst-workbuddy`，在「设置 → 模型」里直接选用。

输入框下方（`conversation.composer.dock` 槽位）常驻显示**积分总额**，后面跟着各平台的分项余额。
每 5 分钟或窗口重新获得焦点时静默刷新；没有已配置的平台时不显示。

## 每平台可选凭据获取方式

每个平台有一行「凭据获取方式」下拉框，选项按平台实际可用性显示：

- **本地客户端**（有本机客户端的平台才有）— 默认，读已保存的登录态
- **浏览器授权** — 走 DSH `ctx.authorization`

**首选只是优先，不是独占**：选中的方式失败后会自动按
本地 → 授权 的顺序降级，不会因为一次失败就让平台不可用。
切换后立即生效，存在 DSH 设置里，不用重启插件。

## 凭据：两级回退

始终按这个顺序尝试，前一级失败**静默降级**到下一级：

1. **本地客户端配置** —— 读 Trae / WorkBuddy / MiniMax 桌面端已保存的登录态。
   本机实测这些客户端把 token 加密存储，所以这一级是尽力而为。
2. **浏览器授权** —— 走 DSH 的 `ctx.authorization`，由它开授权页、收结果。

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

## 端点可覆盖

目录里的接口地址只是默认值。未验证的平台（WorkBuddy、TeleAgent、DuMate、
Tabbit、AutoClaw）在面板「配置」里填三个地址即可启用：

- **对话地址** —— 填上后模型立刻可选，不需要重启插件
- **模型目录地址** —— 不填则退回上次缓存
- **签到状态 / 领取地址** —— 两个都填才算支持签到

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
lib/adapters/workbuddy-chat.mjs WorkBuddy /v2/chat/completions 适配
lib/adapters/workbuddy-channel.mjs WorkBuddy 渠道类适配
lib/credentials/keys.mjs        凭据记录读写（grant / api-key）
lib/credentials/chain.mjs       三级回退 + 授权流程注册
lib/platforms/catalog.mjs       平台目录（数据 + 解析函数）
lib/platforms/workbuddy.mjs     WorkBuddy 登录态与签到动作
lib/registry.mjs          注册表：装配、汇总、签到、模型注册
src-react/                侧栏界面
scripts/                  构建与测试
```

## 开发

```bash
npm run build      # 构建 client.js
npm run typecheck  # tsc --noEmit
npm test           # 167 项离线断言（smoke 31 / stream 38 / adapter 55 / chat-stream 18 / dsml 25）
npm run probe      # 用本机真实登录态拉一次 Trae 目录，按 DSH 的校验规则逐条检查
```

测试全部离线：用假 fetch 喂真实 SSE 字节流，不需要任何平台凭据。

`probe` 需要本机已登录 Trae，会真连一次上游（只读目录，不消耗额度）。

## 说明

- **Trae 4011 / 限流**：4011（以及 3004、4017）是上游按「账号 × 通道 × 时刻」的限流，不是模型选错、也不是凭据失效。适配器把它归一化为可重试的 `HTTP_429`，交给 DSH 退避重试，并加 30 秒冷却避免撞墙；面板「配置」里的对话地址覆盖对 Trae 同样生效，可用于切换通道。
- 自动签到**默认关闭**。开启后每天在随机时段执行一次。
- 签到使用的是你**自己账号**已有的权益，不绕过计费，也不提供免费额度。
- 上游接口属于各平台内部接口，可能随时变更；地址可覆盖就是为了应对这一点。
