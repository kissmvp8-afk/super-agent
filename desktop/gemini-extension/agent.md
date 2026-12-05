# Gemini 会员调研扩展

| 要维护的功能 | 入口 |
| --- | --- |
| 用户连接日常使用的浏览器 | [popup.js](popup.js) 处理配对码和连接状态。[manifest.json](manifest.json) 声明浏览器权限。安装步骤见[调研层说明](../../docs/desktop-floors-research.md)。 |
| 领题、提交、重启续接、交回结果 | [background.js](background.js) 的 `drive` 只处理分配给当前任务的标签页。发送前先取得电脑端的 `prepared` 回执。恢复时按原会话和课题核对进度。 |
| Gemini 改了按钮、研究计划或报告界面 | [content.js](content.js) 识别可见控件、核对已选择的工具、读取已结束的报告与引用。登录、验证、会员限额由页面处理。 |
| 配对失效、任务重领、过期报告 | [gemini-member-bridge.js](../src/gemini-member-bridge.js) 管理本机连接和派发回执。[gemini-member-surveys.js](../src/gemini-member-surveys.js) 核对项目、需求和本次任务，再交给实际拥有需求的调研层。 |
| 报告回来了，调研层没继续 | [documents.js](../src/documents.js) 的 `researchFirst` 和 `acceptMemberReport` 负责暂停和继续。`fieldFirst` 再核查论文与证据。设置入口在 [floor-actions.js](../src/floor-actions.js) 的 `papers:settings`。 |

从仓库根目录运行 `node desktop/test/gemini-extension-e2e.js`。测试在临时浏览器配置里加载扩展，使用本地 Gemini 页面样本。若测试机限制加载扩展，可用 `GEMINI_EXTENSION_DOM_TEST=1` 运行相同的网页与本机连接，浏览器消息传输由替身提供。桌面交接流程由 [deep-research-e2e.js](../test/deep-research-e2e.js) 覆盖。检查提交前断线、回执丢失、同题重跑和已换项目的迟到回执时，运行 [连接测试](../test/gemini-member-bridge.test.js) 与[调研续接测试](../test/gemini-member-surveys.test.js)。
