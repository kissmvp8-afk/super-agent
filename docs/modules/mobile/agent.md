# 手机遥控、配对与通知

[返回仓库代码地图](../../../README.md#代码地图) · [桌面界面](../desktop-ui/agent.md) · [手机产品说明](../../mobile.md)

手机浏览器、PWA 和 Android 壳都打开由用户电脑提供的同一份 [index.html](../../../desktop/src/mobile/index.html)。[app.js](../../../desktop/src/mobile/app.js) 的 `api` 调用电脑上的 `/api/<动作>`。[phone.js](../../../desktop/src/phone.js) 的 `PhoneLink._serve` 处理 HTTP，`_act` 按动作检查参数，随后调用 [main.js](../../../desktop/src/main.js) 注入的 `phoneActions`。查手机功能先搜动作名。历史飞书问答适配器 [phone_approvals.py](../../../archive/server-prototypes/super_agent/phone_approvals.py) 的 `PhoneApprovals` 用于服务器任务审批，是另一条入口。

| 想找的功能单元 | 页面或原生入口 | 权威数据或下一跳 |
| --- | --- | --- |
| 扫码配对、忘记设备、换地址 | 电脑 [phone-drawer.js](../../../desktop/src/renderer/phone-drawer.js) → `phone:pair`。手机 app.js 的 `pair`、`addresses`、`resume`。引导一律写「设置 → 手机」 | phone.js 的 `pairing`、`_pair`、`_handoff`、`_resume`、`forget`。初始配对码一次有效，电脑保存设备令牌摘要，受保护的 API 通过请求头认证。 |
| 两页：聊天和白板（2026-12-18 用户：「手机尽可能轻量化，只留白板和交流」） | app.js 的 `setTab`（输入框左边一颗圆钮 `.flip` 画着另一页，写字时让位；两页同一格里左右滑）、`refresh` | 研究「选下一轮」由 `chooseRound` 先取这一轮的 `version`、核对选项没变再交 `research-choice`。旧的项目列表、项目聊天室、需求详情、概览、模块页、现场抽屉都已删除（phone-room.js、settle.js 一并去掉）。要你点头的事都在聊天页：右上角圆钮 `#decide-seal`（橙色数字）开决定卡片（`projects` 带 `district: true` 的 `district.cards`，与电脑首页同一份 [pending-cards.js](../../../desktop/src/pending-cards.js) `homeCards`），电脑在等的权限请求是输入框上方的卡片（`drawAsks`）。 |
| 小区总管的图文汇报 | app.js 的 `askAssistant`、`chatTurn` → 共用 [report-blocks.js](../../../desktop/src/renderer/report-blocks.js) | 回答里的 `blocks` 由 [district-blocks.js](../../../desktop/src/district-blocks.js) 从项目简报、待你处理看板、花费账数出来（attention.js `districtReport`、neighborhood.js `briefAnswer`），phone.js 用 `cleanBlocks` 只放行画图要的字段。AI 不碰数字。有图时文字只留第一句，其余收在「文字版」。电脑首页同一套图块（renderer/app.js `talkTurn`）；手机传 `rows: true`，几个项目收成一张清单，一行一个，等你的先展开（2026-12-22）。 |
| 一句话转给项目总管 | phone.js 的 `surely`、`handTo` | 小区总管的 AI 认出是某个已有项目（只指一个、不是要另开新项目）就直接 `sendCoordinator`，回答带 `forwarded`（项目、放在哪一层），手机画成一颗「→ X 的总管」小签；拿不准才出选项。 |
| 白板（2026-12-22 起一个项目一棵树，代替蛛网） | app.js 的 `drawBoard`、`loadBoard`、`goBoard`；[tree.js](../../../desktop/src/mobile/tree.js)（一层一根枝，一步一片叶，蜂群从一点分出几根细枝；超过 12 步的一层只画在做的附近；手机不再取 board.js） | 动作 `board`（phone.js）→ main.js `boardFor`，楼层经 [board-feed.js](../../../desktop/src/renderer/board-feed.js) `live` 喂给白板（电脑同一份）。一次一个项目，等你的、在做的排前；整块白板左右滑换项目，树只上下滑；点一层或一片叶开步骤树（[step-flow.js](../../../desktop/src/renderer/step-flow.js)、board-detail.js），层名旁的「等你」开决定卡片。 |
| 写回确认与合并 | `drawAsks` 用同一 `proposalId` 调 `ask-answer`。`mergeFlow` 从 `work` 读取 PR 编号和 `targetDigest`，原样交给 `merge`。[githubView](../../../desktop/src/phone.js) 保留 PR 的 `degradedReview`，手机合并确认框同步显示「同厂商降级盲审」。 | [chat-ask.js](../../../desktop/src/chat-ask.js) 只接受第一次有效回答，清卡同步到两端。实例澄清的卡和电脑是同一份（`example`、`free`），「都不对」写的话经 `said` 交回，最多 500 字。[phone-ipc.js](../../../desktop/src/ipc/phone-ipc.js) 核对手机批准的 PR 版本。 |
| 断线重连、状态更新和离线操作 | app.js 的 `listen` 用带令牌的 fetch 流接收 `/api/events`，再触发 `refresh` | phone.js 的 `notify`、`_tell`、`_stream` 经 `_safeWrite` 隔离失效 SSE 连接，防止单台手机断链影响其余客户端。app.js 的 `READS`、`KEEPABLE`、`keepable` 区分重试与暂存，`sendKept` 重放允许的操作。新需求队列走 `sendQueued`。开工确认、合并和租机批准需要即时连接。 |
| 外网访问与固定 HTTPS 地址 | 电脑的 `phone:remote`、`phone:remote-open` → [tailnet.js](../../../desktop/src/tailnet.js) 的 `Tailnet.start` | [Go 程序](../../../desktop/tailnet/main.go) 通过 Tailscale Funnel 转发到电脑的手机服务。`PhoneLink.setPublic` 更新配对地址。[构建脚本](../../../desktop/build/build-tailnet.js) 决定打包哪份程序。 |
| 网页推送与点击通知 | app.js 的 `turnOnNotify`、`openLink`。[sw.js](../../../desktop/src/mobile/sw.js) 的 `push`、`notificationclick` | `push-key`、`push-subscribe` 登记订阅，[push.js](../../../desktop/src/push.js) 的 `checkSubscription` 校验目标，`PhoneLink.checkNow` 筛选新待办，权限请求等了 `ASK_WAIT`（20 秒）没人答才算（`_asksWaiting`）；通知的字由 `cardWords`、`askWords` 写：问题、推荐和其余选项。网页推送要求安全上下文。 |
| 手机网页顶上的灵动岛胶囊（2026-12-22 用户「电脑上灵动岛有的，手机上也要有」） | app.js 的 `drawIsle`、`isleSay`、`openIsle`/`drawIsleSheet`；index.html 的 `#isle`、`#isle-sheet` | 和电脑那颗同一套：平时画正在做的活的小图和数（共用 [isle-figure.js](../../../desktop/src/renderer/isle-figure.js) 的 `pick`/`draw`/`number`/`ring`，数据是 `projects` 动作里简报 room 的 `live`），两件并行多一颗小圆；几件事等你只在右上角圆钮上（2026-12-23），新来一件就说出它的问题，点一下打开那张决定卡片；这页的短 `toast` 从胶囊说，放不下的（`isleFits`）和有弹层时仍在底部；点开是每个项目一行（进度环、在做什么、小图、等你几件），点一行去它的白板，点行尾的「等你 N」直接打开那个项目的决定卡（`openDecide`，2026-12-26；两颗是并排的按钮，别套在一起）。白板页和连不上电脑时收起。 |
| iPhone 灵动岛进度（PushWard，2026-12-22） | 电脑设置「其他」里的「手机灵动岛显示进度」：app.js 的 `pwShow`，preload 的 `pushward*` | [pushward.js](../../../desktop/src/pushward.js) 的 `create`/`check` 从 main.js `listProjects({ allRooms: true })` 的简报读每件活的 `phase`（[live-phase.js](../../../desktop/src/live-phase.js) `phaseOf`，neighborhood.js 写进每个 room），段一换、等你 / 不等你、做完时调 PushWard 的 `POST /activities` 和 `PATCH /activities/{slug}`；电脑灵动岛那张小图（room 的 `live`）也画到手机：曲线用 timeline、模块格子和章条用 gauge、其余用 steps（`figureOf`/`contentOf`），图上的数每条至多半小时、按月匀着推（`paced`）。默认关；Key 在系统钥匙串（secrets.js 的 `pushward`）；免费档同时 5 条、每月 250 次在本地守着，429 暂停到重置。说明见 [desktop-pushward.md](../../desktop-pushward.md)。 |
| 安卓灵动岛进度（安卓 16 实时通知，2026-12-23） | 安卓 App 打开通知后自动有：[LiveUpdates.java](../../../desktop/android/src/com/superagent/app/LiveUpdates.java)、[LiveTick.java](../../../desktop/android/src/com/superagent/app/LiveTick.java)（有活在做时约每分钟取一次）、InboxJob 每约 15 分钟 | phone.js 的动作 `live` → [live-rooms.js](../../../desktop/src/live-rooms.js) 的 `phoneLive`：在做和等你的每件活一条（等你的在前，最多 8 条）、状态栏胶囊里那几个字 `chip`、进度条 `bar`、点开去哪 `url`；做完、停下的只给 id 和一句话。和 PushWard 共用 `liveOf`/`figureOf`/`roomsOf`，两部手机上看到的是同一个样子。小米 HyperOS 3、OPPO/一加 ColorOS 16、vivo OriginOS 6、荣耀 MagicOS 10 直接上岛，三星 One UI 8.5 起多一个 extra 进 Now Bar；安卓 15 及以前是普通常驻通知。测试 `test/live-rooms.test.js`、phone.test.js 的「安卓灵动岛」。 |
| Android 扫码、WebView、后台通知 | [setup.js](../../../desktop/android/assets/setup.js)、[MainActivity.java](../../../desktop/android/src/com/superagent/app/MainActivity.java) | WebView 加载已配对的手机页。原生后台走 `inbox-on`、`inbox`，由 [InboxJob.java](../../../desktop/android/src/com/superagent/app/InboxJob.java) 的 `check` 拉取消息。[AndroidManifest.xml](../../../desktop/android/AndroidManifest.xml) 声明权限与服务。 |
| 手势、页面过渡、共享组件 | [style.css](../../../desktop/src/mobile/style.css)、app.js 的 `setTab`、`goBoard`、`sheetIn`/`sheetOut` | 时间和曲线一律读 [motion.js](../../../desktop/src/renderer/motion.js)。手机直接使用的桌面绘图脚本要同时在 index.html 和 phone.js 的 `PAGE_FILES` 可用。`PhoneLink._serve` 按 `index.html` 顺序动态合并为 `/mobile-kit.css`、`/mobile-kit.js`（仍保留各单文件路由和 `app.js`）并按请求头协商 `br`/`gzip`。新动作核对 `_act` 返回的数据是否适合发到手机。 |
| 首页、项目和楼层对话的背景 | 共用 [chat-surface.css](../../../desktop/src/renderer/chat-surface.css) | 背景随既有明暗主题取色，静止在视口后方，不接收点按、不改布局。减少透明度或增加对比度时改用纯色；入口在手机 index.html 与 phone.js 的 `PAGE_FILES`。 |

**定位例子**　电脑已出现调研报告而手机只看到标题，沿 `loadDetail` → `/api/floor-document` → `documentView` → `drawReport` 查字段在哪一步消失。手机能手动刷新、却收不到变更，则从 `notify` → `_stream` → `listen` 查。

**定向验证**　从仓库根目录进入 `desktop`，使用 Node 24。浏览器测试使用 Playwright Chromium，也可用 `PW_CHROMIUM` 指向已有 Chromium。这几项验证手机网页和电脑服务，Android 后台通知另需真机验收。

```sh
cd desktop
node --test test/phone.test.js test/phone-lite.test.js test/phone-tree.test.js test/push.test.js test/pushward.test.js test/live-rooms.test.js test/tailnet.test.js
node test/phone-e2e.js
SUPER_AGENT_E2E_DUAL_DELIVERY=1 node test/e2e.js
node test/phone-remote-e2e.js
```

双端交付实测需可配对的局域网地址和 Chromium（可用 `PW_CHROMIUM` 指定）。手机模拟器先点击，延迟发送直到桌面确认，验证旧回答返回 409、两端清卡且只有一份对应备份。

`outline` 在首稿入库前也可返回阶段、模型与计时，手机读取固定阶段说明。公开给手机的进度字段在桌面端汇总时限定。[手机接口](../../../desktop/src/phone.js) · [离线接口测试](../../../desktop/test/planning-progress.test.js)

### 手机成员
- 在电脑设置的「手机」选择「成员」，仅绑定当前项目。旧配对默认为 owner。配对权限由 `desktop/src/ipc/phone-ipc.js` 和 `desktop/src/phone.js` 生成，恢复地址不改变权限，断开设备即撤销。成员没有事件流、通知、聊天、审批或项目目录访问权限。
- `desktop/src/mobile/app.js` 只为成员列出等待 collect 的实测轮次。提交后研究停在分析前，待本人继续。附件需先传，[member-quarantine.js](../../../desktop/src/member-quarantine.js) 与 `super_agent/asset_quarantine.py` 校验 PNG、JPEG、PDF、5 MiB 上限。仅在支持 POSIX 私有权限的平台写入应用数据 data/member-quarantine，最多 200 件，无自动释放或执行。
- 验证 `cd desktop && node --test test/phone-roles.test.js test/phone.test.js test/phone-lite.test.js test/research-records.test.js test/architecture.test.js`。根目录运行 `python3 -m unittest tests.test_member_upload tests.test_local_backend tests.test_desktop_resources`。

红线（删除、付费、退回、公开、合并）在本人的手机上点了就算（2026-12-26 用户「红线手机上也要能点」），成员的手机和飞书不能。「放进项目」、付费和预算卡片的选项经 `card-act` 交给 `card-actions.js` 办。权限检查见 `desktop/src/phone.js` 和 `desktop/src/chat-ask.js`。验证 `cd desktop && node --test test/phone.test.js test/chat-ask.test.js test/feishu-bridge.test.js`。
- 真实浏览器录入与 5 MiB 隔离验证用 `cd desktop && node test/phone-member-e2e.js`。可用 PW_CHROMIUM 指定浏览器路径。该测试需要支持 POSIX 文件权限的 Python 后端。
