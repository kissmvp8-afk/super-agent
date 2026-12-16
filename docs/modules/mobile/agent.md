# 手机遥控、配对与通知

[返回仓库代码地图](../../../README.md#代码地图) · [桌面界面](../desktop-ui/agent.md) · [手机产品说明](../../mobile.md)

手机浏览器、PWA 和 Android 壳都打开由用户电脑提供的同一份 [index.html](../../../desktop/src/mobile/index.html)。[app.js](../../../desktop/src/mobile/app.js) 的 `api` 调用电脑上的 `/api/<动作>`。[phone.js](../../../desktop/src/phone.js) 的 `PhoneLink._serve` 处理 HTTP，`_act` 按动作检查参数，随后调用 [main.js](../../../desktop/src/main.js) 注入的 `phoneActions`。查手机功能先搜动作名。历史飞书问答适配器 [phone_approvals.py](../../../super_agent/phone_approvals.py) 的 `PhoneApprovals` 用于服务器任务审批，是另一条入口。

| 想找的功能单元 | 页面或原生入口 | 权威数据或下一跳 |
| --- | --- | --- |
| 扫码配对、忘记设备、换地址 | 电脑 [phone-drawer.js](../../../desktop/src/renderer/phone-drawer.js) → `phone:pair`。手机 app.js 的 `pair`、`addresses`、`resume` | phone.js 的 `pairing`、`_pair`、`_handoff`、`_resume`、`forget`。初始配对码一次有效，电脑保存设备令牌摘要，受保护的 API 通过请求头认证。 |
| 首页、小区公告栏、灵感箱、项目消息 | app.js 的 `refresh`、`drawStart`、`askAssistant`、`routeAsk` | `projects` 带 `district: true` 返回共用的 `district.items`。`state`、`ideas`、`messages`、`route-choice` 在 `_act` 查。共用的小区画面见 [neighborhood.js](../../../desktop/src/renderer/neighborhood.js)。 |
| 项目总管的项目卡 | `messages.projectCard` → app.js 的 `said` → 共用 [project-card.js](../../../desktop/src/renderer/project-card.js) | `ideas` 的 `prepare` 重试整理，项目内 `confirm` 须有 `allowStart`；`redirect` 配 `transfer / stay` 选择转回旧项目或继续新建，不启动任务。返回不同项目 id 时进入目标项目，`projects.archived` 显示源项目已归档。首页聊天向 AI 传最近 30 句，后端统一限长。`phone.test.js` 验证权限和字段边界，`phone-e2e.js` 验证按钮与状态同步。 |
| 看楼层、研究页、调研报告、论文与 `/` 命令 | app.js 的 `openRequest`、`loadDetail`、`drawReport`、`drawFloorOffice`；聊天框用 [slash-commands.js](../../../desktop/src/slash-commands.js) 的 `offered(..., { panels: false, mobile: true })` 过滤掉仅限桌面的面板与导出命令 | 按 `requests`、`research`、`research-choice`、`floor-document`、`paper-confirm` 找处理分支。`experimentCard` 保留方案 `stop` 标记，`answerExperiment` 与 `research-choice` 支持 `option: 'end'` 结束该层；`collect` 线下录入阶段向手机提示去电脑录入；`documentView` 返回调研 `field` 摘要、论文 `mockReview / rebuttal` 与截断标记。实验图用 [research-charts.js](../../../desktop/src/renderer/research-charts.js)。 |
| 开工、验收、改大纲、看模块和截图 | app.js 的 `startFlow`、`confirmSheet`、`drawModule`、`showShots` | phone.js 的 `outlineView`、`workView` 整理详情，动作包括 `approve`、`decide`、`answer`、`shot`、`point-feedback`。改写入动作时沿现有分支核对项目归属、`allowStart` 及后端确认。 |
| 断线重连、状态更新和离线操作 | app.js 的 `listen` 用带令牌的 fetch 流接收 `/api/events`，再触发 `refresh` | phone.js 的 `notify`、`_tell`、`_stream` 经 `_safeWrite` 隔离失效 SSE 连接，防止单台手机断链影响其余客户端。app.js 的 `READS`、`KEEPABLE`、`keepable` 区分重试与暂存，`sendKept` 重放允许的操作。新需求队列走 `sendQueued`。开工确认、合并和租机批准需要即时连接。 |
| 外网访问与固定 HTTPS 地址 | 电脑的 `phone:remote`、`phone:remote-open` → [tailnet.js](../../../desktop/src/tailnet.js) 的 `Tailnet.start` | [Go 程序](../../../desktop/tailnet/main.go) 通过 Tailscale Funnel 转发到电脑的手机服务。`PhoneLink.setPublic` 更新配对地址。[构建脚本](../../../desktop/build/build-tailnet.js) 决定打包哪份程序。 |
| 网页推送与点击通知 | app.js 的 `turnOnNotify`、`openLink`。[sw.js](../../../desktop/src/mobile/sw.js) 的 `push`、`notificationclick` | `push-key`、`push-subscribe` 登记订阅，[push.js](../../../desktop/src/push.js) 的 `checkSubscription` 校验目标，`PhoneLink.checkNow` 筛选新待办。网页推送要求安全上下文。 |
| Android 扫码、WebView、后台通知 | [setup.js](../../../desktop/android/assets/setup.js)、[MainActivity.java](../../../desktop/android/src/com/superagent/app/MainActivity.java) | WebView 加载已配对的手机页。原生后台走 `inbox-on`、`inbox`，由 [InboxJob.java](../../../desktop/android/src/com/superagent/app/InboxJob.java) 的 `check` 拉取消息。[AndroidManifest.xml](../../../desktop/android/AndroidManifest.xml) 声明权限与服务。 |
| 手势、页面过渡、共享组件 | [style.css](../../../desktop/src/mobile/style.css)、app.js 的 `show`、`morph` 与 [redraw.js](../../../desktop/src/renderer/redraw.js)；手机的 [settle.js](../../../desktop/src/mobile/settle.js) 配置动效范围与样式恢复 | 手机直接使用的桌面绘图脚本要同时在 index.html 和 phone.js 的 `PAGE_FILES` 可用。`PhoneLink._serve` 按 `index.html` 顺序动态合并为 `/mobile-kit.css`、`/mobile-kit.js`（仍保留各单文件路由和 `app.js`）并按请求头协商 `br`/`gzip`。新动作核对 `_act` 返回的数据是否适合发到手机。 |
| 首页、项目和楼层对话的背景 | 共用 [chat-surface.css](../../../desktop/src/renderer/chat-surface.css) | 背景随既有明暗主题取色，静止在视口后方，不接收点按、不改布局。减少透明度或增加对比度时改用纯色；入口在手机 index.html 与 phone.js 的 `PAGE_FILES`。 |

**定位例子**　电脑已出现调研报告而手机只看到标题，沿 `loadDetail` → `/api/floor-document` → `documentView` → `drawReport` 查字段在哪一步消失。手机能手动刷新、却收不到变更，则从 `notify` → `_stream` → `listen` 查。

**定向验证**　从仓库根目录进入 `desktop`，使用 Node 24。浏览器测试使用 Playwright Chromium，也可用 `PW_CHROMIUM` 指向已有 Chromium。这几项验证手机网页和电脑服务，Android 后台通知另需真机验收。

```sh
cd desktop
node --test test/phone.test.js test/push.test.js test/tailnet.test.js
node test/phone-e2e.js
node test/phone-remote-e2e.js
node test/phone-report-e2e.js
```

`projects` 返回各项目的 `liveProgress`。`outline` 在首稿入库前也可返回阶段、模型与计时，手机读取固定阶段说明。公开给手机的进度字段在桌面端汇总时限定。[手机接口](../../../desktop/src/phone.js) · [离线接口测试](../../../desktop/test/planning-progress.test.js)
