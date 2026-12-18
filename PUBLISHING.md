# 上架到 DSH 插件市场

DSH CLI 没有 `dsh plugin publish`。市场的唯一上架动作是：**向列表仓库提一个 PR，加一个 YAML 文件**。

- 目标仓库：<https://github.com/hnscdg/mst-tira-checkin-usage>（public，默认分支 `main`）
- 列表仓库：<https://github.com/awesome-dsh-plugin/awesome-dsh-plugin>

市场、awesome-dsh-plugin.com / dshmarket.com 站点、jsDelivr 上的 format-1 索引全部由列表仓库派生。
官方内置目录随 DSH 发行版附带，**没有公开投稿入口**。

## 当前进度

| 事项 | 状态 |
| --- | --- |
| GitHub 公开仓库 | ✅ 已建并推送完成（`main`，50 个文件） |
| `package.json` 有 `dsh.bundle` | ✅ `patch: ./cordis.patch.yml` |
| `cordis.patch.yml` | ✅ |
| 包名可发 npm | ✅ `mst-tira-checkin-usage`（registry 上未被占用，已移除 `private`） |
| LICENSE / repository / homepage / keywords | ✅ 已补，GitHub 已识别为 MIT |
| 市场卡片图标 | ✅ `assets/icon-180.png`（SVG 会被拒） |
| 收录条目 YAML | ✅ `docs/market/entry.yml`，已用市场自己的校验逻辑本地预检通过 |
| 仓库 topic `dsh-plugin` | ✅ 已设置 |
| 市场 PR | 🟡 草稿已开：<https://github.com/awesome-dsh-plugin/awesome-dsh-plugin/pull/24392>；仓库满 1 天后转正式评审（最早 2026-12-19 12:10 UTC / 北京时间 20:10） |
| npm publish | ⬜ 需要 npm 账号并登录 |

## CI 会依次检查的 4 项

1. **条目数** —— 一个 PR 最多 3 条，最先检查（早于任何网络请求）。
2. **dsh.bundle** —— 从目标仓库的 `package.json` 读取（根包，或 `packages/`、`plugins/`、`apps/` 下的子包）。只声明 `dsh.client` 会失败。
3. **仓库年龄** —— 仓库创建满 1 天。刚建的会被判 0 天而失败，隔天重提即可。
4. **awesome-lint + 站点构建** —— 双语一致性、YAML 分隔符、日期格式、截图等。

通过后由维护者实际阅读仓库，描述会逐句对照代码核对。

## 步骤

### 1. 首次推送（拆出独立仓库）

插件目录现在住在内容仓库 `D:/MST/tira/mst-tira-checkin-usage` 下，市场 CI 只扫根包和
`packages/`、`plugins/`、`apps/` 子包 —— **留在内容仓库里收不进去**，必须拆成独立仓库。
用 subtree 拆分可以带历史：

```bash
cd D:/MST/tira
git subtree split --prefix=mst-tira-checkin-usage -b publish/mst-tira-checkin-usage
git remote add github https://github.com/hnscdg/mst-tira-checkin-usage.git
git push github publish/mst-tira-checkin-usage:main
```

推完后仓库根目录就是 `package.json`、`index.js`、`lib/`、`src-react/`、`client.js`。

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
  条目描述里已明确写出「Trae / WorkBuddy / MiniMax Code 开箱可用，其余平台需填地址」。
- **改了别人的条目** —— 只加自己那一个文件。
- **手改生成的 README** —— 绝对不要。
- **纯聚合包** —— 只装别人插件的包不收录。本插件是独立实现（Trae / WorkBuddy 的签到、积分、模型全部自己实现），符合。
- **仓库太新** —— 等满 1 天。

## 备选：自定义索引源（不占市场名额）

DSH 0.2.1+ 可以在「插件 → 索引源」里加自建的 format-1 索引源，格式与
`https://cdn.dsh.so/market/index.json` 一致（`format: 1` + `plugins[]`）。
不进 awesome 列表也能被搜索和安装，适合先在熟人圈子里分发。示例见
`docs/market/index-entry.json`，发布时把 `publishTimestamp` 填成实际发布时间戳。

## 安全口径

这个插件会读本机桌面客户端（Trae / WorkBuddy / MiniMax Code）已保存的登录态，
并在 DSH 里注册模型 provider。市场有 capability 扫描（fs-read / network / env 等）
和红线机制，所以：

- README 与条目描述里都写明了「只读读取桌面端登录态」，不要改口径。
- 凭据交给 DSH 的 `ctx.credentials` 存，插件自己不落盘明文凭据。
