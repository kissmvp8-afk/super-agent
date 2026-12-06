# 对话框的文件和图片

用户可以将文件或照片拖入首页、项目、楼层的整个聊天区域（包括消息和空白处），不必对准底部输入框；也可以粘贴或点「＋」选择。悬停时提示「松开即可添加文件或图片」，离开或取消时撤下。放下后光标回到输入框，可以直接写说明。发送前显示文件名、图片缩略图和移除按钮；只附文件也能发送，默认按询问附件内容处理。读取中不能抢先发送，发送失败保留文字和附件；项目与楼层的附件草稿分别保存。草稿只留在当前窗口内，尚未发送的附件不会在重启后恢复。

每次最多 4 个、每个不超过 5 MiB（沿用参考图的上限）。支持 PNG/JPEG/WebP/GIF、PDF、DOCX/XLSX/PPTX，以及 `attachment-types.js` 中列出的 UTF-8 文本、表格和源码格式。不支持的格式和超限会直接说明原因，不会悄悄忽略。二进制文档是否能完整理解取决于所选 AI 的文件工具；软件不将读不了的文件假报为读完。

## 从哪里维护

| 单元 | 职责 |
| --- | --- |
| `desktop/src/attachment-types.js` | Node 与页面共用的格式、数量、大小限制；修改限制只改此处 |
| `desktop/src/renderer/chat-attachments.js` | `bind` 的 `dropZone` 覆盖整段对话；原生拖放保护模式下从 types/items 判断是否为文件，drop 当场捕获 File 对象；文件读取、高亮、预览与移除按对话键保存；对话外显示禁止落下，防止浏览器跳走 |
| `desktop/src/renderer/app.js` | 首页、项目和楼层输入框接线；失败重试、成功清空、对话切换和大纲附件展示 |
| `desktop/src/preload.js`、`main.js` | IPC `assistant:ask` 追加可选附件参数；`coordinator:send`、`requests:submit` 和 `attachments:*` 沿用原参数。主进程再次校验，不只信页面 |
| `desktop/src/attachments.js` | 整批校验后存入私有目录；返回不含路径的句柄；为 AI 的隔离目录准备 `.super-agent-refs` 副本 |
| `desktop/src/idea-inbox.js`、`idea-actions.js`、`research-topic.js` | 灵感卡续聊和建项目时交接附件；研究课题三层开工前先收到附件 |
| `desktop/src/floor-actions.js` | 调研/写作调用也读取需求附件；研究层与开发层沿用已有 staging |

## 需要守住的行为

- 原文件不改、不搬；保存的是应用私有副本。项目 Git 仓库不包含附件，手机接口不新增上传能力。
- 拖入文件夹、空的文件拖放或读取失败时明确说明；不读取拖来的文本路径，不自动下载网页图片。拖动文字不被附件处理器接管。
- 图片与 PDF/Office 检查文件头；文本检查 UTF-8、空字节及已知凭证。整批有一项不合法时，不部分写入。
- 消息历史和 localStorage 不放 base64；首页转交目的项目时使用私有附件句柄。
- 附件调用使用可读文件的隔离规划模式；普通无附件聊天继续走原来的轻量模式。预算和供应商选择沿用原逻辑。
- 需求接收和楼层自动开工前先保存附件，避免 AI 抢先开工却拿不到资料。
- 原有每条需求最多保留最近 4 份参考附件的行为不变；旧的纯图片记录仍然可读。用户继续讨论同一张灵感卡时，新附件加入该卡的参考资料。

## 自动清理

每次带附件发言都会在 `<userData>/attachments/` 留一份私有副本。主进程启动 5 分钟后、之后每 12 小时静默清理一次（`main.js` 的 `sweepAttachments` → `AttachmentStore.sweep`），不弹窗、不提示：

- 仍被引用的一律保留：所有项目的需求（`request.list all`）、项目总管对话里的消息、灵感卡、研究课题等保存状态里出现的 id/句柄。
- 没人引用、且 14 天没动过的副本删除；整个目录超过 1 GiB 时，从最旧的未引用副本开始删，直到降到上限以下。
- 1 小时内刚用过的副本（包括重发同一句柄）永远不删，避免删掉正在处理的发言。
- 某个项目的需求列表读不到时，只清理首页/对话临时副本（`owner.json` 标明 `chat-…`），不碰任何需求的附件。
- 被引用的目录里，索引没登记的残留文件（保存中途崩溃）超过 1 小时也会清掉。只处理本模块建的 24 位十六进制目录。

清理结果只写进诊断日志 `attachments_swept`。

## 验证

在 `desktop/` 运行：

```sh
node --test test/chat-attachments.test.js
xvfb-run -a node test/chat-attachments-e2e.js
npm test
xvfb-run -a node test/e2e.js
xvfb-run -a node test/floors-e2e.js
PW_CHROMIUM=/usr/bin/chromium xvfb-run -a node test/github-e2e.js
PW_CHROMIUM=/usr/bin/chromium node test/phone-e2e.js
```

专用 e2e 用真实 Electron、FileReader 和 IPC，经 Chromium `Input.dispatchDragEvent` 投递磁盘文件（中文/空格路径、图片与文本）。验证受保护的 hover 空 FileList、drop 的真实 File、输入框和消息区域命中、取消提示消失、文件夹拒绝、对话外不跳转、切楼层不串草稿；测试程序实际读取暂存文件的字节。另保留 DOM 夹具测 items-only 来源和文件读取期间切换对话。此测试登记到 Linux 和 macOS CI，不连接真实模型、不上传文件；Chromium 拖放协议测试不能代替 macOS Finder 的人工端到端验证。测试截图位置由脚本输出。
