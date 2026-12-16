# 设计稿存档与版本墙

[返回代码地图](../../../README.md#代码地图)

设计稿是一份私有副本，不写入用户项目目录，不受聊天附件 14 天清理影响。

| 用户动作 | 入口与状态 |
| --- | --- |
| 聊天图片「存为设计稿」、原生对话框「加一版」 | [design-actions.js](../../../desktop/src/design-actions.js) 的 `register` 注册 `design:list/image/attachments/add/pin/choose`。每次请求带项目文件夹，必须是已知项目；按消息归属读取附件，拒绝跨项目、路径伪造、链接和超量输入。 |
| 版本、并列方案、图钉和选择 | [design-archive.js](../../../desktop/src/design-archive.js) 的 `DesignArchive` 存在 `designs/<工作区哈希>/index.json`。`version` 随主进程串行写入增长；所有操作按条目追加，选择不能覆盖另一窗口已经定下的方案。操作编号留最近 300 条回执。 |
| 聊天与墙共用选择、互跳、比较 | [design-wall.js](../../../desktop/src/renderer/design-wall.js) 的 `choose/card/chat/draw`；[stage.js](../../../desktop/src/renderer/stage.js) 的 `available/designFirst` 选择主区。[app.js](../../../desktop/src/renderer/app.js) 的 `designContext/openDesign` 接线。图钉带消息编号，聊天读实时设计状态。 |
| 开发层交付图片或页面 | [main.js](../../../desktop/src/main.js) 的 `onModuleVerified` 调 `captureModule`，只读本模块已提交的改动。图片按魔数收录；静态页面复用 [preview.js](../../../desktop/src/preview.js) 的隔离离屏截图。 |

图片先检查魔数、头部尺寸及 1600 万像素上限，再用 Electron `nativeImage` 解码和生成最长边 480 像素的缩略图。每张最多 5 MB，每项目 256 MB；原图与缩略图都以原图的 sha256 命名保存。页面只按当前项目的已引用哈希取 data URL；不可传磁盘路径。缩略图进入视窗才读，原图仅在对比或放大细节时读。

索引用 `writeStateJson` 原子发布，上一份完整索引保存在 `index.json.bak`。损坏原件重命名保留，从备份及可验证的原图恢复；未知版本关系不会凭空恢复。版本与图钉的聊天消息用持久化待发记录；[design-chat.js](../../../desktop/src/design-chat.js) 将操作编号与原消息编号的待确认回执和消息一同写入原聊天文件，不随最近 60 条滚动删除，不复制聊天内容。写进聊天并关联存档后才清理回执，打开项目即恢复未完成关联。图钉意见交给现有总管 / @层的处理函数，可信图钉意见交给 AI 理解，不经无 AI 直建需求捷径；普通聊天与原生开工确认保持原样；同一异步处理链复用已经落盘的用户消息。意见发给 AI 之前先持久标记处理中；崩溃后不自动重放可能已执行的动作，墙上提示回到对话确认。AI 失败只在版本墙提示。命令 03 合并前使用现有 `ProjectStore.appendMessage` / `FloorStore.say`，并在同文件保存 `designReceipts`；03 rebase 时应将这个原子回执语义一同转入统一存储，合并后这两个入口继续由统一记录负责存储；保留 `design`、`attachmentKey`、`dedupeKey` 字段。

旧数据不迁移：已有附件需主动存为设计稿。主区的旧 `stage.<文件夹>` 偏好仍读取，新选择存入经枚举校验的 `stage.view.<文件夹>`。卸载新版再用旧版不会损坏原聊天，旧版不展示设计墙。

## 验证

在 `desktop` 中：

```sh
node --test test/design-archive.test.js test/design-actions.test.js test/design-chat.test.js test/design-wall.test.js test/stage.test.js
xvfb-run -a node test/design-wall-e2e.js
xvfb-run -a node test/e2e.js
xvfb-run -a node test/floors-e2e.js
```

`SUPER_AGENT_E2E_SHOTS` 保存浅深色截图；`SUPER_AGENT_E2E_VIDEO` 可指定 MP4 路径（需要系统 ffmpeg）；`SUPER_AGENT_E2E_KEEP=1` 保留虚构测试目录。所有测试不使用真实 AI 或网络。
