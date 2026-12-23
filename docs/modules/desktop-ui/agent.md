# 桌面界面与交互

[返回仓库代码地图](../../../README.md#代码地图) · [手机端与配对](../mobile/agent.md)

桌面窗口从 [main.js](../../../desktop/src/main.js) 的 `createWindow` 打开 [index.html](../../../desktop/src/renderer/index.html)。页面脚本由 HTML 依次加载，[app.js](../../../desktop/src/renderer/app.js) 负责切换视图、拉取状态和绑定操作。找按钮的后端时，先从点击回调取 `api.*` 名，再到 [preload.js](../../../desktop/src/preload.js) 查 `window.superAgent` 对应的 IPC，最后按通道名找主进程的 `handle`。业务状态由主进程或 Python 账本保存。

| 想找的功能单元 | 从这里开始 | 下一站 |
| --- | --- | --- |
| [聊天室里边写边长的回答，曲线拖动、追问](../../desktop-chat-interactive.md) | [answer-view.js](../../../desktop/src/renderer/answer-view.js) 一条消息一个元素，从开始写到以后重画都不换；[answer-blocks.js](../../../desktop/src/renderer/answer-blocks.js) 画图块；app.js 的 `answerNode / answerContext` 接线，`AnswerView.swap` 代替 `replaceChildren`，免得隔离框重载。 | [research-charts.js](../../../desktop/src/renderer/research-charts.js) 的 `cursor` 共用于 [实验曲线](../../../desktop/src/renderer/stage.js)、[研究页](../../../desktop/src/renderer/research.js) 和 [聊天汇报](../../../desktop/src/renderer/room.js)。拖动吸附采样点，方向键逐点查看，End 或「最新」恢复跟随。离线窗口测试见 [floor-steps-e2e.js](../../../desktop/test/floor-steps-e2e.js) 和 [floors-e2e.js](../../../desktop/test/floors-e2e.js)。[curve-cursor-e2e.js](../../../desktop/test/curve-cursor-e2e.js) 单独覆盖异步刷新和缺测。 |
| 对话拖入文件、图片，预览与移除 | [chat-attachments.js](../../../desktop/src/renderer/chat-attachments.js) 的 `bind/read/tile`；app.js 的 `homeFiles/projectFiles` 把 `dropZone` 绑到整个 `home/chat`，不能只绑底部 form | [attachment-types.js](../../../desktop/src/attachment-types.js) 共用格式与上限；[attachments.js](../../../desktop/src/attachments.js) 校验、保存和 `stageInto`。失败保留草稿，切项目/楼层不串附件。`chat-attachments-e2e.js` 用 Chromium 拖放协议传磁盘文件；只派发 DOM drop 不能证明原生文件拖放。完整接线见 [对话附件](../../desktop-chat-attachments.md)。 |
| 首页、切项目、项目总管对话、快速跳转 | [app.js](../../../desktop/src/renderer/app.js) 的 `goHome`、`goTo`、`renderProjectHub`、`renderCoordinatorMessage` | [quick-palette.js](../../../desktop/src/renderer/quick-palette.js) 显示 Cmd/Ctrl+K 结果，`buildPaletteItems` 在 app.js 准备条目。[idea-box.js](../../../desktop/src/renderer/idea-box.js) 管灵感卡，[thread-links.js](../../../desktop/src/renderer/thread-links.js) 管对话里的需求链接。 |
| 消息发出、连续发送、刷新时保持动画与阅读位置 | [talk-in.js](../../../desktop/src/renderer/talk-in.js) 的 `snap/play`；app.js 的 `drawTalk/renderMessages/renderProjectHub/renderComposerQueue` | `snap` 保存位置与正在播放的动画，`play` 转交动画到新节点，位移与淡入分开计时；先批量测量再播放。`play` 第五参是实际滚动视口，屏外、后台和减少动态效果时不播放。`nearChatBottom` 决定是否跟随回复。[talk-queue.js](../../../desktop/src/renderer/talk-queue.js) 的 `run(item, id)/currentEntry` 保持排队到开始处理的气泡身份，勿改回固定的临时编号。手机目前未加载 TalkIn。 |
| 聊天背景、输入框层次、明暗与辅助功能 | [chat-surface.css](../../../desktop/src/renderer/chat-surface.css) | 电脑与手机共用，颜色来自各自已有主题变量；电脑画在主面板，手机画在不接收点按的固定背景层。不要把背景放到消息列表上，不加动态渐变或滚动模糊。增加对比度、减少透明度和强制颜色时退回纯色。两端 HTML 与 phone.js 的 `PAGE_FILES` 都需加载。 |
| 小区建项目，项目总管整理具体项目卡 | 首页 `seedCard / foundSeed` 只显示名字和想法并进入项目；`renderCoordinatorMessage` 加载共用 [project-card.js](../../../desktop/src/renderer/project-card.js) | `api.ideaCard` 的 `prepare / confirm` 整理或确认；`redirect` 显示旧项目与理由，`transfer / stay` 选择转回或继续新建。转回后进入旧项目，源项目显示已归档。原始资料自动带入，不在首页直接提交需求；状态归属及恢复看 [总管模块](../district/agent.md)。 |
| 设计稿版本墙、图钉与对比选择 | [设计稿模块地图](../design/agent.md) | `DesignWall` 负责显示，`design:choose` 是墙和消息卡片唯一的选择入口。 |
| 灵动岛：实况小图、就地选、提示排队、桌面顶上那颗 | [isle.js](../../../desktop/src/renderer/isle.js) 的 `show/say/askCard/projects`，小图在 [isle-figure.js](../../../desktop/src/renderer/isle-figure.js)；app.js 的 `renderIsle`、`isleNews`、`openIsleAsk`、`tellDesk`。任何提示都走 `showToast`/`Isle.say`，不要再加别的浮条 | 数从 [isle-live.js](../../../desktop/src/isle-live.js) 经 `projects:list` 的简报来。桌面那颗是 [desk-isle.js](../../../desktop/src/desk-isle.js) 开的独立透明窗口（页面接口 [desk-isle-preload.js](../../../desktop/src/desk-isle-preload.js)）：主页面用 `isle:desk` 告诉它画什么（`IsleFigure.urgent`：等你拿主意的项目在前，再是刚才在看的，再到其他；软件里的那颗用 `pick`），点按经 `isle:act` 回到主页面的 `pickCard`。 |
| 小区、公告栏、楼门旗子 | [neighborhood.js](../../../desktop/src/renderer/neighborhood.js) 的 `Neighborhood.mount`，顶部入口见 app.js 的 `renderAttention` | [city-model.js](../../../desktop/src/renderer/city-model.js) 画立体楼群，[city-street.js](../../../desktop/src/renderer/city-street.js) 画巡逻和旗子，[mascots.js](../../../desktop/src/renderer/mascots.js) 提供像素人物。待办的内容、去重和归属查主进程 [attention.js](../../../desktop/src/attention.js)。 |
| 楼层办公室、模块房间、专家大堂、蜂群并行可视化与调控 | app.js 的 `drawFloorOffice`、`renderOffice`、`renderSwarmOverview`（每行含 `−`/`+`/`单路` 细线操控与限流摘要）、`setSwarmCount`、`renderFloorNav` → [building.js](../../../desktop/src/renderer/building.js) 的 `Building.mount` | [floors.js](../../../desktop/src/renderer/floors.js) 的 `FloorsView.mount` 组织楼层界面与楼层蜂群徽章（含限流摘要提示）。[floor-steps.js](../../../desktop/src/renderer/floor-steps.js) 与手机共用，显示步骤、动态限流带与蜂群各路轨道（数据来自 [swarm-view.js](../../../desktop/src/swarm-view.js)，每路带难度/模型/思考强度签并可点击展开选型注脚），操控按钮派发 `floor-steps:swarm-set` 由桌面 `api.setSwarm`（[preload.js](../../../desktop/src/preload.js) → `swarm:set`）或手机 `/api/swarm` 原地改路数。[office.js](../../../desktop/src/renderer/office.js) 画角色与消息。[expert-office.js](../../../desktop/src/renderer/expert-office.js) 的 `ExpertOffice.open` 打开专家公寓。 |
| 大纲、开工、进度、验收和交付 | app.js 的 `openOutline`、`renderOutline`、`renderWork`、`renderDetail`、`renderDelivery` | [activity.js](../../../desktop/src/renderer/activity.js) 生成进度文字，[professional-view.js](../../../desktop/src/renderer/professional-view.js) 显示专业汇报，[friendly.js](../../../desktop/src/renderer/friendly.js) 解释错误与可选操作。 |
| 调研报告、写作章节、研究实验与曲线 | app.js 的 `renderDocument` 处理调研和写作，`openResearch` 进入实验页 | [research.js](../../../desktop/src/renderer/research.js) 的 `ResearchView.mount` 和 [research-charts.js](../../../desktop/src/renderer/research-charts.js) 负责画页面。数据分别走 `floors:document` 和 `research:view`。 |
| 代码对比、试玩、在截图上指出问题 | [code-viewer.js](../../../desktop/src/renderer/code-viewer.js) 的 `createCodeViewer`、app.js 的 `previewBar`、[point-feedback.js](../../../desktop/src/renderer/point-feedback.js) | [preview-actions.js](../../../desktop/src/preview-actions.js) 处理 `code:view`、`preview:launch` 和 `preview:capture`。[preview.js](../../../desktop/src/preview.js) 保存试玩制品。`preview:feedback` 在主进程接收，[preview-points.js](../../../desktop/src/preview-points.js) 整理标注。 |
| 浏览器小窗、用户接管、AI 操作网页 | `api.openBrowser()` → `browser:open` → [main.js](../../../desktop/src/main.js) 的 `browserPane`。工具栏在 [browser-bar.js](../../../desktop/src/renderer/browser-bar.js) | [browser-bar-preload.js](../../../desktop/src/browser-bar-preload.js) 暴露小窗工具栏接口。[browser-pane.js](../../../desktop/src/browser-pane.js) 的 `BrowserPane.act` 处理页面操作和风险确认。[browser-bridge.js](../../../desktop/src/browser-bridge.js) 和 [browser-mcp.js](../../../desktop/src/browser-mcp.js) 把 AI 工具调用转交给它。系统 Chrome 登录另查 [chrome-pane.js](../../../desktop/src/chrome-pane.js)。 |
| 需求页的五折（需求、大纲、动工、验收、成品），研究页一轮一折 | [fold-book.js](../../../desktop/src/renderer/fold-book.js) 的 `mount / settle`：哪一折展开由状态定，点书脊翻过去；[work-lanes.js](../../../desktop/src/renderer/work-lanes.js) 是动工那折的工位条；[seal.js](../../../desktop/src/renderer/seal.js) 盖画诺、检讫、落成三枚印 | 内容仍由 app.js 的 `renderOutline / renderWork / renderDelivery` 填；测试 [fold-book.test.js](../../../desktop/test/fold-book.test.js)、[result-views-e2e.js](../../../desktop/test/result-views-e2e.js)。 |
| 首页天际线铺满、牌打在街上 | [home-sky.js](../../../desktop/src/renderer/home-sky.js) 的 `place`：按窗口高矮算街面和牌的大小；开始聊天时 `.home.talking` 收成顶上一条 | 首页回答和手机共用 `AnswerView.talk`；app.js 的 `homeAnswer`。 |
| 控制室：AI 班底、花销、点头、手机、笔记、团队、其他，一页（⌘,） | [control-room.js](../../../desktop/src/renderer/control-room.js) 的 `ControlRoom.mount`；app.js 的 `room`、`openSettings / openHelpers / openPermits / openPhone` 只是翻到哪一处 | 勾选框、开关、下拉框、展开箭头全软件一套，在 [controls.css](../../../desktop/src/renderer/controls.css)。它和 Memory 页互相让开。 |
| 中等窗口（1000 到 1279 宽）左栏收成书脊 | app.js 的 `middling`，motion.css 的 `.side-left.slim` | 指针或键盘进去就展开，盖在页面上，不挤聊天。 |
| 登录终端、点头记录 | app.js 的 `openTerminal`。点头见 [permits-drawer.js](../../../desktop/src/renderer/permits-drawer.js) | `terminal:open` 在主进程校验服务与启动类型，[terminals.js](../../../desktop/src/terminals.js) 的 `Terminals` 处理输入、尺寸与退出。诊断与更新入口分别在 [diagnostics.js](../../../desktop/src/renderer/diagnostics.js)、[app-update.js](../../../desktop/src/renderer/app-update.js)。 |
| 各家 AI 的头像（官方标志，官方颜色），干活的金光、换人翻面 | [ai-face.js](../../../desktop/src/renderer/ai-face.js) 的 `AiFace.fill / svg`，动效在 [ai-face.css](../../../desktop/src/renderer/ai-face.css)；步骤上写的和查的两位一起画用 step-flow.js 的 `stepBadges` | 电脑和手机共用。加一家 AI 就在 `MARK` 和 `NAME` 各添一行，`ai-face.test.js` 会查漏。楼层里干活的像素小人仍在 mascots.js。 |
| 颜色、字号、页面切换和重复播放的动效 | [tokens.css](../../../desktop/src/renderer/tokens.css)、[style.css](../../../desktop/src/renderer/style.css)、[water.css](../../../desktop/src/renderer/water.css)、[motion.css](../../../desktop/src/renderer/motion.css) | 两端共用 [redraw.js](../../../desktop/src/renderer/redraw.js) 的 `Settle.observe`，让重新渲染的元素保留动效状态。桌面跳过的流式面板在 [settle.js](../../../desktop/src/renderer/settle.js)。改办公室或小区时也查 [building.css](../../../desktop/src/renderer/building.css)、[neighborhood.css](../../../desktop/src/renderer/neighborhood.css) 和减少动态效果的分支。 |
| 小窗选哪家 AI、试玩是否完成了点按步骤 | [browser-agent.js](../../../desktop/src/browser-agent.js) 的 `runTask` 接工具栏发出的任务。 | 预览里的试玩步骤走 [browser-trials.js](../../../desktop/src/browser-trials.js) 的 `inWindow`，步骤文字由 [trial-steps.js](../../../desktop/src/renderer/trial-steps.js) 生成。 |

**定位例子**　两端研究曲线都不对，先查共用的 [research-charts.js](../../../desktop/src/renderer/research-charts.js)。只有桌面不对，则从 `openResearch` 跟到 `api.researchView` 检查收到的数据。手机也加载部分 renderer 脚本，替换共享文件或增加依赖时，同步核对 [phone.js](../../../desktop/src/phone.js) 的静态文件清单 `PAGE_FILES`。

**定向验证**　从仓库根目录进入 `desktop`，使用 Node 24 和已安装的桌面依赖。Linux 真窗口测试通过 Xvfb 启动。

```sh
cd desktop
node --test test/chat-attachments.test.js
node --test test/project-intake.test.js
xvfb-run -a node test/idea-intake-e2e.js
xvfb-run -a node test/chat-attachments-e2e.js
node --test test/building-jobs.test.js test/thread-links.test.js test/talk-break.test.js
node --test test/talk-in.test.js test/talk-queue.test.js
xvfb-run -a node test/talk-in-e2e.js
node --test test/isle.test.js
node --test test/trouble-desk.test.js test/friendly.test.js
xvfb-run -a node test/trouble-e2e.js
xvfb-run -a node test/desk-isle-e2e.js
xvfb-run -a node test/e2e.js
xvfb-run -a npx electron --no-sandbox test/browser-pane-e2e.js
xvfb-run -a npx electron --no-sandbox test/point-feedback-e2e.js
```

`talk-in-e2e.js` 使用本地替身 AI，冻结真实 Electron 动画的播放位置，检查重画时位置、缩放和透明度连续，以及排队、重复发送、历史阅读、视口裁剪、后台和减少动态效果。它不测真实设备帧率。动画节奏参考 [Apple HIG Motion](https://developer.apple.com/design/human-interface-guidelines/motion)：短促、克制、可中断；不复刻系统私有的 iMessage 参数。

大纲页用 `PlanningDisplay.outline` 显示实际阶段、模型、摘要与可折叠的脱敏日志。项目总管用 `PlanningDisplay.hub` 展示楼层决策和跳转入口。两处共用每秒刷新一次的时钟。用 `node desktop/test/planning-progress-e2e.js` 验证生产页面，系统安装的 Chromium 可通过 `CHROMIUM_PATH` 指定。[显示组件](../../../desktop/src/renderer/planning-progress.js) · [Chromium 验收](../../../desktop/test/planning-progress-e2e.js)

**白板与蜂群协作**　[app.js](../../../desktop/src/renderer/app.js) 的 `openBoard / loadTeam` 切换[剖面](../../../desktop/src/renderer/board-section.js)、[蛛网](../../../desktop/src/renderer/board.js)（`setLook`，记在 `board.look`）和[蜂群协作](../../../desktop/src/renderer/collaboration.js)。后者按任务筛选和下钻，`floors:list(true)` 通过 [collaboration.js](../../../desktop/src/collaboration.js) 逐房间生成步骤、当前调用、执行单、科研记录和可评价成果，`board:changed` 合并刷新。手机与普通楼层列表不请求这些详细数据。验证见 [collaboration.test.js](../../../desktop/test/collaboration.test.js)、[floor-steps-e2e.js](../../../desktop/test/floor-steps-e2e.js)。

[科研流程检查与操作说明](../../research-workflow-review.md) · [多席位、刷新和窄屏检查](../../../desktop/test/collaboration-e2e.js)。在 desktop 目录运行 `CHROMIUM_PATH=/usr/bin/chromium node test/collaboration-e2e.js`。

**浮动白板的四张图**　保留原有蛛网，在「蜂群协作」点不同需求。主进程 [board-history.js](../../../desktop/src/board-history.js) 的 `History` 记录派发和退出，[swarm-figures.js](../../../desktop/src/renderer/swarm-figures.js) 的 `create` 绘制关系、回放、证据、模型体验。[decision-log.js](../../../desktop/src/decision-log.js) 处理项目级决定，与调用轨道分开。视图只读运行状态，回放不触发模型。用 [collaboration-e2e.js](../../../desktop/test/collaboration-e2e.js) 检查交互和窄屏。样式在 [swarm-figures.css](../../../desktop/src/renderer/swarm-figures.css)：只取浮动白板的苹果色令牌（`--wf-*`），用阴影不用描边；类名前缀 `co-`（列表与详情）和 `sw-`（四张图），`sf-` 属于步骤树 step-flow.css。同一任务同一视图的刷新原地更新（选中、回放游标、气泡位置都过渡），只有换视图或换任务才播放入场；系统开了「减少动态效果」时全部静止。

**出错的「断线」图**　[trouble-figure.js](../../../desktop/src/renderer/trouble-figure.js) 的 `card` 画图、一句话和一个按钮，`mend` 放「接上了」；其余收进「···」。数据是 [trouble-desk.js](../../../desktop/src/trouble-desk.js) 的 `view`，随 `state.troubles`、`trouble:changed`、待你处理的 `trouble` 字段到页面和手机，不带路径。研究层、报告、模块、大纲由 [trouble-actions.js](../../../desktop/src/trouble-actions.js) 接进来。加一种原因：在 [friendly.js](../../../desktop/src/renderer/friendly.js) 的 `CAUSES`、`HEAD`、`GO` 和图的 `DRAW` 里各加一项；`heal` 里的才会自己重试。
