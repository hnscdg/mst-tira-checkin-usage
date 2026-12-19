# 变更记录

本文件记录插件的重要变更；版本号遵循语义化版本。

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
