# 项目聊天室记录与旧数据迁移

[返回代码地图](../../../README.md#代码地图)

[room-log.js](../../../desktop/src/room-log.js) 的 `RoomLog` 是总管、楼层、层间递单和联合方案事件的唯一消息存储。每个项目按文件夹 SHA-256 保存到私有 `rooms/`，不写用户项目文件夹。`append/update/page/recent/find` 都校验输入；每项目同步文件锁保护多实例，写盘用 `writeStateJson`。卡片更新只准改白名单字段，对旧快照上的同字段冲突明确报错。

`ProjectStore` 与 `FloorStore` 的旧 `messages/chat` 仅作为兼容投影提供给业务代码，保存到旧文件的值冻结在迁移时；AI 通过 `recent` 读各自的对话范围。`FloorStore.save` 为 tickets/joint 追加稳定事件，事件按 ID 解析实时业务状态，后续保存不改变时间线位置。

`main.js` 的 `roomPageView` 给 `project:hub.room` 与 `room:page` 返回同一页。页面的 [room-records.js](../../../desktop/src/renderer/room-records.js) 只把记录映射为现有消息节点；顶部按钮加载更早的，保留滚动锚点并防重复请求/跨项目晚到响应。手机 `room-page` 只读且不回传任意元数据；旧 `messages` 和楼层 `chat` 返回同一记录的范围投影，原权限检查不变。

**迁移和回滚。** 首次打开项目时先把两个旧文件备份为 `*.bak-room-v1`（已有的不覆盖），合并消息与事件、保持旧 ID、缺时间的排在来源最前；冲突的第二条用确定性新 ID 并保留 `originalId`。先写数据，再写文件内 `migrated` 标记，中断重跑不会重复。旧字段在本次 v1 不删除也不镜像；降级仅能看到迁移时刻的旧对话，新话仍留在 rooms 供升级后恢复。删除旧字段必须另行声明后续迁移版本。

热记录上限 2000，超过后每块最多 250 条归档，待答问题/未定卡片及其原话受保护。页大小上限 200；归档最多 512 块，满时拒绝继续写入并提示导出，绝不静默删除。单文件 64 MiB、单条文字 20000 字、附加 JSON 有字段/深度/数组/字符预算。页面一次最多保留 4000 条，超过给中文提示。损坏的主文件保留为 `.corrupt-*` 后从上一快照恢复；旧文件坏 JSON 保留原样备份并记录诊断。

**幕后保留原投影。** [backstage.js](../../../desktop/src/backstage.js) 汇总研究评审、论文席位和模块信件，记录属于各自业务账本，当前只读投影不迁移进房间；否则会复制整份评审结果。聊天室内仍按它已有的时间排序，完整事件迁移仅覆盖用户/总管/层对话、tickets/joint。

```sh
cd desktop
node --test test/room-log.test.js test/room-records.test.js test/project-coordinator.test.js test/phone.test.js
xvfb-run -a node test/room-log-e2e.js
xvfb-run -a node test/e2e.js
xvfb-run -a node test/floors-e2e.js
xvfb-run -a node test/floor-steps-e2e.js
node test/phone-e2e.js
```
