# 清言模型与五平台模型实测报告

- 日期：2026-12-19
- 范围：智谱清言模型补齐、DuMate / AutoClaw / MiniMax Code / Tabbit 模型可用性实测（Tabbit 已在 2026-12-19 后续版本移除该通道；TeleAgent 因官方对非客户端调用模型有限流/封号风险，已在 2026-12-20 移除模型接入，仅保留签到与积分）
- 结论口径：以本机真实登录态实测为准；无积分、限流、无权限等模型侧限制只记录，不强行解决

## 1. 清言：为什么只能用 GLM-4.7 等旧模型

### 1.1 插件当前的实现

插件走的是清言**旧网页协议**：

```
POST https://chatglm.cn/chatglm/backend-api/assistant/stream
body: { assistant_id, conversation_id, project_id, chat_type, messages, meta_data }
```

模型不是通过请求参数选择的，而是由 `assistant_id`（智能体）决定。插件内置表只有 3 个已实测可用的智能体：

| 模型 ID | 上游模型名 | assistant_id |
| --- | --- | --- |
| glm47 | glm47 | 69a8eb8b07d52ba3d6ba0baf |
| moe_54 | moe_54 | 65940acff94777010aa6b796（默认） |
| all-tools-glms-glms-v2 | all-tools-glms-glms-v2 | 67ac6fcb143f8d2fd00d3ce9 |

所以面板里只能看到 GLM-4.7、默认 MoE、全能助手这三个，**不是上游只有这些模型**。

### 1.2 上游确实已支持 GLM-5.4 / 5.3 / 5.3-Flash

从本机清言客户端（`%APPDATA%\chatglm`）的配置响应缓存中提取到 `agent_model` 配置，其中明确列出：

- 默认模型：`glm-5.3-flash`（guest / non_vip / svip / vip 四档一致）
- 可选模型：
  - `GLM-5.4`（display_tag: NEW，selected_model: `glm-5.4`）
  - `GLM-5.3`（selected_model: `glm-5.3`）
  - `GLM-5.3-Flash`（selected_model: `glm-5.3-flash`）
- 每个模型带 `reasoning_efforts`：快答（low）/ 深度（high）/ 极智（max），对应请求头/体里的 `reasoning_effort`。

### 1.3 新模型走的是另一套协议

清言新版前端（AgentMore，`https://chatglm.cn/assets/index-*.js`）里，不同聊天模式映射到不同端点：

```js
{
  main_chat: "/chatglm/mainchat-api/engine/stream",
  agentmore: "/chatglm/agent-api/chat/stream",
  agent_model: "/chatglm/backend-api/assistant/stream",
  chat: "/chatglm/agent-api/chat/stream"
}
```

GLM-5.4 / 5.3 属于 `agent_model` / `agentmore` 这套新链路，模型通过 `selected_model` + `reasoning_effort` 选择，而**不是**旧 `assistant/stream` 的 `assistant_id`。

### 1.4 实测过程与失败结果

用本机清言登录态（cookie `chatglm_token`）向两个端点发最小请求（"1+1 等于几"），逐组尝试模型字段：

| 端点 | 请求体变体 | 结果 |
| --- | --- | --- |
| `/backend-api/assistant/stream` | 默认（无 model） | 200，`model=moe_54` |
| `/backend-api/assistant/stream` | 顶层 `model: "glm-5.4"` | 200，`model=moe_54`（字段被忽略） |
| `/backend-api/assistant/stream` | `meta_data.model = "glm-5.4"` | 200，`model=moe_54`（字段被忽略） |
| `/backend-api/assistant/stream` | `meta_data.agent_model = "glm-5.4"` | 200，`model=moe_54`（字段被忽略） |
| `/backend-api/assistant/stream` | `chat_type=agent_chat/model_chat` + model 字段 | 200，`model=moe_54` |
| `/agent-api/chat/stream` | `{chat_mode:"chat", messages, meta_data:{selected_model:"glm-5.4", reasoning_effort:"thinking"}}` | **400 `invalid param`** |
| `/agent-api/chat/stream` | 同上，messages 用 blocks 结构 | **400 `invalid param`** |
| `/agent-api/chat/stream` | `selected_model` 放顶层 | **400 `invalid param`** |
| `/agent-api/stream` | 同上 | **400 `invalid param`** |

同时探测了新前端的模型/智能体目录接口：

- `/chatglm/backend-api/assistant/agent_model` → 404
- `/chatglm/agent-api/assistant/list` → 404
- `/chatglm/agent-api/model/list` → 404
- `/chatglm/agent-api/v2/conversation/list` → 200（只返回会话，不含模型目录）

### 1.5 根因结论

1. **协议不匹配**：旧 `assistant/stream` 只认 `assistant_id`，新字段（`selected_model` 等）一律被忽略，所以怎么加字段都还是 `moe_54`。
2. **新协议契约未公开**：`agent-api/chat/stream` 的完整请求体（除 `selected_model`/`reasoning_effort` 外的会话字段、消息结构、必填参数）没有公开文档，实测组合全部 `400 invalid param`。
3. **没有可用的模型目录接口**：清言没有公开的模型列表 API，无法像 Tabbit/MiniMax 那样动态拉取；只能靠智能体/协议实测。
4. **不能冒充支持**：把 `glm-5.4`/`glm-5.3` 写进模型表会让请求继续走旧协议，用户选中后实际仍是 `moe_54`，属于"看起来支持、实际不支持"，因此本次没有加入。

### 1.6 后续可行路径（未在本次实施）

- 用浏览器开发者工具抓一次 AgentMore 页面真实发送的 `agent-api/chat/stream` 请求体，按其结构补齐字段（最直接）。
- 或找到 GLM-5.4 / 5.3 对应官方智能体的 `assistant_id`，继续走旧协议（若存在）。
- 或等清言提供公开模型目录/API。

## 2. 五平台模型实测结论

| 平台 | 模型目录 | 最小真实调用 | 结论 / 原因 |
| --- | --- | --- | --- |
| **Tabbit** | 26 个（`/proxy/v1/model_config/models`，真实接口） | 成功返回内容 | ✅ 可用（通道已移除） |
| **MiniMax Code** | 4 个：MiniMax-M4、DeepSeek-Flash-1214、MiniMax-M3.1-Flash、MiniMax-M3（`code.minimax.cn/minimax-cloud/api/v1/config`，已接入） | `agent.minimaxi.com/mavis/api/v1/llm/v1/models` → `503 open platform service unavailable` | 目录可用；对话为模型侧服务不可用，记录不强行 |
| **TeleAgent** | 不提供（2026-12-20 移除） | 未测 | 官方对非客户端调用模型有限流/封号风险，仅保留签到与积分，模型请用官方 App |
| **DuMate** | 无（chat/models 为空） | 未测 | 适配器只做签到/积分，对话网关（dumate-svc）未接入 → 不可用 |
| **AutoClaw** | 无 | 未测 | 本地 Agent 不对外提供模型 API → 不可用（产品形态）；积分已可用 |

## 3. 本次代码改动

- `lib/platforms/minimax.mjs`：新增 `MINIMAX_CONFIG_PATH` 与 `parseMinimaxModels`。
- `lib/platforms/catalog.mjs`：MiniMax 模型目录从 `api.minimax.chat/v1/models`（Code token 会 401）改为 `code.minimax.cn/minimax-cloud/api/v1/config`，`parseModels` 改用 `parseMinimaxModels`。
- `scripts/adapter-test.mjs`：同步 MiniMax 模型目录断言。

## 4. 验证

- `npm test`：退出码 0，153 项 + 81 项全部通过。
- `node scripts/adapter-test.mjs`：219 项通过。
- `npm run typecheck`：通过。
- `npm run build`：成功（`client.js` 43540 字节）。

## 5. 限制与未完成项

- 清言 GLM-5.4 / 5.3 / 5.3-Flash 未接通（新协议请求体未逆向完成），面板仍只有 3 个旧模型；原因见第 1 节。
- TeleAgent 模型接入已移除（封号风险，仅保留签到与积分）；MiniMax 对话服务 503 属模型侧限制，按要求只记录。
- DuMate 对话网关、AutoClaw 模型接口本身不存在/未接入，未强行伪造。
