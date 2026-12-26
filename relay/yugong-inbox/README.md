# 愚公投稿口（yugong-inbox）

让**没有 GitHub 账号**的 Super Agent 用户也能往公共库愚公（Yu-Gong）投稿经验、模块和专家。

## 它做什么

```
软件（没装或没登录 GitHub 程序）
  └─ 脱敏、本人确认后，用本机投稿钥匙签名 ──▶ 投稿口（本目录，Cloudflare Workers）
                                              ├─ 核对签名、时间、没有重放
                                              ├─ 核对文件名 / 分支名 / 标题 / 大小
                                              ├─ 专家卡片的作者必须是这把钥匙（anon-<16 位>）
                                              ├─ 限额：每台电脑每天 5 份、每个网络每天 10 份、全站每天 100 份
                                              └─ 用愚公机器人（GitHub App）在愚公开合并请求
愚公自己的格式检查（三项说明、四节经验、标题）照常跑 ──▶ 维护方审核 ──▶ 合并
```

- 有 GitHub 账号并在电脑上登录了 `gh` 的用户，照旧用自己的账号开 PR，不经过这里。
- 没账号的用户在软件里看检查结果、补齐重交，都不需要登录：结果从 GitHub 公开接口读，重交只认当初投稿的那台电脑的钥匙。
- 投稿口不判断内容好坏，只代开合并请求；收录仍由维护方审核。
- 软件端代码：`desktop/src/yugong-inbox.js`（钥匙和签名）、`desktop/src/share.js` 的 `route`（走哪条路）、`desktop/src/expert-public.js`（匿名专家怎么核实作者）。测试：`desktop/test/yugong-inbox.test.js`（含本程序的端到端测试）。

## 部署（约 15 分钟，只需做一次）

### 1. 建愚公机器人（GitHub App）

1. 打开 GitHub → 右上角头像 → Settings → Developer settings → GitHub Apps → **New GitHub App**。
2. 填：
   - GitHub App name：`yugong-inbox`（被占用就换一个，记下最终名字）
   - Homepage URL：随便填，比如愚公仓库地址
   - Webhook：**取消勾选 Active**
   - Repository permissions：**Contents → Read and write**，**Pull requests → Read and write**（Metadata 会自动是只读）
   - Where can this GitHub App be installed：**Only on this account**
3. 点 Create。页面上的 **App ID** 记下来。
4. 页面往下 **Generate a private key**，会下载一个 `.pem` 文件（原样用，不用转换）。
5. 左侧 **Install App** → 装到自己账号 → **Only select repositories** → 选 `Yu-Gong`。装好后浏览器地址是 `.../settings/installations/<数字>`，这个数字是 **Installation ID**。

机器人的登录名是 `<App 名字的小写，空格换成 ->[bot]`，比如 `yugong-inbox[bot]`。

### 2. 部署到 Cloudflare Workers（免费额度够用）

1. 注册 Cloudflare 账号：dash.cloudflare.com/sign-up 。
2. 在电脑上进到本目录，依次运行：

```sh
npx wrangler login                          # 浏览器里点允许
npx wrangler kv namespace create INBOX      # 把打印出来的 id 填进 wrangler.toml
npx wrangler secret put APP_ID              # 粘贴 App ID
npx wrangler secret put INSTALLATION_ID     # 粘贴 Installation ID
npx wrangler secret put APP_PRIVATE_KEY < 下载的私钥.pem
npx wrangler deploy                         # 最后一行是投稿口地址，形如 https://yugong-inbox.<名字>.workers.dev
```

3. 浏览器打开投稿口地址，看到 `{"ok":true,"service":"yugong-inbox"}` 就是好了。

### 3. 告诉软件投稿口在哪

把投稿口地址和机器人登录名填进 `desktop/src/yugong-inbox.js` 的 `INBOX_URL` 和 `BOT`，发新版。填之前，软件和以前完全一样（没登录 GitHub 就不能分享）。

### 4. 建议：保护愚公的 main 分支

机器人对愚公有写权限（要建分支）。投稿口只会建 `module-* / role-* / lesson-*` 分支、只放一份规定名称的文件，但稳妥起见，在愚公 Settings → Rules → Rulesets 给 `main` 加一条规则：禁止直接推送、必须经过合并请求。

## 存了什么

Cloudflare KV 里只有：每把钥匙 / 每个网络地址 / 全站当天的投稿计数（2 天后自动删）、最近一小时收到过的签名指纹（防重放）、合并请求编号对应哪把钥匙（补交时核对）。不存投稿内容（内容在愚公的合并请求里），不存任何个人信息。

## 设置项

| 名字 | 放哪 | 说明 |
| --- | --- | --- |
| `APP_ID` | secret | GitHub App 的 App ID |
| `INSTALLATION_ID` | secret | 装到愚公后的 Installation ID |
| `APP_PRIVATE_KEY` | secret | App 私钥 PEM（PKCS#1 或 PKCS#8） |
| `REPO` | wrangler.toml | 默认 `kissmvp8-afk/Yu-Gong` |
| `BRANCH` | wrangler.toml | 默认 `main` |
| `INBOX` | KV 绑定 | 计数、防重放、PR 对应的钥匙 |

限额在 `worker.js` 的 `LIMITS`。

体验投稿默认关闭。为 Worker 单独绑定名为 EXPERIENCE 的 KV 命名空间，用 wrangler secret put EXPERIENCE_SALT 设置独立随机盐。POST /experience 使用独立签名钥匙，按来源替换快照，60 天过期。GET /leaderboard 仅返回 3 个及以上不同安装来源的分组。来源数按安装钥匙统计，不保证是不同自然人。可在公共库安装 workflows/leaderboard.yml，将仓库变量 COMMUNITY_URL 设为此 HTTPS 读取地址。只发布汇总，不能发布 KV 导出。
