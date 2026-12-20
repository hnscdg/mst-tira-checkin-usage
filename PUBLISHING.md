# 上架到 DSH 插件市场

DSH CLI 没有 `dsh plugin publish`。市场的唯一上架动作是：**向列表仓库提一个 PR，加一个 YAML 文件**。

- 目标仓库：<https://github.com/hnscdg/mst-tira-checkin-usage>（public，默认分支 `main`）
- 列表仓库：<https://github.com/awesome-dsh-plugin/awesome-dsh-plugin>

市场、awesome-dsh-plugin.com / dshmarket.com 站点、jsDelivr 上的 format-1 索引全部由列表仓库派生。
官方内置目录随 DSH 发行版附带，**没有公开投稿入口**。

## 当前进度

| 事项 | 状态 |
| --- | --- |
| GitHub 公开仓库 | ✅ 已建并推送完成（`main`，独立仓库根目录即插件根目录） |
| `package.json` 有 `dsh.bundle` | ✅ `patch: ./cordis.patch.yml` |
| `cordis.patch.yml` | ✅ |
| 包名可发 npm | ✅ `mst-tira-checkin-usage`（registry 上未被占用，已移除 `private`） |
| LICENSE / repository / homepage / keywords | ✅ 已补，GitHub 已识别为 MIT |
| 市场卡片图标 | ✅ `assets/icon-180.png`（SVG 会被拒） |
| 收录条目 YAML | ✅ `docs/market/entry.yml`，已用市场自己的校验逻辑本地预检通过 |
| 仓库 topic `dsh-plugin` | ✅ 已设置 |
| 发布提交与标签 | ✅ 历史：`8bb8598`（release: 0.3.1）+ 附注标签 `v0.3.1`，2026-12-19 14:13 UTC 推送。当前工作区为 0.3.3（移除 TeleAgent 模型 + 面板分组），**尚未提交/打标签** |
| `docs/market/index-entry.json` | ✅ `publishTimestamp` 已填（1797671886580，0.3.0 发布时点）；0.3.1 / 0.3.2 / 0.3.3 未改索引中的版本条目（git 来源走 GitHub main） |
| 市场 PR | 🟡 **PR #24828 已开**：<https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/pull/24828>（分支 `hnscdg:feat/mst-tira-032`）——条目 YAML 此前更新到 0.3.2：补回商汤小浣熊（仅签到与积分，不提供模型），并移除官方 dd10daff97 补的「注册 HTTP 路由未接入准入」披露说明（0.3.2 已声明 `engines.dsh >= 0.2.3` 并发布 npm）。曾因分支基于 fork 旧 main 与官方 dd10daff97 冲突，已变基到官方 main 之上（mergeable: clean，diff 为条目文件 modified +7/−7）。**当前 0.3.3 的条目文案已更新本地 `docs/market/entry.yml`（移除 TeleAgent 模型 + 封号说明），需推到该分支后 PR 才会同步**。原 PR #24392 已被官方关闭合入 |
| npm publish | ✅ 已发布 `mst-tira-checkin-usage@0.3.2`（2026-12-20 03:06 UTC，`dist-tags.latest` = `0.3.2`，`dsh.engines.dsh: ">=0.2.3"` 随包发布）。0.3.1（2026-12-19 14:18 UTC）、0.3.0（09:41 UTC）均已发布；另有占位版本 `0.0.0-stage`（`stub: true`）待 `npm deprecate` 清理。**0.3.3 当前为工作区版本，尚未发布** |

## CI 会依次检查的 4 项

1. **条目数** —— 一个 PR 最多 3 条，最先检查（早于任何网络请求）。
2. **dsh.bundle** —— 从目标仓库的 `package.json` 读取（根包，或 `packages/`、`plugins/`、`apps/` 下的子包）。只声明 `dsh.client` 会失败。
3. **仓库年龄** —— 仓库创建满 1 天。刚建的会被判 0 天而失败，隔天重提即可。
4. **awesome-lint + 站点构建** —— 双语一致性、YAML 分隔符、日期格式、截图等。

通过后由维护者实际阅读仓库，描述会逐句对照代码核对。

## 步骤

### 1. 推送发布提交

仓库已是独立仓库（根目录即 `package.json`、`index.js`、`lib/`、`src-react/`、`client.js`），
后续发版直接在当前目录提交并推送即可，**不再需要** subtree 拆分：

```bash
git push origin main
git push origin v0.3.0
```

> 历史记录：最初插件住在内容仓库 `D:/MST/tira/mst-tira-checkin-usage` 下，
> 市场 CI 只扫根包和 `packages/`、`plugins/`、`apps/` 子包，故用
> `git subtree split --prefix=mst-tira-checkin-usage` 拆出了独立仓库。该步骤已完成。

### 2. 发布 npm（推荐，可跳过）

```bash
npm login --registry=https://registry.npmjs.org/
npm publish --registry=https://registry.npmjs.org/
```

`prepare` 脚本会在打包前重建 `client.js`，保证发出去的构建产物与 `src-react/` 一致。
不发布 npm 也能收录，只是安装要走源码（`dsh plugin add github:…`），且市场不显示下载量。

> 源码安装会触发 `prepare` → esbuild，需要在 DSH 里允许一次 build 脚本；
> npm 包是预构建的，不需要这一步。

### 3. 加 topic

GitHub 仓库 → About 右侧齿轮 → Topics 添加 `dsh-plugin`。市场按 topic 识别插件仓库。

### 4. 等满 1 天，再提 PR

> 现状：PR 已在此前开好（#24392），仓库满 1 天后 gate 自动转通过；后续改动直接推同一分支。

Fork `https://github.com/awesome-dsh-plugin/awesome-dsh-plugin`，加一个文件：

```
data/plugins/hnscdg__mst-tira-checkin-usage.yml
```

内容取自 `docs/market/entry.yml`，改掉占位字段即可。

**不要改 README.md / README.zh.md** —— 它们由脚本生成，手改会冲突并被打回。
一个 PR 最多 3 条条目。

### 5. 等评审

维护者会以 PR 评论给出具体修改意见，改同一分支再推即可，不用重开 PR。
被打上 `held: author` 标签不是拒绝，是等修改；推完修复留一条评论说明改了什么。

## 容易被打回的点

- **只声明 `dsh.client`** —— 最常见的拒绝原因。本插件已同时声明 `dsh.bundle`。
- **描述夸大** —— 描述会逐句对照代码核对，不写「支持所有格式」这类话。
  条目描述只列各平台实际打通的能力与仍需自填地址的部分（DuMate / AutoClaw 的对话地址）。
- **改了别人的条目** —— 只加自己那一个文件。
- **手改生成的 README** —— 绝对不要。
- **纯聚合包** —— 只装别人插件的包不收录。本插件的签到、积分、模型接口逻辑均为自实现；
  WorkBuddy 的本地登录态复用 `dsh-connect-workbuddy` 写入的凭据库（可选，也可手动粘贴），不属于聚合包。
- **仓库太新** —— 等满 1 天。

## 备选：自定义索引源（不占市场名额）

DSH 0.2.1+ 可以在「插件 → 索引源」里加自建的 format-1 索引源，格式与
`https://cdn.dsh.so/market/index.json` 一致（`format: 1` + `plugins[]`）。
不进 awesome 列表也能被搜索和安装，适合先在熟人圈子里分发。示例见
`docs/market/index-entry.json`，发布时把 `publishTimestamp` 填成实际发布时间戳。

## 安全口径

这个插件会读本机桌面客户端（Trae / MiniMax Code / 智谱清言 / TeleAgent / DuMate / AutoClaw）
已保存的登录态、`dsh-connect-workbuddy` 的本地凭据库，以及面板里手动粘贴的令牌，
并在 DSH 里注册模型 provider。市场有 capability 扫描（fs-read / network / env 等）
和红线机制，所以：

- README 与条目描述里都写明了「只读读取桌面端登录态」，不要改口径。
- 凭据交给 DSH 的 `ctx.credentials` 存，插件自己不落盘明文凭据。
