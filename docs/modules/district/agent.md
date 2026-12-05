# 小区、总管与待处理事项

[返回代码地图](../../../README.md#代码地图)

首页输入框找小区总管，项目内输入框找项目总管。调试一句话的去向，先确认用户是从哪一个输入框发出的。已经选定楼层时查[楼层对话](../floors/agent.md)。

| 用户说的功能 | 维护入口和功能单元 |
| --- | --- |
| “我的项目都怎么样了”，小区改名 | 桌面 `assistant:ask` 和手机首页共用 [phone.js](../../../desktop/src/phone.js) 的 `askAssistant`。[neighborhood.js](../../../desktop/src/neighborhood.js) 的 `buildingBrief` 汇总一栋楼，[attention.js](../../../desktop/src/attention.js) 的 `districtReport` 汇总各楼的进度、待办和花费。改名从 [main.js](../../../desktop/src/main.js) 的 `district:set-name` 到 [settings.js](../../../desktop/src/settings.js) 的 `setDistrictName`。 |
| “记个想法，下次接着聊”，确认建楼或加到已有项目 | [idea-guide.js](../../../desktop/src/idea-guide.js) 的 `related`、`missing`、`apply` 匹配卡片并补齐背景。[idea-inbox.js](../../../desktop/src/idea-inbox.js) 的 `IdeaInbox.turn` 保存对话，`act` 处理确认和归档。[idea-actions.js](../../../desktop/src/idea-actions.js) 的 `planter` 才把已定背景交到目标项目。桌面入口是 `ideas:card`，两端共用 [idea-box.js](../../../desktop/src/renderer/idea-box.js)。 |
| “这句话是补充，还是另开需求” | [main.js](../../../desktop/src/main.js) 的 `coordinator:send` → `coordinatorTurn`；[coordinator.js](../../../desktop/src/coordinator.js) 的 `routeRequest` 检查未完成需求，`pickCoordinatorJob` 选总管；需要用户选择时由 `coordinator:route-choice` 回到原消息。[project-store.js](../../../desktop/src/project-store.js) 的 `routeQuestion`、`attachSupplement` 管理这段关联。 |
| “一口气说了几件事”“这件另外做”“先放三天” | [request-split.js](../../../desktop/src/request-split.js) 的 `parseSplit` 整理跨层需求；[request-scope.js](../../../desktop/src/request-scope.js) 的 `checkScope`、`parseOutOfScope` 识别范围外工作；[request-snooze.js](../../../desktop/src/request-snooze.js) 的 `pickTarget` 定位暂缓对象。记住选择用 `ProjectStore.snooze`。自然语言代替按钮的动作在 [assistant-intents.js](../../../desktop/src/assistant-intents.js)。 |
| “为什么电脑、手机、楼门口的待办数不同” | [attention.js](../../../desktop/src/attention.js) 的 `requestNeeds` 将需求状态变成待办，`districtView` 统一按楼分组。待办在总管对话里的展示用 [pending-cards.js](../../../desktop/src/pending-cards.js) 的 `cardsFor`；新卡去重用 [card-push.js](../../../desktop/src/card-push.js) 的 `fresh`。决定卡片自身状态在 [decision-cards.js](../../../desktop/src/decision-cards.js)。 |
| “总管正在干什么”“为什么离开后只收到一条简报” | [doing.js](../../../desktop/src/doing.js) 的 `track / watchRun` 把当前操作变成一行进度，[doing-line.js](../../../desktop/src/renderer/doing-line.js) 负责显示。[report-digest.js](../../../desktop/src/report-digest.js) 的 `describe / summarize` 整理模块汇报，[notify.js](../../../desktop/src/notify.js) 的 `Notifier` 处理桌面通知。 |

**对话附件。** 桌面 `assistant:ask` 接受附件或私有句柄；有附件时必须交给可读文件的 AI。`IdeaInbox.turn` 保存附件句柄，`planter` 在开工前交给需求。文件字节不进消息历史或 localStorage，详见 [附件流程](../../desktop-chat-attachments.md) 与 `chat-attachments.test.js`。

**数据归属。** 项目的简报、对话、补充和暂缓日期由 `ProjectStore` 存在桌面私有目录的 `projects-coord.json`。灵感卡在 `ideas.json`，由 `IdeaInbox.sync` 同步到用户的 Obsidian 灵感箱。公告栏是各项目状态的只读汇总，处理动作必须写回对应需求、楼层或预算账本。

**排查例子。** 项目里的补充被当成新需求时，先在 `routeRequest` 看输入的未完成需求，再看 `coordinatorTurn` 选中的分支，最后核对 `ProjectStore` 中的提问是否仍绑定原消息。

**定向验证。** 从仓库根目录按改动选择。

```sh
node --test desktop/test/project-coordinator.test.js desktop/test/request-split.test.js desktop/test/request-scope.test.js desktop/test/request-snooze.test.js
node --test desktop/test/idea-inbox.test.js desktop/test/neighborhood.test.js desktop/test/pending-cards.test.js desktop/test/card-push.test.js desktop/test/decision-cards.test.js
```
