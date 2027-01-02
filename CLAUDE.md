# Super Agent 架构概览与开发约定

> 找具体功能先看 [README 的代码地图](README.md#代码地图)。各模块的 `agent.md` 维护当前入口、状态和测试。下文保留 `e150fbd`（2026-12-03）时的架构概览和开发约定。
> 用户偏好：**始终用中文回复**；**发版前 CI 必须全部通过（Windows、macOS 打包检查）**。
> 研究课题的预设三层可提前接力。初步依据和逐项核对归 [EarlyHandoff](desktop/src/early-handoff.js) 管，正式交付、付费和论文证据仍走原入口。

## 一、两个仓库

| 仓库 | 可见性 | 内容 |
| --- | --- | --- |
| `kissmvp8-afk/super-agent` | 私有 | 全部源码：Python 后端 + Electron 桌面端 + 安卓壳；没有打包的服务器端机器人原型已归档到 `archive/server-prototypes/` |
| `kissmvp8-afk/super-agent-releases` | 公开 | 只有 `README.md`（中文介绍、下载安装、更新记录）、`CHANGELOG-GUIDE.md`（写更新记录的规矩）、`assets/icon.png`。没有代码、没有 workflow；安装包和 `.sha256` 挂在它的 GitHub Releases 上（tag 形如 `desktop-v0.5.1`、`android-v0.5.0`），每次发版都要在 README 顶部补一条更新记录。**2.0 起不再往这里发**：安装包发在 super-agent 本仓库的 Releases，软件内更新也查本仓库 |

其他相关仓库：公共模块库 `kissmvp8-afk/Yu-Gong`（地址写死在 `desktop/src/library.js` 的 `PUBLIC`；模板在本仓库 `module-library/`）。

## 二、产品里的叫法 ↔ 代码

| 界面叫法 | 含义 | 主要代码 |
| --- | --- | --- |
| 小区 | 所有项目画成的首页：上半屏天际线（每个项目一栋楼，亮灯=在干活，铃铛=等你），下半屏「等你拿主意」扇形手牌（点开翻面、选项扇开）；2026-12-17 起首页不再有「正在干活」卡片、走马灯和旧 3D 小区入口（谁在干活看天际线亮灯和左栏） | `renderer/home-sky.js/.css`（牌来自 `pending-cards.js` 的 `homeCards`，经 `projects:list` 的 `district.cards`）、`desktop/src/neighborhood.js`（简报投影）、`attention.js`（「待你处理」列表）、`renderer/decision-row.js`（就地拍板的那排按钮）、`pending-cards.js`（总管对话里把待你处理列成带推荐的卡片）、`card-push.js`（新的待你处理一出现就单独发一张卡片） |
| 对话附件 | 首页、项目与楼层对话拖入文件、照片或录屏（录屏在本机截成关键画面，`renderer/video-frames.js`，2026-12-23），手机输入框「＋」同样能发 | `attachments.js`（校验、私有存储、AI 临时副本）、`attachment-types.js`（两端共用限制）、`renderer/chat-attachments.js`（草稿与拖拽）；接线见 `docs/desktop-chat-attachments.md` |
| 小区总管 | 首页的助手，把零碎想法问清楚后变成项目 | `idea-inbox.js`（灵感卡）、`idea-guide.js`、`guide-experts.js`、`idea-actions.js`；`main.js` 约 2080–2120 行（`ideas:card`、`assistant:ask`） |
| 楼 / 项目 | 一个项目文件夹 | `project-store.js`（项目常驻上下文、MEMORY.md 上限、总管对话，存在 `<userData>/projects-coord.json`）、`main.js` 的 `projects:list`/`project:switch`/`project:hub` |
| 项目总管 | 每个项目一位，开机简报、分轻重、分派 | `coordinator.js`（分桶、通知策略、三分支 triage prompt + JSON 解析）、`assistant-intents.js`（一句话代替按钮）、`feature-guide.js` + `roles/features.md`（总管的功能手册：软件各项本事何时推荐，/ 命令速查从 `slash-commands.js` 现生成；要用户拿主意时出选择题卡片 `coordinator-choice.js`，选项可以是 / 命令，2026-12-18）、`request-split.js`（一句话里几件事、各放哪类层；调研/研究/写作关键词与先后顺序只在这里定义，AI 不在时兜底）、`main.js` 约 3097–3700 行（`coordinator:send`、`assistant:prep`/`assistant:act`） |
| 层 | 楼里的一段工作（build / research / survey / writing / ops） | `floors.js`、`floor-actions.js`（`floors:*`、`research:*`、`machines:*` 全部 IPC）、`templates.js` + `src/templates/*.json`、`super_agent/step_templates.py` + `super_agent/templates/` |
| 项目聊天室（@ 某层） | 一个项目一条对话：总管、各层的话、层间递单都在里面；句首 @ 某层就交给那层。成员就是输入框上方的 @ 签（`room.js` 的 `chips`，带「等你」点和蜂群路数；2026-12-17 去掉了重复的头像抬头），「全部/精简/只看结果」和「项目简报」收在右上一个小菜单（`.hub-view`） | `renderer/room.js/.css`（认 @、@ 选择器、决定卡片）、`renderer/app.js` 的 `renderProjectHub`/`roomFloorNode`；主线瘦身 `renderer/room-fold.js`（各层过程折成一行，全部/精简/只看结果，2026-12-16）、单聊侧栏 `app.js` 的 `renderRoomSide` |
| 权限卡片 | 要你点头的事（开工范围、放进项目、退回、合并、公开、删旧版、网页上的危险操作）不再弹系统窗口，而是聊天框正上方一张「请你定夺」卡片；手机聊天室同步显示（2026-12-16） | `chat-ask.js`（主进程保管、校验真人点击、红线本人的手机也能答，2026-12-26）、`renderer/ask-card.js/.css`、`mobile/app.js` 的 `drawAsks`、`phone.js` 的 `ask-answer`；测试 `test/chat-ask.test.js`、`test/ask-card-e2e.js` |
| 灵动岛 | 顶栏正中的墨色胶囊（2026-12-13；2026-12-22 用户「充分利用起来」，四项都选 A）：平时画一张正在做的活的小图（研究曲线、开发格子、写作章条，只画眼前没画着的那件，两件并行右边分出一颗小圆），点开是每个项目一行图；要你拿主意时长成小卡就地选（2026-12-25 起开工、付费、放进项目、红线也在这里点）；全软件的提示都由它说一句、几句排队（`showToast` → `Isle.say`，底部小黑条已删）；切到别的软件时跟到桌面顶上，设置里可关 | `renderer/isle.js/.css`、`renderer/isle-figure.js`（小图）、`isle-live.js`（每条活的 `live` 数，经 `neighborhood.js` 简报）、`app.js` 的 `renderIsle`/`openIsleAsk`/`tellDesk`；桌面那颗 `desk-isle.js` + `desk-isle-preload.js` + `renderer/desk-isle.*`，点了什么仍交回主窗口的页面办；测试 `test/isle.test.js`、`test/desk-isle-e2e.js` |
| 聊天室记录与迁移 | 私有 rooms 中的一份时间线、2000 条热记录与分块归档，旧消息 ID 保留，支持历史翻页 | `room-log.js`、`renderer/room-records.js`；[迁移、回滚与入口](docs/modules/room-log/agent.md) |
| 设计稿存档 / 版本墙 | 私有图片按版本与方案存档，图钉与聊天互跳，墙和消息共用选择 | `design-archive.js`、`design-actions.js`、`design-chat.js`、`renderer/design-wall.js`、`renderer/stage.js`；见 `docs/modules/design/agent.md` |
| 作品 | 左栏「作品」（2026-12-22，对标 Claude 的 Artifacts）：各项目交付的东西摆成多宝格，点开就地用，说一句就改，公开成一条链接（用户自己的 GitHub Pages，点头才传）或存成一个文件；手机底部也有一颗钮，能打开用 | `works.js`、`works-site.js`、`works-share.js`、`renderer/works-page.js`、`renderer/work-face.js`、`mobile/works.js`；见 `docs/modules/works/agent.md` |
| 白板 | 看进度的唯一地方。**2026-12-30（UI-3）起桌面端是两个可单独挂载的面板**，蛛网、楼阁剖面、总图和「蜂群协作」切换都删了：上面「工作流」（2026-12-31 起是横向分层分叉流程图：总管 → 每条任务一组，几路同时做的分叉再汇合，单路的一张宽卡带步骤小点，没派人的一行小卡，旧决定的平行世界另挂一支，右边是真用到的工具；卡片按真实像素摆，放不下横滑；检查器由「详情」开关，三框里默认收着；「流程 / 证据链」），下面「成果与执行」（标题、分段进度，按任务选「执行 / 实验 / 文稿 / 回放」），点上面的节点，下面跟着定位。右下角圆按钮（`#board-fab`，挡住输入框时收到顶栏右边，`renderer/board-dock.js`）打开悬浮窗，标题栏可拖，Esc 关；聊天里 📌 钉的话排在底下（`renderer/board-pins.js`）；待你处理只在灵动岛和左轨。主区切到三框时，同一份面板挪进主区，见下面 UI-4 一条。手机白板不变（`mobile/tree.js`） | `renderer/workflow-pane.js/.css`、`renderer/artifacts-pane.js/.css`、`app.js` 的 `openBoard`/`mountPanes`/`loadTeam`；挂载和联动约定见 `docs/modules/desktop-ui/agent.md`；测试 `test/workflow-pane.test.js`、`test/artifacts-pane.test.js`、`test/collaboration-e2e.js` |
| 步骤树 | 一层的步骤一步一张卡、线连着走，卡上画谁做（头像）、哪个模型、思考强度、查它的那位、结果条、用时；研究层前几轮在前、下一轮几个方向虚线分叉，开发层模块互相等画虚线弧；被退回的稿带写和查两张脸的往返（`loopOf`），分得更细的一步（`step.tree`）能折叠。2026-12-30 起只有手机白板打开它；桌面用同一份数据画成成果面板的步骤行。决定账本（你拍过的板：照推荐、没照推荐、你自己的主意）和花费环（一家 AI 一段，按 token，没报就按次数）两边都有，桌面在 `artifacts-pane.js` 的 `decisions` 和头部 | `renderer/step-flow.js/.css`（`costRing`）；数据在 `floor-steps.js`（`runOf`、`pastRounds`、`decisionsOf`、`spentOf`，步骤的 `run`/`check`/`next`/`after`/`spent`）、`decision-log.js`、`usage.js` forRequest，研究层每一步的模型/强度存在 `research.js` 的 `round.runs`，开发层的在 `local_work.py` `_module_details`；测试 `test/step-flow.test.js`、`tests/test_step_targets.py` |
| 手机 / 图文汇报 | **2026-12-22 改版**（用户「字体太大、太挤」）：正文 16px 常规，底部一行（圆钮换页 + 输入框），「等你」在右上角，回答不套灰卡，汇报一行一个项目，全页只留陶土色一种强调色，白板是一个项目一棵树、蜂群从枝上分出几路（`mobile/tree.js`，不再用 board.js），与后文不同处以此为准。2026-12-18 起手机只剩「聊天」和「白板」两页：聊天是小区总管（问进度答图、说要改什么直接交给那个项目的总管 `phone.js` `surely`/`handTo`、等你拿主意的决定卡片），白板是一个项目一张蛛网、左右滑换；小区总管的进度图块电脑首页和手机共用（数字由程序从简报/看板/花费账数，AI 不碰） | `desktop/src/mobile/app.js/.css/index.html`、`district-blocks.js`（图块）、`renderer/report-blocks.js/.css`（画图块）、`renderer/board-feed.js`（白板喂数据，电脑手机共用）、`phone.js` 的 `board` 动作 → `main.js` `boardFor`；手机照 2026-12-19 用户给的 Claude App 截图：近黑底灰卡大字、暖棕色气泡、顶上玻璃圆钮、底部胶囊输入框和胶囊导航（聊天/白板）+「等你」圆钮，「已发送给 某项目 ›」一行，发消息从输入框飞成气泡（`sendFlight`）（电脑仍古典风）；总管的工作步骤一步一行打勾（`renderer/work-steps.js`，两端共用）；弹层后页退、拖关、白板跟手换项目（`mobile/app.js` 的 `sheetIn`/`back`/`tracker`/`rubber`）；测试 `test/phone-lite.test.js`、`test/phone-e2e.js` |
| 直接和某层对话 | @ 某层时由这层拍板的 AI 回答，省 token | `floor-talk.js`、`floor-mail.js`、`floor-orders.js`、`floor-runs.js` |
| 每层的步骤 | 每层「正在做什么」 | `floor-steps.js` 算，`renderer/board-feed.js` 喂给白板（电脑和手机画同一份） |
| 对话分界线（带时间的波浪线） | 对话之间的分隔 | `renderer/talk-break.js/.css`（PR #157） |
| 对话气泡展开动画 | 新的一句从气泡角展开、其余上滑（WhatsApp 式） | `renderer/talk-in.js`（重画前 `snap`、重画后 `play`；只有新 id 才动） |
| 总管正在做什么 | 一行状态 | `doing.js`、`renderer/doing-line.js` |
| 需求 | 用户说的一件事 → 大纲 → 模块 → 交付 | 见下面「需求的一生」 |
| 研究层 / 论文 | 实验路线、训练机、文献 | `research*.js`、`paper*.js`、`field-papers.js`、`deep-research.js`、`ai-web-search.js`（各家 AI 程序自带联网搜索，planner.js 的 search 模式）、`survey-sources.js`、`machine*.js`、`training-*.js`、`patrol.js`、`live-metrics.js` |
| 浏览器小窗 | AI 可操作的可见浏览器 | `browser-pane.js`、`browser-bridge.js`、`browser-mcp.js`、`browser-agent.js`、`renderer/browser-bar.*` |
| 专家 / 角色 / 团队规矩 | 用户自定义要求 | `experts.js`、`expert-*.js`、`custom-roles.js`、`habits.js` |

### 需求的一生（最核心的链路）

1. 页面提交：`main.js` `requests:submit`（约 1301 行）→ `backend.js` → Python `super_agent/local_backend.py` → `local_channel.py` 记成 pending。
2. 规划：`main.js` 规划段（约 1367 行起）→ `planner.js`（plan 模式，在**新建空临时目录**跑 AI 程序）；prompt 与解析在 `super_agent/local_planner.py`、`model_reply.py`；大纲版本/指纹/批准冻结在 `super_agent/outline_plans.py`（`outline.*` 方法）。
3. 开工：聊天框上方的权限卡片批准（`chat-ask.js` + `renderer/ask-card.js`，页面没准备好时退回原生对话框；批准范围、绑定大纲指纹）→ `permits.js` / `super_agent/local_work.py`。
4. 干活：`worker.js` 反复问后端 `work.next` → `planner.js` write 模式在 `workspace.js` 的**工作副本**里写 → `preflight.js`（零 token 门禁）→ review 模式在一次性副本里检查 → 用户验收（`work.decide` / `work.decide_all` / `work.defer_person`）。派给谁：`costs.js`、`providers.js`、`model-catalog.js`、`quota*.js`、`provider-relay.js`。
5. 交付：二次确认后 `workspace.js` apply 到项目文件夹；`launch.js` 生成「打开<项目>」；如启用 GitHub，`github.js` 开分支 + PR，「合并」后同步本地。
6. 交付后一句话修改：`main.js` 约 3009 行（`tweak`）。

## 三、目录与职责

```
super_agent/        Python 包（只用标准库为主），只剩桌面端后端：local_backend.py（stdio JSON lines，无端口）、local_channel.py、
                    local_planner.py、outline_plans.py、local_work.py（工作账本 work.*）、flow_stats.py、local_score.py、professional.py、
                    step_templates.py、model_reply.py、templates/；planning_hold.py、command_inbox.py、asset_quarantine.py、stable_lock.py
                    也随安装包走，别归档（清单在 desktop/package.json 的 extraResources）。详见 super_agent/README.md
desktop/            Electron 桌面端（package.json：Node >=24，Electron 45，node-pty 1.1.0，版本号在这里）
  src/main.js       主进程（~4600 行）：窗口、全部 IPC handle（约 130 个，按 `// ----` 分段）、接线
  src/preload.js    页面唯一可用 API `window.superAgent`；main.js 再校验一次
  src/*.js          主进程模块（约 120 个，每个文件开头注释说明职责；desktop/README.md 有核心模块表）
  src/renderer/     页面（index.html、app.js 主逻辑、building/floors/home-sky/office 等视图 + css）
  src/mobile/       手机页面（PWA：app.js、sw.js、manifest），由 src/phone.js 的局域网 HTTP 服务提供
  src/templates/    层模板 research/survey/writing.json
  android/          安卓壳 App（WebView + 扫码），无 Gradle，build.sh 用 apt 的 aapt/dx/apksigner 打包；版本在 AndroidManifest.xml
  tailnet/          Go 小程序（tsnet，Tailscale Funnel），让手机在外网也能连；build/build-tailnet.js 编译
  build/            打包脚本：fetch-runtimes.js（Windows 自带 Python/Node/Git，runtimes.json 固定 sha256）、build-mac.sh、
                    fix-node-pty.js（postinstall）、build-icons.js、resources/（图标）
  test/             node:test 单测（*.test.js）+ 窗口 e2e（*-e2e.js、e2e.js，Playwright 驱动，fake-ai.js / fake-gh.js 假程序）
tests/              Python unittest（桌面端后端、CI 与发布工具；服务器原型的旧测试在 archive/ 里）
tools/              CLI 工具：run_ci_tests.py（CI 入口）、build_release.py（发布候选包）等，见 tools/README.md
archive/server-prototypes/  2026-12-30 归档的服务器端原型（三机器人、资源审核，连同旧测试、工具和运行时），桌面端不用，见其 README
docs/               设计文档。桌面端看 desktop*.md、mobile.md、install-for-agents.md；服务器端看 planning-*、hold-proof 等
ci/                 expected_skips.json（允许的测试跳过清单）+ README
requirements/       ci.in / ci.txt（hash 锁定）
module-library/     公共模块库 Yu-Gong 的仓库模板（index.json、modules/、roles/、workflows/）
knowledge/          六类知识的 schema 定义（不含数据）
relay/yugong-inbox/ 愚公投稿口（Cloudflare Worker）：没有 GitHub 账号的用户由愚公机器人代开投稿 PR，部署步骤见其 README
deploy/ config/ patches/ integrations/feishu/ archive/   部署示例、路由示例、上游补丁、飞书插件、历史归档
```

## 四、本地运行与测试

Python（仓库根目录，Python 3.10+）：

    python3 -m unittest discover -s tests -v        # 全部
    python3 tools/run_ci_tests.py                   # 按 CI 方式跑，跳过的测试必须在 ci/expected_skips.json 里
    python3 -m unittest tests.test_local_backend tests.test_outline_plans tests.test_local_work   # 只测桌面端后端（约 100 个，2 秒）

桌面端（`cd desktop`，**Node 24+**）：

    npm ci                         # postinstall 会跑 build/fix-node-pty.js
    npm start                      # 需要 PATH 上有 Python 3.10+（或设 SUPER_AGENT_PYTHON）
    npm test                       # node --test "test/*.test.js"：主进程模块、真终端、真 Python 后端
    xvfb-run -a node test/e2e.js   # 窗口 e2e（Linux；macOS 直接 node）
    # 其余 e2e 见 .github/workflows/ci.yml 的 desktop job（github-e2e、browser-pane-e2e 用 `npx electron --no-sandbox`、floors-e2e、phone-e2e…）

环境变量：`SUPER_AGENT_PYTHON`（后端用哪个 Python）、`SUPER_AGENT_USER_DATA`（另一个数据目录，测试/便携）、`SUPER_AGENT_OFFLINE=1`（不下载公共模块库）、`FLOORS_E2E_ALL_AI` / `FLOORS_E2E_FAIL`（floors-e2e 用）。

## 五、打包与 CI

- `.github/workflows/ci.yml`：在 push 到 `main` 以及指向 `main` 的 `pull_request` 时触发（同一分支不重复跑两遍）。四个 job：
  - `tests`（ubuntu，Python 3.12 + Node 24，`python tools/run_ci_tests.py`）
  - `desktop`（ubuntu-24.04 / macos-15 / windows-2022 矩阵：`npm ci`、`npm test`；Linux 跑全部窗口 e2e，macOS 跑 `node test/e2e.js`）
  - `desktop-installer`（windows-2022：fetch-runtimes → build-tailnet → `electron-builder --win` → 静默安装 → `test/installed.js` 检查已安装的 app，产物留 14 天）
  - `release-candidate`（Python 发布候选包：`tools/build_release.py build/verify/smoke`）
- `.github/workflows/release-desktop.yml`：推 `release/desktop-<version>` 分支触发（版本必须等于 `desktop/package.json`），在 Windows 打包、安装检查后在**本仓库**建 pre-release `desktop-v<version>`。注意实际 0.4.0 / 0.5.1 是手动发到 `super-agent-releases` 的，没走这个 workflow；2.0 起只走这个 workflow，发在本仓库，`app-update.js` 也只查本仓库。
- Windows 安装包：`npm run dist:win`（只能在 Windows），产物 `dist/SuperAgent-Setup-<version>.exe`，自带 Python/Node/Git。
- macOS：`desktop/build/build-mac.sh`（只能在 Mac；需 Xcode CLT、Node 24、Go），产物 `SuperAgent-<版本>-mac-<arch>.zip`（ditto 压的 .app）+ `.zip.sha256`，不做 dmg，未签名；`--package-only` 跳过 npm ci/测试。`app-update.js` 在 Mac 上认这个 zip（有 dmg 也认，zip 优先），校验后解压出 .app。CI 里 macOS 只跑测试，不打包；还没发过 mac 版。
- 安卓：`desktop/android/build.sh`，需固定的 keystore（不在仓库里，每版必须同一个），升版改 `AndroidManifest.xml` 的 `versionCode`/`versionName`。
- 所有 `uses:` 必须钉 40 位 commit SHA（`tests/test_run_ci_tests.py` 会检查）。
- 检查从 2026-12-19 起恢复正常（之前是账单停摆）。删掉或改名一个 e2e 文件时，记得同步改 `ci.yml` 里跑它的那一步。

## 六、常见坑

- **Node 必须 24+**：`desktop/package.json` 的 engines 是 `>=24`；CI 的 Python 测试也需要 Node 24 的 `node:sqlite`（`tests/upstream_hub_answer_provenance.mjs`）。云端容器默认可能是 Node 22，跑桌面端前先确认版本。
- **node-pty 编译/权限**：`allowScripts` 按名字和版本放行 `node-pty@1.1.0` 的安装脚本；升级 node-pty 要同步改 `allowScripts`。Mac 上 prebuild 的 `spawn-helper` 没有执行位，`fix-node-pty.js`（postinstall）会补；打包时 `asarUnpack` 了 node-pty，electron-builder 会重编译。
- **主进程模块不许循环 require**：`desktop/test/architecture.test.js` 会检查 `src/*.js` 之间的 `require('./x')` 环（包括懒加载）。新功能尽量拆到独立文件，由 `main.js` 调 `register()` 接入（参考 `floor-actions.js`）。
- **Python 模块必须写进 README**：`tests/test_module_readmes.py` 要求 `super_agent/`、`tools/` 下每个 `.py` 都在该目录 README 里用反引号点名，且 README 有 Responsibility / Entry points / Switches / Tests 四节。
- **CI 跳过清单是双向检查**：新增跳过要写进 `ci/expected_skips.json`，跳过消失了也要删条目，否则 CI 失败。
- **页面没有 Node**：renderer 是沙箱页面，只能调 `preload.js` 暴露的方法；新增 IPC 要同时改 `preload.js` 和 `main.js`（以及手机端要用的话 `phone.js` 的白名单动作）。
- **安全底线不要动**：开工只能由真人批准：权限卡片（`chat-ask.js`，2026-12-16 起替代原生弹窗）由主进程生成、一次性 id、只认紧跟真人点击/按键（webContents `input-event`）的回答，页面脚本答不了；桌面灵动岛上的那一问同样只认落在它自己窗口里的真人点击，红线点一下就算（2026-12-25 用户选的）；红线在本人的手机上也能点（2026-12-26 用户「红线手机上也要能点」），成员的手机和飞书不能；新加要人点头的地方用传进来的 `dialog`（即 `askDialog`），不要直接 `require('electron').dialog`；AI 只在临时目录/工作副本里干活，写入项目文件夹要二次确认；API Key 只在 `secrets.js`（系统钥匙串），永不回传页面；`github.js` 不 force-push。
- **AI 程序的模型名**要来自 `model-catalog.js` 的真实列表（曾因 "astra"、"deepseek-v4-flash" 这类名字全部失败），不要硬编码。
- **macOS 从 Finder 启动 PATH 很短**：`shell-env.js` 会补；改 AI 程序探测逻辑时注意。
- 版本号分散在：`desktop/package.json`（桌面）、`desktop/android/AndroidManifest.xml`（安卓，1.0.0 起与桌面版同号；之前公开的 apk 是 0.5.0）（2.0 之前的对外说明在 `super-agent-releases/README.md`）。
- 改了界面/功能，对外更新记录写在本仓库 Release 的说明里（2.0 之前写在 `super-agent-releases/README.md`，格式看那边的 `CHANGELOG-GUIDE.md`）。

项目总管把摘要当目录，按需通过 `desktop/src/project-lookup.js` 只读查本项目的账本和文件。两种接法、权限和测试见[总管地图](docs/modules/district/agent.md)。

## 近期新增模块（桌面端）

* 开发插件工具管道（F2）由 [LeadTools.forStep](desktop/src/lead-tools.js) 接入 [ToolRegistry、createPipeline 和 ToolAdapter](desktop/src/core/tool-pipeline.js)，MCP 与 JSON CLI 共用护栏，入口和测试见[开发层地图](docs/modules/build/agent.md)。
* 外部 MCP（F7 / 线 B）在「设置 → 外部 MCP」导入，默认关，按项目启用。[McpRuntime](desktop/src/core/mcp-runtime.js) 隔离连接与钥匙串引用，[ServerTools](desktop/src/server-tools.js) 只追加 `ext_mcp_search / ext_mcp_call`，共用 F2 参数、范围、输出和审计护栏。非只读工具逐次确认，托管也不自动批准。配置与测试见[开发层地图](docs/modules/build/agent.md)，工作流按实际调用画节点，见[桌面地图](docs/modules/desktop-ui/agent.md)。
* 论文数据图对照顶刊作图规范（2026-12-23，用户选「八处全改」）：`desktop/src/pdf-font.js` 把图里用到的字形做成子集嵌入 PDF（英文 Liberation Sans，`src/data/fonts/`，SIL OFL；中文用自带霞鹜新致宋），`paper-figures.js` 整齐刻度、竖排纵轴名、门槛线标注、记账指标不出图、图注自包含、Okabe–Ito 黄色放最后、同一实验多个逐轮指标拼成 (a)(b)（`composite`），训练曲线一族一张、画种子均值和 95% 区间（`curve-seeds.js`：评估脚本可按种子写曲线，并行种子合并也保留）；`paper.js` 的 `figurePlan`/`figureAudit` 让出图与投稿自检共用一套计划，版式多了 RA-L / T-RO / ICRA / IROS（IEEE 双栏）。测试 `test/paper-figure-standards.test.js`。
* 左栏「负载」页（2026-12-29，画面按用户的五条评论改成点阵画布）：主进程 `desktop/src/server-load.js` 读本机和各服务器的真实负载与在跑项目（Linux、macOS、Windows 各有读法），页面 `renderer/server-load.js`，画布 `renderer/server-load-canvas.js`；只画真读数，页面关着不探测。
* `desktop/src/diagnostics.js`：全局崩溃兜底、脱敏滚动日志、一键导出诊断包（渲染端 `renderer/diagnostics.js`）。
* `desktop/src/yugong-inbox.js`（2026-12-19）：没装或没登录 `gh` 时分享改走投稿口 `relay/yugong-inbox/`（本机 Ed25519 投稿钥匙签名，机器人代开 PR，检查结果走公开接口）；匿名专家作者是 `anon-<16 位>`，`expert-public.js` 只认机器人开的首版 PR；`INBOX_URL`/`BOT` 填上前不生效。
* `desktop/src/app-update.js`：软件自身版本检查与 SHA-256 校验下载（只认 `desktop-v*` 标签）。
* `desktop/src/{permit,role,github,preview}-actions.js`：从 `main.js` 拆出的领域 IPC；渲染端对应 `permits-drawer.js`、`phone-drawer.js`、`quick-palette.js`、`code-viewer.js`。
* CI / 发布流水线已含 macOS 打包任务（签名与公证待证书）。
* `desktop/src/renderer/classic.css`（2026-12-14，古典端庄大气）：最后加载的一层：居中卷首 + 金线菱形饰、罗马数字项目栏、宋体大数字、揭幕动效；配色在 `tokens.css`（白天象牙/酒红/黄铜，夜里黑/金，2026-12-22 起深色里底一律黑、任何元素都不用蓝，脚本里的固定色写成 `var(--ai-…/--art-…, 白天色)`，`test/dark-black.test.js` 查，`--gold`）。标题字体是自带的霞鹜新致宋（`fonts.css` 的 "SA Retro Song"，原样 .ttf，IPA 字体许可，只有一种粗细，所以关掉了假粗体）。
* 去掉重复的入口和提示（2027-01-01，用户从清单里选的 1 到 9）：窄条星星、顶栏「负载」、左栏的项目名和「新建任务」图标、聊天顶的「你的团队」、专业模式都没有了，别再加回来。同一件事只留一个入口：负载在左栏，新建任务在顶栏任务菜单，看团队在 设置 → 团队（请谁点评也在那里）。额度圆环只在某家剩不到三成时出现，灵动岛在「我盯着」又没事时不出现。以前在专业模式里确认过的大纲仍按原约束做完（`super_agent/professional.py`）。
* 左栏改成两层、设置瘦身（2026-12-30，PR 514，界面重构四步里的第一步）：左边一条图标窄条（⌘K 搜索、工作台、待处理、作品、Memory、设置），旁边一栏列表（负载、专家公寓、项目、最近任务），样式 `desktop/src/renderer/side-rail.css`，配色中性灰。圆环菜单（⌘J）已删，全局跳转都归 ⌘K（`quick-palette.js`、`app.js` 的 `buildPaletteItems`）。设置里撤掉了调研深度、阅读篇数、规划由谁做和专业模式的开关；盲审、反例、开发插件在 高级 → 安全与验证。详见 `docs/modules/desktop-ui/agent.md`。
* 演进施工（2026-12-29 起，总单 issue 493）：基线 `docs/evolution-baseline.md`，逐项验收 `docs/evolution-dod.md`，先复用现有模块再动手。已合入的主要新文件：`target-digest.js`（批准的版本才写回）、`counterexample.js`（验收时自动找反例）、`parallel-worlds.js`（从旧决定分叉再挑着合回）、`project-export.js`（导出整个项目）、`skill-eval.js`（避坑经验对照评测）、`lead-tools.js`（主会话试点，默认关）、`flow-stats.js`（流程记数）。
* 调研查多深、读几篇由 AI 按任务定（2026-12-30，用户「篇数改由 AI 按任务定」）：`floor-actions.js` 的 `scopeOf` 每份调研请便宜模型定一次，记在文稿 `scope`；用户用「/survey depth」固定的一档优先，`auto` 交还给 AI。测试 `test/survey-scope.test.js`。
* 大纲页的转轮（2026-12-22，用户三版样张里选「转轮」，先只做开发层）：定大纲、写、查、看成品四个滚轮，下面一个模块一行，点一行只改那块。`renderer/stage-dials.js/.css`（画和拨）、`outline-dials.js`（`view` 算数、`apply` 落地：写和查进大纲 `dispatch`，定大纲、看成品和思考强度进 `request-tuning.js`；开工后大纲不变，改记成那个模块自己的 `/model`，从下一步生效）。写和查总是两家，撞了就自动让开；整段指定过的模型，后来加的模块跟着走（`follow`），开工后软件自己补上的也列在转轮里（`grown`）。测试 `test/outline-dials.test.js`。
* 「/」命令（2026-12-14）：命令表 `desktop/src/slash-commands.js`（页面、手机、主进程共用），菜单 `renderer/room.js` 的 `slashPicker`；要真动手的 action 类（/model /effort /plan /research /review /rerun /status /stop /remember）在 `slash-actions.js`，一条需求的临时模型/强度/只出方案记在 `request-tuning.js`，跑 AI 时由 `main.js` 的 `tunedRun` 套上（只改说的那一环）。2026-12-15 起可细到具体步骤：「/model 模块2 opus」「/effort 第3章 检查 high」「/model 改配置 sol」「/swarm 3 分章」（`request-tuning.js` 的 `parts`、`swarm.js` 的 `scope`），步骤清单开工后一个模块一行，白板是导图，每一步带具体内容（改了什么、参数、审出什么）；详见 `docs/modules/floors/agent.md`。2026-12-18 起不打 /swarm 也行：直接跟总管说「第三章分头写」「研究层开 4 路多方案」「蜂群都停了吧」，`swarm-intent.js` 先关键词粗筛、再问轻量 AI（不在时关键词兜底），路数或哪条需求说不清就出选择卡（`assistant:act` 的 `swarm`），开停复用 `main.js` 的 `swarmMark`/`swarmOff`。
* 全界面升级（2026-12-22，用户「记住是所有UI」）：首页天际线铺满、牌打在街上（`home-sky.js` `place`，聊天时缩成顶上一条）；需求页五折、研究页一轮一折（`fold-book.js`、`work-lanes.js`），点头盖篆书印画诺/检讫/落成（`seal.js`）；设置、AI 助手、手机、授权合成一间控制室（`control-room.js`，不再有抽屉）；全软件一套勾选框/开关/下拉框（`controls.css`）；中等窗口左栏收成书脊。
* 「AI 在干什么」的圈（2026-12-28，用户发录屏）：左栏正在干活的那一行，行尾是那家 AI 的头像和一个转着的圈，圈里是它此刻的动作（代替 12-14 的三根小金条）。`desktop/src/ai-doing.js` 把 AI 的事件归成类别（只有类别出主进程，命令、文件名、网址都不进页面），`core/ai-runner.js` 起止时报，`renderer/doing-ring.js` 就地换图标。想着、刚开始、那家 AI 报不出来时是小一号的空圈，不猜。手机不加（手机只留白板和交流）。测试 `test/ai-doing.test.js`、`test/doing-ring-e2e.js`。
* 边写边长的回答（2026-12-22，对标 GPT 的 Intelligent UI，代替 PR 347 的试算卡）：总管和各层先说话再写动作，话里夹 `:::图块`（写法 `roles/answers.md`），`renderer/answer-parts.js` 读、`answer-view.js` 边收边放、`answer-blocks.js` 画九种图块、`sketch.html` 是 AI 现画的隔离框；`codex-live.js` 让 ChatGPT 真流式。消息存 `text`（文字版）+ `body`（原文）。首页和手机也用（`AnswerView.talk`）。详见 `docs/desktop-chat-interactive.md`。
* 总管主动对齐（2026-12-22）：`desktop/src/align.js`。同一个项目里一条需求交付/合并/退回、一层交结论、用户定新决定后，别的在做的需求自动接上新代码（`workspace.js` `takeIn`、`worker.js` `takeProject`），撞车退回模块合两边（账本 `work.align`），受影响的由总管轻量 AI 写一句进收件箱，聊天里留一句（`kind: 'align'`）。GitHub 网页上的合并由 `main.js` `watchPrs` 每两分钟发现。测试 `test/align.test.js`。
* 分享到愚公点一次就交（2026-12-22，用户「分享的步骤太繁琐了」）：`desktop/src/share-offers.js` 在项目交付后（一个项目只主动问一次）、跟总管说「把这次的经验分享到愚公」时、或点单件「分享」时，后台脱敏、写说明、再查一遍隐私，合成一张卡（`chat-ask.js` 的 `share`，`renderer/share-card.js` 电脑手机共用），勾着的一次交；AI 拿不准的不能勾。电脑上从灵动岛里展开（`renderer/share-isle.js/.css`，点旁边收回胶囊留一颗「分享 N 件」），交上去放礼花（`renderer/party.js`），手机仍是输入框上方的卡片。卡片上可开「以后默认分享」（`settings.js` 的 `autoShare`，默认关，设置 → 其他 能关）：项目做完查过没问题的直接交，拿不准的和以前没勾的不交。被退回由 `public-shares.js` 的 `follow` 自动补说明重交，最多两次。测试 `test/share-offers.test.js`。
* 按你的实际成绩派活（2026-12-22）：`desktop/src/track-record.js`。检查结果加用户反应（验收退回、整版退回、交付后又改）算成绩，相近的活打折参考，差距明显才在新大纲里换人，模块卡上标「8 次成 7」；用户习惯优先，差很多只问一次；写作层只记不派；排行榜多一列「实际成绩」。规则见 `docs/modules/dispatch/agent.md`，测试 `test/track-record.test.js`。
* 自己补漏掉的模块（2026-12-22，用户「不应该根据需求自己决定吗」）：开工后写代码、检查或看成品的 AI 发现大纲漏了一块，写进汇报的 `new_modules`，软件自己加模块、配推荐模型、在项目对话里说一声；明显多花额度或改变目标才问，另一件事仍走「范围外」卡片。`desktop/src/outline-gaps.js`、`main.js` `missingModule`、`worker.js` `extend`、账本 `work.extend`；详见 `docs/modules/build/agent.md`。
* 出错时一张图、一个按钮（2026-12-23，用户四题都选推荐）：画出谁连着谁、断在哪一段（`renderer/trouble-figure.js/.css`，电脑手机共用），原因由 `renderer/friendly.js` 的 `diagnose` 认（`cause`、`head`、`go`、`heal`），别处不要再写报错卡。能自己修的先自己修：`desktop/src/trouble-desk.js` 过 1、5、15 分钟各试一次，额度等恢复那一刻，约好的时间存 `<userData>/troubles.json`，重开也记得；这期间不进「待你处理」、不发通知。`trouble-actions.js` 把研究层、报告、模块、大纲接进来，重试都走各层原来的办法；要花钱的训练、没有授权的模块不自己重试。登录、安装、连 GitHub、清硬盘只在电脑上点，弄好自动接着做（`app.js` 的 `mendNow`/`mendAfter`）。测试 `test/trouble-desk.test.js`、`test/trouble-e2e.js`。
* 出错让 AI 自己修（2026-12-23，用户四题都选推荐）：重试没用的错（回答格式不对、代码跑崩、缺包、几轮没过、登录过期）由 `desktop/src/mender.js` 让轻量 AI 诊断、写修法，再做那一步，最多 3 次、每次换办法，都不成才出断线图并写明试过什么；写和查几轮没过换一家重写一次；登录过期或模型用不了由 `provider-relay.js` 自动换另一家（不换到按量付费的），灵动岛说一声。付费训练、没授权的模块照旧要点头。新的出错处报给 `trouble-actions.js` 就行，别另写重试。测试 `test/mender.test.js`、`test/trouble-e2e.js`。
* 过程回放（2026-12-22，用户选的「长卷」）：一条需求从大纲到交付画成一幅手卷，成品折里一条缩影、点开铺满，能拖、能播放、存长图和视频；跟总管说「回放一下」也行。数据全在账本里（`local_work.py` `story`，旧需求也能放；反复交付记在 `work_marks`），画在 `renderer/request-scroll-plan.js`（排版）+ `request-scroll.js`（画布），IPC 在 `story-actions.js`。先只做开发层；研究、调研、写作层由 `step-trail.js` 先记每一步的起止。卷上只有模块名、AI 和时间。类名用 `juan-`（`rs-` 是研究卡片的，`hs-` 是天际线的）。测试 `test/request-scroll.test.js`、`test/step-trail.test.js`、`test/e2e.js` 第 8 段。
* 科研流程再精进（2026-12-22，用户五题都选推荐）：达标后自动和 1～2 个已发表方法同场比、逐块去掉（`research-ablation.js` `autoOptions`，自己的机器直接跑、租的机器一次报总价）；审稿改完最多再审 2 次（`paper-mock-review.js` `MAX_AGAIN`，剩下的走 `paper-left`）；方法一章对着真实代码写（`paper-code.js`）；自动画方法流程图（`paper-method-figure.js`）；PDF 排完读日志、逐页看图、自动修（`paper-layout.js`，开关存 `s.paper.layout`）。
* 额度和花费的河流图（2026-12-22，用户四张卡都选推荐项）：`desktop/src/quota-map.js` 算剩多少、每条需求折成多少钱、没做完的还要多少；`quota-plan.js` 据此把开发层会用完额度的后几步提前改派（`main.js` `pickJob` 的 `swapFor`），灵动岛说一句，指定过人选的出卡片问；`renderer/quota-river.js/.css` 画在设置「花销」打头（圆环、灵动岛、首页和手机问「额度还够吗」都到）。记录不满 3 次标「还估不准」，不换人。测试 `test/quota-map.test.js`。
* 各层自己用你的服务器（2026-12-22，用户「要，包括实验层等」）：`desktop/src/server-tools.js`（工具、首次使用与危险命令的确认、后台任务、放下再接着做）、`server-guard.js`（危险命令判断）、`server-bridge.js` + `server-mcp.js`（只在这一次运行里接给 Claude / Codex / DeepSeek / 智谱；Kimi、Grok、Gemini 只能从设置文件读 MCP，没接）、`ssh-setup.js`（密码只用一次，装好软件自己的钥匙）、`server-actions.js` + `renderer/servers.js/.css`（设置 → 服务器）。接线在 `main.js` 的 `runAI`（外层 `serverTools.run`，内层 `runAIOnce`）；机器和研究层共用 `machines.json`。服务器上动手的活优先交给 DeepSeek（`server_do`）。Windows 电脑也能当服务器（2026-12-23）：密码登录自动装钥匙，后台任务是计划任务（`machine.js` `beginTask`，没人登录也能跑，要管理员账号），输出按 UTF-8/GBK 逐行认。测试 `test/server-*.test.js`、`test/servers-e2e.js`、`test/windows-server-e2e.js`（只在 Windows CI 上跑）。
* 实验结果不只画曲线（2026-12-23，用户选「六种都补，按课题自动挑」再加柱状图和饼图）：评估脚本在指标文件的 `figures` 里交数，`research-figures.js` 校验并取回样例图，`renderer/result-figures.js` 画（电脑研究页每轮那一折、手机白板点研究层都用它），手机页 `mobile/lab.js`。详见 `docs/modules/research/agent.md`。
* 从列表移除项目（2026-12-23，用户四题都选推荐）：侧栏项目行「⋯」、右键，或跟小区总管说一句。只移出列表，文件夹、聊天记录、GitHub 仓库都不动；在干活时问一次再停；灵动岛当场「撤销」，列表底部折起「已移除」能放回。`desktop/src/project-shelf.js`、`settings.js` 的 `removed`、`renderer/project-shelf.js/.css`；要连已移除的项目一起管的地方用 `settings.everyProject`。测试 `test/project-shelf.test.js`、`test/project-shelf-e2e.js`。
* 给 AI 松绑（2026-12-23，用户选定）：交回的内容有小毛病能收就收（`outline_plans.py` `tidy`）；各层在胜任的几家里按剩余额度轮流分（`desktop/src/fair-share.js`，指定过的不动）；难的由强模型一口气做完，不再写执行单给便宜模型照抄（`floor-orders.js` `direct`）；检查按难度（`planning-review.js`、`research.js` `_settingsOnly`、`main.js` `simpleOutline`）；调研按角度分几路并给搜索上限（`ai-web-search.js`）；写界面的 AI 看自己的截图再改一次（`worker.js` `lookAtOwn`）。新加给 AI 的格式要求先想能不能收下再用，别整份作废。测试 `test/loosen-ai.test.js`、`test/fair-share.test.js`。
* 说「停下」就真的停下（2026-12-23，用户三题都选推荐）：以前对层或总管说停下，AI 只会回一句「已暂停」，活还在跑。现在由 `desktop/src/stop-work.js` 当场结束正在跑的 AI（没写完的那一步作废），确认停住才说「已停下」；训练在跑先出卡问一次；对总管只说「停下」就整个项目停。停着的记在 `held-work.js`，递单、自动重试、重开软件都不会叫起来，说「继续」或点按钮才接着做。会自己把需求叫起来的新代码要先看 `heldWork.has`，人点的按钮要调 `goAhead`。测试 `test/stop-work.test.js`、`test/stop-e2e.js`。
* 并行过程卡（2026-12-23，用户给录屏「这个是我最想要的交互」，四题已定）：分几路同时做的活在聊天室里只有一张卡（拆成几路、每路的步骤边做边长、做完收成一行结论、最后写答案），代替进度条；做完以后你说了别的就自己折成一行。`desktop/src/run-lanes.js` 把账上的东西整理成卡片（没有的数就不写），`renderer/run-card.js/.css` 画（同一个元素一直用，重画聊天室时由 `AnswerView.swap` 挪过去，别直接 `replaceChildren`）；「停下」「接着做」走 `stop-work.js`，「先放下」只停一路联网搜索（`floors:drop-lane`）。调研、开发模块、分章写作、实验（几个方案或种子同时跑）都用它，手机聊天里也是同一张；真的有两件同时做过才有卡，一件一件做照旧。测试 `test/run-lanes.test.js`、`test/run-card-e2e.js`、`test/run-card-build-e2e.js`、`test/run-card-phone-e2e.js`。
* 收拾八处重复（2026-12-23，用户「8 处都按推荐改」）：同一件事只留一处，别再加回第二处。停下按钮和聊天里说「停下」都走 `stop-work.js`（`main.js` `stopPressed`）；回放只有长卷和蜂群执行回放，蛛网播放条已删；写和查用哪家 AI 只在转轮改，模块卡铅笔只选角色；喜好和团队规矩只在「记忆」页，输入框上方不再放任何记忆（「本项目避坑」2026-12-26 搬到「记忆」页的项目一栏）；AI 成绩只在排行榜；`building.js` 只画规划会议室；`slash-commands.js` 标 `short` 的快捷命令不进菜单；手机「等你」件数只在右上圆钮，安卓 16 上已有实时通知的事不再另发普通通知（`LiveUpdates.ring`）。
* 写作层补三处（2026-12-23，对照 google-research/paper-orchestra，用户两题都选推荐）：再审掉分时请责任编辑对照两版，只退改坏的章（`paper-mock-review.js` `mockBase`）；页数从真实 PDF 数，NeurIPS、ICML、ICLR、CVPR 超页自动精简（`paper-length.js`）；数据集、对比方法、指标缺出处时按题名查到原文再补引用（`paper-cites.js`）。软件自己要求的改写没过复核就用回原文，不耽误交付（`paper-work.js` `rewrite`/`restore`）。测试 `test/paper-upkeep.test.js`。
* 停住了马上说一声（2026-12-24，用户「软件并没有及时给我这个反馈」）：AI 自己说「已暂停」、某一步出错、自动重试、接上了，都写进那一层的聊天，同一件事只占一行，原地变。`desktop/src/halt-notes.js` 管什么时候写（`trouble-actions.js` 的 `tellRoom`、`main.js` `runAI` 的 `began`/`ran`），`renderer/halt-line.js/.css` 只管字和图；补充的话下面带「补进了哪一层哪条任务」（`landedAt`）。一层现在怎么样只看 `floor-steps.js` 的 `standing`，字在 `board-feed.js` 的 `STANDING`，左栏、白板、手机都用它，别处不要再写。在等补查的资料（`waitingForTicket`）不算「等你处理」；真要用户动手的卡片写清点哪个按钮。测试 `test/halt-notes.test.js`、`test/trouble-e2e.js`。
* 汇报只有过程卡（2026-12-24，用户「以后汇报都用这个吧，第二张图里面的就不用了」）：调研、开发、写作、实验都用它，单线的活一步一行（`run-lanes.js` `serial`/`card`），总管汇报进度的 `:::steps` 也画成它（`answer-blocks.js`）；竖向时间线和输入框上方的「正在推进」清单已删。长文字收在步骤里点开看（`more`），评分画成小点（`scores`）；2026-12-25 起不自己冒出来（用户「不要每一次都出这张进展卡」「应该是由那个回答的ai自己判断要不要出的」）：只在回答里，放不放由回答你的 AI 判断（`roles/answers.md`），问进度也交给 AI 答，别写死场景；同一条任务只有一张开着，别的折成一行。测试 `test/run-lanes.test.js`、`test/live-steps-ui.test.js`、`test/planning-progress-e2e.js`。
* 在灵动岛上直接点继续（2026-12-24，用户「尽量让用户在灵动岛就能选择继续，不用再去找卡片」）：说过停下的活，胶囊里（软件里和桌面顶上都有）一颗「继续」，几件就长出一张卡问哪件（`renderer/isle.js` `held`/`heldCard`/`goButton`，`app.js` `heldWorks`/`goOnWith`，走 `work:go-on`，可带别的项目的文件夹）；出错和停在半路的，提示和「待你处理」清单里直接有那颗按钮（`quickOf`，卡片动作 `fix`、`go-on`），别的能就地定的点一下就长成岛上的卡。桌面那颗点了「稍后」还能再点开（`later`）。「继续」碰到要批准的会把你带过去。测试 `test/isle.test.js`、`test/isle-go-on-e2e.js`。
* 总管说全、补查不整张退、出处不变差（2026-12-25，第二轮实测，用户「你帮我修了吧」）：①有活停着时，「在等我决定什么」也由总管 AI 看着账答，卡片挂在下面（`main.js` `processTurn` 的 `waiting`）；路线图的伦理批件、预审风险、训练机连不连得上都在 `stop-reasons.js`（`gateFacts`、`machine-reach.js`）。②补查单点名的资料读不到只标出来，读到的照样交回，一篇都没有才退（`literature-order.js`，取代下面「点名的才必须读到」）；数据集官网、许可页当网页读。③`source-ledger.js` 记住前面稿子引用过的和这一层读过的出处，写稿和复核的 AI 都看得到，丢了重点出处复核要么退回要么写明理由。软件只摆事实，要不要由 AI 判断。测试 `test/stop-reasons.test.js`、`test/order-links.test.js`、`test/source-ledger.test.js`。
* 总管看得懂活为什么停（2026-12-24，用户「ai这么强都找不出来原因吗，还是被限制的太死了」）：`desktop/src/stop-reasons.js` 把各层账上的停下原因、没读到的出处、缺工具标记和补查记录原样交给总管、本层和诊断出错的 AI，由它判断怎么说、怎么办。会停住的新代码把原因写进自己的账并接到这里，别另写规则替 AI 回答。测试 `test/stop-reasons.test.js`、`test/stop-e2e.js`。
* 自带 PDF 读取（2026-12-24，用户「改」）：论文 PDF 由 `desktop/src/pdf-reader.js`（pdf.js，子进程）读，不再依赖用户装 Poppler；入口仍是 `public-document.js` 的 `pdfText`，读不了时抛带 `unread` 的错误，原因的字只在 `UNREAD`。打包只带 `pdfjs-dist` 的 legacy 压缩版和 `cmaps`（`package.json` 的 `files`）。测试 `test/pdf-reader.test.js`、`test/installed.js`。
* 简单的任务和问话用便宜模型，难的才用 Astra（2026-12-24，用户同意）：`desktop/src/floor-talk.js` 的 `askFloor` 先请便宜快速的模型答，要研究判断的由它写 `hand_up` 转给负责人（研究、调研层是研究员，默认 Astra）；任务也按难易：`research-roles.js` `selectJob` 的 `size`（`light`/`normal`，不写就是难）让研究员用自己那家的便宜档，用户指定过型号的不动。检索计划、更新检索词、只调参数还没达标那轮的结论（`research.js` `conclusionSize`）、不是深度档的调研（`documents.js` `surveySize`，2027-01-02 起）算简单；答得没法用或稿子被退回就换强模型。独立复核用强模型，只有快速、标准档调研的领域点评和撞车检查用标准档（仍是另一家 AI），报告定稿前的复核不降。漏判先改 `handUpRule` 的提示词，别堆正则。测试 `test/floor-quick-answer.test.js`、`test/task-size.test.js`、`test/floor-steps-e2e.js`。
* 调研层少来回（2026-12-25，用户「改」）：补查最多两轮（`desktop/src/documents.js` 的 `LOOKUPS`），一轮把缺口问全；轮数用完没查到的照实标「待核实」，注明没再查，不许当成已核实。一单里的论文三篇同时读（`literature-order.js` 的 `take`）。补查或复核退回后只重写、只重核受影响的方案（`revise`、`revised`、`keptChecks`）。独立复核仍由另一家强模型做。测试 `test/survey-rounds.test.js`。
* 调研时每家 AI 都能联网（2026-12-25，用户「改联网」「不止Claude存在这个问题吧」）：`desktop/src/web-access.js` 给每家补上搜索和读网页的开关，跑 AI 时带 `web: true`（只对 plan 模式有效）就套上，不放行写文件和跑命令；新加要查资料的步骤记得带。「AI 联网搜索」那几路多了 Grok，DeepSeek、智谱只在别家都用不了时顶上（`ai-web-search.js` 的 `enginesFor`）。测试 `test/web-access.test.js`。
* 待选的事都在灵动岛上点（2026-12-25，用户「所有问题尽量能让用户在灵动岛就能选择选项，不要再让用户打开软件」）：开工、放进项目、合并、付费、预算、路线图、项目卡这些卡片，在首页和灵动岛上直接带选项（`desktop/src/pending-cards.js` 的 `direct`，手机和总管对话里不变），点了由 `desktop/src/card-actions.js` 到卡片所在的项目去办（IPC `card:act`，只认真人刚点过）；要再确认的接着出「请你定夺」。人在别的程序里时，「请你定夺」由主进程直接画在桌面灵动岛上（`desk-isle.js` 的 `askCard`，`chat-ask.js` 的 `via 'desk'`），红线点一下就算。退回点一个原因就行（`REASONS`），总管在对话里出的选择题也送到这里（`main.js` `questionsNow`）。新加要用户拿主意的事，先在 `directOptions` 里给选项和推荐，别只写「打开看看」。测试 `test/card-actions.test.js`、`test/isle-decide-e2e.js`、`test/desk-isle-e2e.js`。
* 数据来源和伦理批件由软件主动问（2026-12-25，用户「这个不应该由软件自己来问我吗」「这个理由应该是软件自己替我们想好的」）：研究层不再有四个勾选框和要手写的理由。`desktop/src/research-ethics.js` 出两道选择题：先问数据从哪来（题目由拟路线图的 AI 按课题写，`research-compliance.js` 的 `ETHICS_PROMPT`），再由 AI 按回答判断要不要批件、把理由写好（`research.js` `answerEthics`），用户点一下定。要不要批件由用户拍板，批件号只能由用户填；没定以前开不了跑。问在研究页路线图「数据」那一站（`renderer/research-design.js` `ethics`）、首页和灵动岛（卡片动作 `ethics`）。测试 `test/research-ethics.test.js`、`test/ethics-ask-e2e.js`。
* 开跑前那一页画成一条路线（2026-12-25，用户「信息密度太大了，让人不知道怎么下手」，三版样张里选「一条路线」）：`desktop/src/renderer/research-route.js/.css` 画图，每样设置放在它那一站，点哪站下面换成哪站，要用户答的那一站亮着；放什么由 `renderer/research.js` 的 `roadmapCard` 定。自己的机器达标后默认换种子凑满 3 次（`research.js` `softSeeds`，用户选的），脚本不认种子不拦着，租的机器不自动加。测试 `test/roadmap-route-e2e.js`、`test/research-default-seeds.test.js`。
* 补查单带上论文链接（2026-12-25，用户「改」）：问题里提到的论文链接单独存在单子的 `links` 里跟着走，不靠 AI 从一段话里抄。取链接只用 `desktop/src/source-link.js` 的 `linksIn`，在截短之前取（`floor-tickets.js` `linksOf`）。执行时先读这些链接，再照常检索；打不开的记在 `t.unread` 告诉起草的 AI，不让整单作废。只有 `order.sources` 里点名的才必须读到，调研层自己补查（`soft`）没有必须读到的。测试 `test/order-links.test.js`。
* 报告不因为长被退回（2026-12-25，用户「这个限制是不是太死了」）：调研和普通写作的稿子不限字数，只有空的、对不上的才退，并写明是哪一项；原稿存着，再做时只补那一处；AI 交回的稿子不合要求时，诊断的 AI 不看没读到的网页等旧记录，也不叫用户动手（`desktop/src/documents.js` `packageOf`/`keepReturned`、`badAnswer`）。新加检查时先想能不能收下，要退就说清哪一项。测试 `test/report-length.test.js`。
* 遇到限制自己改到合格（2026-12-25，用户「软件在遇到限制时能不能自己更改」）：长短和条数由 AI 自己定，软件不替它截断、删减（用户「能让ai自己完成的功能我们尽量不要限制或者自己写代码去完成」），上限只防失控的输出；缺一处、写错一处的由 `desktop/src/answer-repair.js` 的 `usable` 交回同一家 AI 只改那一处，还不行才停、交给 `mender.js`。不许编缺的数，检查结论里的「不通过」不许改没。能不加上限就不加，别替 AI 写死规则；要退就写清哪一项、现在多少、最多多少。范围和不放开的见 `docs/modules/floors/agent.md`。测试 `test/self-fix-limits.test.js`、`tests/test_self_fix_limits.py`。
* 项目之间能互相问（2026-12-26，用户「按这个做」，对标 Claude Code 项目互发消息）：在任何项目的对话里问别的项目，那边的总管当场回答，答案回到原对话。`desktop/src/ask-across.js` 管认谁、问和答：点名或句首 @ 直接问；没点名由本项目总管按名字、目标、最近在做的事认（`coordinator.js` 的 `ask_project`，不另跑 AI）；几个都像或重名出选项；对不上直说，谁也不问。只读，不给对方记需求、留话或开工；对方那次回答没有这个动作，所以不会互相问个没完；过界的字都经 `lessonText`。漏认先改提示词，别堆关键词。测试 `test/ask-across.test.js`、`test/ask-across-e2e.js`。
* 层与层轻量互问（2026-12-26，issue 452 只做这一块，用户四题已定）：调研、研究、写作层干活时能直接问别的层一句，由那边的 AI 翻完整记录作答，做完的层也能答；不重开、不跑实验、不联网、不问用户。`desktop/src/floor-ask.js`：给某一步的 `runAI` 带上 `asks: {}` 就能问；便宜的先答、难的转负责人；等不等、查不到怎么办都由提问的 AI 定；软件只核对答案里的原句和数字真在记录里。论文里答到的设定值由 `paper.js` `addAsked` 变成 `{{F编号}}`。显示在白板连线、「幕后」和聊天一行（`backstage.js` 的 `ask`）。原来按关键词挑句子的 `question` 也走这里；开发层还没接。测试 `test/floor-ask.test.js`。
* 同一层几件同时做都看得见（2026-12-26，需求单 453，用户选「一个方向一排」「切换加一张对照图」「所有层，电脑和手机都改」）：以前每层只挑一件画。`desktop/src/floor-lines.js` 给每层的 `lines`，桌面白板一件一位执行员，点哪位下面就换到哪一件，手机一件一行；研究页顶上 `renderer/research-peers.js` 点名字换方向，成绩画在一张能收起的对照图里。能不能比、谁领先只看 `renderer/line-compare.js`：指标、单位、方向都一样才比。测试 `test/floor-lines.test.js`、`test/lines-e2e.js`。
* 「新消息」线（2026-12-26，用户看 Claude App 的「New」线，选「加线，打开就停在线上」）：`desktop/src/renderer/new-line.js`，首页、项目聊天室、手机聊天共用，看到哪儿记在本机 `chat.seen`（电脑和手机各记各的）。窗口在最前面而且滚到底才算看过；看过后线留到下次打开。你自己的话和幕后不算。没动过滚动时一直停在线上（没有线就停在底，页面排版晚一步稳定也跟着），所以让聊天室滚动的新代码要用 `scrollChatScroll(instant, true)` 或 `roomLine.rest()`，跳去某一句之前先 `roomLine.release()`。测试 `test/new-line.test.js`、`test/new-line-e2e.js`。
* 入口收拢、重复零件合一（2026-12-26，用户四条需求单）：跨项目的模型体验在「排行榜 → 研究实测」（2026-12-30 起入口在 设置 → 花销，⌘K 也到），不在单条任务里；设置里不再列喜好和派活改动，只留去「Memory」和「排行榜」的入口；常用角色在 设置 → 团队（「规划由谁做」岗位表 2026-12-30 已撤，由 AI 定）；「本项目避坑」在 Memory 的项目一栏。只有一份的零件：`renderer/machine-form.js`（加一台机器）、`renderer/material-supply.js`（补充资料）、`tool-words.js`（工具中文名）、`Mascots.person`（像素小人），别再各写一份。配对一律说「设置 → 手机」。测试 `test/shared-parts.test.js`。
* 退出就停干净，下次打开自动接着做（2026-12-27，用户「软件退出时就不要在后台工作了」，三张卡选定）：有活在做时关窗先问一句（现在就关、做完这一步再关、先不关），`desktop/src/quit-work.js`。每次 AI 运行都过 `Gate`（`core/ai-runner.js` 的 `runAI`），关上以后各层不再得到回答，账本停在最后一次存下的地方；AI 程序由 `planner.js` 的 `leave` 连同它起的东西一起结束。这台电脑上的训练一起停、下次重跑这一轮，服务器上的继续。要接着做的记在 `<userData>/quit-work.json`，`main.js` 的 `resumeWork` 用一次，说过「停下」的不动，开工批准过期的不自动接。新加会自己起程序的代码，要接进 `endPrograms`。测试 `test/quit-work.test.js`、`test/quit-e2e.js`。
* 过程卡会流式写、研究层画出内容（2026-12-28，用户「没有做到流式输出，而且研究层显示的太简略了」）：AI 正在写的话和每个动作由 `desktop/src/live-words.js` 逐字送到卡上（`work:words`），训练曲线、每轮成绩、审查意见、下一轮方向由 `run-figures.js` 给、`renderer/run-card.js` 画。AI 写多长都不拦，卡片只管露几行：正在写的固定四行（手机三行），写完收成一句，点开看全文。新加几路同时跑的活记得带 `part` 或 `lane`。测试 `test/live-words.test.js`、`test/run-card-live-e2e.js`。
* 总管听到就真的办（2026-12-27，用户「收到命令却不执行」，选「替你答好，最后点一下开跑」）：路线图在等用户时，对话里的话由 `desktop/src/roadmap-gate.js` 照 AI 写的 `gate` 办：答数据来源、走完伦理判断、按话重拟路线图，结果接在回答后面，没办成就照实说；必须有批件的仍问，开跑永远由用户点。「直接开始」不再当成改派活习惯。灵动岛「按这份路线开始」带上默认训练机（`research.js` `startDefaults`）。AI 说「我去转」而软件没做的地方都要补一句实话，别只留 AI 的话。测试 `test/roadmap-gate.test.js`。
* 先听懂再动手（2026-12-27，用户「现在总管没有判断过啊」「不止这句话」）：「网络刚才断了」曾因「刚才」两个字没经 AI 就补进了任务。现在每句话都由总管或那一层的 AI 读完再定，建需求、补需求没有字眼捷径；字眼只用来猜「可能是要软件办这件事」，猜到了先由 `desktop/src/heard-first.js` 请轻量 AI 看一眼（`main.js` 的 `meant`），是才办。连不上 AI 就什么都不动，出卡让用户点。新加听字眼就动手的功能必须先走 `meant`，漏判改提示词，别堆正则。窗口测试里总管的假 AI 是 `test/fake-coordinator.js`。测试 `test/heard-first.test.js`、`test/e2e.js`。
* 软件自己打开配对的浏览器（2026-12-27，用户选「自己打开，打不开就换路继续」）：调研等 Gemini 会员浏览器时，75 秒没动静就由 `desktop/src/paired-browser.js` 在后台打开它（连上来时记住是哪款），再等两分钟还没连上就改用 AI 联网检索接着做，在那一层的聊天和灵动岛说一声。时间都在 `gemini-member-surveys.js` 的 `_browserState`，电脑睡着的时间不算，用户说过停下的不动。新加会等外部东西的步骤，要么自己能解决、有等待上限，要么进「待你处理」，不许标成「正在做」一直等。测试 `test/paired-browser.test.js`。
* 聚焦与三框两种摆法（2026-12-30，UI-4，界面重构收官）：顶栏「聚焦 | 三框」或 `Cmd/Ctrl + \` 切换，默认聚焦，记在 `ui.viewMode`。三框是上框工作流、左下成果与执行、右下聊天；聊天就是原来那个 `#chat`，不克隆不重建，两个面板也只有一份，在白板浮窗和主区之间挪。上下和左右比例能拖，记在 `ui.three.row`、`ui.three.col`，双击还原。窗口小于 1180px 自动退回聚焦，小于 1440px 左栏收成图标轨。三框里选项目、选任务都留在三框（`app.js` 的 `goTask`）。`desktop/src/renderer/three-pane.js/.css`，约定见 `docs/modules/desktop-ui/agent.md`。测试 `test/three-pane.test.js`、`test/three-pane-e2e.js`。
* 选择题优先，都不满意就原地自己说（2026-12-30，用户「尽量不让用户答主观题」）：要用户拿主意时，AI 先给 2 到 4 个具体选项和一个推荐，只有猜不到的外部事实才直接问；靠提示词引导，不加正则拦。聊天室选择卡、回答里的岔路和 `ask_user` 都带「以上都不满意，自己说」，点了原地写一行，AI 按原话做、不再追问，空着也不许猜。零件只有一份：`desktop/src/renderer/own-words.js`；新加让用户选的卡片接 `onCustom` 或 `free`。约定见 `docs/modules/desktop-ui/agent.md`，测试 `test/choice-fallback.test.js`。
* 其他页面共用一个版式（2026-12-31，用户「在保证两个主视图不变的情况下我希望你把其他页面的排版的布局仔优化优化」）：作品、Memory、负载、排行榜、设置、任务页、研究页、调研文档、专家公寓的版心、标题和关闭按钮统一，归 `desktop/src/renderer/pages.css`（只在桌面加载）；设置改成一栏，先后与目录相同；整页打开时白板圆按钮收到顶栏。新加整页用它的 `--page-*` 变量和 `.page-close`，别碰聚焦和三框。约定见 `docs/modules/desktop-ui/agent.md`，测试 `test/pages-layout.test.js`。
