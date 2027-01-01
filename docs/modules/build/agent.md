# 开发层：从一条需求到交付

[返回代码地图](../../../README.md#代码地图)

开发层（`build`）接收已成型的需求。Electron 负责运行 AI、管理工作副本和展示结果，Python 账本决定下一步能做什么。研究实验有自己的[研究层引擎](../research/agent.md)。

## 按用户动作定位

| 用户在做什么 | 从哪读，改哪里 |
| --- | --- |
| 开发插件能用哪些工具，调用为何被拦（F2） | [LeadTools.forStep](../../../desktop/src/lead-tools.js) 按步骤选工具并检查 8 KiB 预算。[tool-pipeline.js](../../../desktop/src/core/tool-pipeline.js) 的 `ToolRegistry` 管目录和别名，`ToolAdapter.invoke / dispatchCli` 共用 `createPipeline` 的校验、配额、项目范围、资料包裹与脱敏审计。见[管道测试](../../../desktop/test/tool-pipeline.test.js)和[桥接测试](../../../desktop/test/server-bridge.test.js)。 |
| 接入外部 MCP 工具（F7 / 线 B） | [McpConfig](../../../desktop/src/core/mcp-config.js) 管全局清单、项目勾选和工具范围。[ExternalMcpHub](../../../desktop/src/core/mcp-hub.js) 按项目懒启动 [McpClient](../../../desktop/src/core/mcp-client.js) 的 stdio / Streamable HTTP 连接。[registerExternalTools](../../../desktop/src/core/mcp-bridge.js) 给单项目 F2 目录注册 `ext.<server>.<tool>`，写操作须显式确认。[McpRuntime](../../../desktop/src/core/mcp-runtime.js) 负责主进程配置与连接。见[本地协议与护栏测试](../../../desktop/test/mcp-hub.test.js)和[端到端测试](../../../desktop/test/mcp-runtime.test.js)。 |
| 历史决定分叉、选择性合回（3A） | [Worlds.capture / fork / merge](../../../desktop/src/parallel-worlds.js) 为每个项目保留独立的决定版本，分支通过 [Workspace.forkFrom / takeFrom](../../../desktop/src/workspace.js) 从空目录取回指定版本。合回时 `selectFrom` 把选中文件投影到历史基线，与当前项目三方比较。冲突时整次不写入。通过重新验收后只用 `propose / apply` 的固定版本写回，按分支、版本与有序路径读取 0B 备份清单去重。见 [分叉回归](../../../desktop/test/parallel-worlds.test.js)。 |
| 其他模块哪些接口可用，重开时旧版本会不会残留 | [WorkLedger._contracts / _contracts_section / live / prompt_for](../../../super_agent/local_work.py) 只把已完成且有合并版本的接口放入共享记录。[Workspace.placeBoard](../../../desktop/src/workspace.js) 单独替换 `accepted.md`，进度仍在 `board.md`。见[账本测试](../../../tests/test_local_work.py)和[工作副本测试](../../../desktop/test/work.test.js)。 |
| 一批开发任务为何选择同一服务 | [Worker.perform](../../../desktop/src/worker.js) 在准备工作副本时保留已分配的模型，结束后释放。查[主进程的派单](../../../desktop/src/main.js)和[执行通道](../../model-channels.md)。 |
| 设了蜂群但模块仍在排队 | [Worker.nextStep](../../../desktop/src/worker.js) 读[主进程](../../../desktop/src/main.js) 的 `runSwarmFor`，新模块受[额度与预算](../../../desktop/src/swarm-router.js)及项目槽位限制。见[派单测试](../../../desktop/test/swarm-router.test.js)。 |
| 「提交需求」「直接改个小地方」 | [主进程](../../../desktop/src/main.js) 搜 `requests:submit` → `submitRequest`、`laneFor`。后者决定能否走快车道。[本地收件箱](../../../super_agent/local_channel.py) 的 `LocalChannel.submit` 登记需求。参考图的校验、暂存与放进工作副本在 [attachments.js](../../../desktop/src/attachments.js)。 |
| 「出大纲」「改一下」「拆得再细些」 | 主进程搜 `runOutline`、`refineArea`、`outline:fast`。[local_planner.py](../../../super_agent/local_planner.py) 的 `draft_prompt`、`revise_prompt`、`parse_outline` 处理模型输入和输出。[planning-review.js](../../../desktop/src/planning-review.js) 的 `convene` 组织会审。[outline_plans.py](../../../super_agent/outline_plans.py) 的 `validate` 检查模块、依赖及接口，`OutlineLedger.approve` 把批准绑定到具体版本和指纹。 |
| 「开工」「并行做」「卡住了，继续」 | 主进程搜 `outline:approve`、`work:start`、`work:state`。[Worker.begin / recover / nextStep](../../../desktop/src/worker.js) 准备工作副本并请求下一步。[WorkLedger.next / finish](../../../super_agent/local_work.py) 判断前置依赖、授权和模块状态，按步骤号收回执。`Worker.perform` 执行账本指定的岗位。 |
| 「这个模块做完了吗」「为什么被退回」 | [workspace.js](../../../desktop/src/workspace.js) 的 `lane` 给每个模块独立目录，`snapshot` 给检查者固定版本，`integrate` 合入主工作副本。[preflight.run](../../../desktop/src/preflight.js) 收集本地检查证据。[local_work.py](../../../super_agent/local_work.py) 搜 `parse_review`、`_send_back`、`decide_many` 分辨机审退回和人工验收。以前在专业模式里确认过的大纲，硬约束与报告仍按原样核对，分别在 [professional.py](../../../super_agent/professional.py) 和 [professional-report.js](../../../desktop/src/professional-report.js)。 |
| 「验收时怎么找反例」（1C） | 写完后 [Worker.perform](../../../desktop/src/worker.js) 仍走原来的 `preflight`；[counterexample.hunt](../../../desktop/src/counterexample.js) 把工作副本拷到干净隔离目录（跳过 `.git`、`node_modules`、虚拟环境和大体积权重），只通过注入的 `playTrials` 回放，不 `require` 项目里的 `page.js`。探针只加在保存类按钮或试玩声明的必填字段上，计算页和可选字段不据此判失败。失败则缩成最短步骤；连着三次都失败才进回归库，偶发失败不进。支付、发信在 `runTrials` 里模拟拦截。设置里关掉「验收时自动找反例」后，0C 独立盲审仍照常。误报在验收折点「撤销误报」。测试 `desktop/test/counterexample.test.js`。 |
| 「检查员能看见编写者的说法吗」 | [WorkLedger.next](../../../super_agent/local_work.py) 按本轮实际写入记录派单。`review_prompt`、`check_prompt` 和 `final_prompt` 只保留需求、验收要求与可核对的证据。编写者的说明、弱项、协作消息和自行修改的接口约定留在写作侧。窗体使用的交付记录仍保留作者说明。 |
| 「小改动也需要两家吗」 | [Worker.perform](../../../desktop/src/worker.js) 用 [Workspace.reviewDiff](../../../desktop/src/workspace.js) 计算从交付基线到送审提交的完整变更，把真实 Diff 交给固定副本上的检查员。[classifyReview](../../../desktop/src/risk-classifier.js) 仅在修改一个已有普通文件、增删共计至多 40 行、无外部不可逆动作且该提交的 [preflight.run](../../../desktop/src/preflight.js) 和项目测试都通过时允许免异构。测试未跑、二进制、改名、敏感路径及关联 GitHub 的交付都按强制异构处理。额度例外见[派活](../dispatch/agent.md)。 |
| 「合起来能用吗」「还有哪里弱」（2026-12-22） | 成品检查：全部模块并入后，`WorkLedger._final_step` 发出 `final`（两个以上模块，或标了 `ui` 的需求；最多 `MAX_FINALS` 轮；交付后的一句话修改不做），[Worker.lookAtWhole](../../../desktop/src/worker.js) 在一次性副本里跑整套自动检查，再请没参与的 AI 挑毛病，结果经 `work.final` 退回对应模块（`polish`，不再重复问用户）。没有不参与的，就找只检查过的，再不行用可用的任意一个，都新开对话。检查失败不拦交付。薄弱处 `state.weak`（最多三条）由写代码的 AI 汇报、成品检查合并，页面 `weakBlock`、总管汇报和 PR 正文都显示。 |
| 「大纲漏了一块，怎么还要我说」（自己补漏掉的模块，2026-12-22） | 写代码、检查、第一轮成品检查的 AI 在汇报里写 `new_modules`，账本 `_propose` 记进 `work_proposals`，`work.next` 发出 `extend`。主进程 `missingModule` 决定：是另一件事 → 「范围外」卡片；[outline-gaps.js](../../../desktop/src/outline-gaps.js) 的 `costly` 说明显多花（自己补的合计超过原计划一半，且超过两个常规模块；或要用原计划没有的按量付费 AI）或 AI 标了 `changes_goal` → 问用户，别的模块照常做；其余用 `assign` 挑推荐模型直接加，在项目对话里说一声。`WorkLedger.extend` 把模块接进开工的那份大纲，批准过的版本和指纹不变。交付后的一句话修改不加模块。测试 `tests/test_missing_modules.py`、`desktop/test/outline-gaps.test.js`。 |
| 「给另一个模块递句话」「这个按钮要改」 | 模块收件箱、接口约定与回复编号在 `WorkLedger.post_message`、`_deliver`；代码实际导出的接口由 [scanExports](../../../desktop/src/exports.js) 提取。点图反馈从主进程 `preview:feedback` 进入 `WorkLedger.point_revision`，交付后追加修改走 `work:tweak`。 |
| 「让我看一下」「给两个版本选」 | [preview-actions.js](../../../desktop/src/preview-actions.js) 注册 `preview:launch`、`preview:capture`、`arena:start`、`arena:adopt`。[preview.js](../../../desktop/src/preview.js) 保存截图并提供本地预览；[arena.js](../../../desktop/src/arena.js) 在隔离的候选工作副本跑两套方案。 |
| 「放进项目」「撤回」「打开成果」 | 主进程搜 `work:apply`、`work:rollback`。[Workspace.propose](../../../desktop/src/workspace.js) 固定基线与交付提交，[classifyDelivery](../../../desktop/src/risk-classifier.js) 只读这份差异。主进程 `applyWork` 用 [SingleFlight](../../../desktop/src/single-flight.js) 让同一需求共享一张 [确认卡](../../../desktop/src/chat-ask.js)。每次写回都要本人确认，15 分钟有效。`Workspace.apply` 一次性消费提案，核对版本、复核证据和原文件指纹，备份后只写固定提交。`Workspace.rollback` 读取备份清单恢复。[launch.js](../../../desktop/src/launch.js) 的 `detect`、`writeLauncher` 负责找到和生成启动入口。 |
| 「那条交付了，这条知道吗」「两条需求改到同一处」（总管主动对齐，2026-12-22） | [align.js](../../../desktop/src/align.js) 的 `Aligner.changed` 收下一处变化（交付、合并、退回、某层交了结论、`ProjectStore.onDecision` 的新决定），主进程搜 `alignOthers`、`alignFirst`、`watchPrs`。代码不经 AI：`Worker.takeProject` 记进工作副本的 `outside.json`，在做的下一步接上、停着的当场接上（`Workspace.takeIn` 三方合并，基准前移，所以交付只带自己的改动）；改到同一处走 `holdConflict` + 账本 `work.align`，退回那个模块合好两边。谁受影响由总管的轻量 AI 判断，经 `work.align` 的 notes 进收件箱，没有账本的层走 `floor-mail.tell`，没开工的存 `align-notes.json`。测试 `desktop/test/align.test.js` |
| 「接手已有仓库」「建 PR」「处理 PR 意见」 | [github-actions.js](../../../desktop/src/github-actions.js) 注册 `github:take`、`github:deliver`、`github:merge`。[github.js](../../../desktop/src/github.js) 的 `refresh` 根据远端基线与交付提交计算 [targetDigest](../../../desktop/src/target-digest.js)。`merge` 再次核对批准时的 PR 与摘要，并向 GitHub 提交获批的 `sha`。[PrFeedback.collect](../../../desktop/src/github-feedback.js) 读取评审意见。已有代码、分支、测试的盘点另走 [project-inventory.scan](../../../desktop/src/project-inventory.js) → [Takeover.preview / confirm / context](../../../desktop/src/takeover.js)。用户确认过的盘点才作为后续规划背景。 |
| “已有的测试能不能跑”“怎么没把权重复制进去” | [inventory-tests.js](../../../desktop/src/inventory-tests.js) 的 `inspect` 在接手时检查测试；[project-assets.js](../../../desktop/src/project-assets.js) 的 `assetPath / largeProjectFile` 同时供盘点和工作副本使用。 |

[PrFeedback.collect](../../../desktop/src/github-feedback.js) 在截断前检查评论、路径和 CI 注解。隔离项不能交回修改，确认交回时重新加载并通过 feedbackText 标记外部数据。见 [github-feedback.test.js](../../../desktop/test/github-feedback.test.js)。

## 状态归属与排查

页面点了「开工」却没有模块动起来时，可按这条链定位：

1. 在 [preload.js](../../../desktop/src/preload.js) 查页面发的 IPC，在主进程查同名 `handle`。Electron 桌面入口先取 `app.requestSingleInstanceLock()`，取得锁的实例才会初始化工作进程。
2. [Backend.request](../../../desktop/src/backend.js) 通过标准输入输出把请求交给 [local_backend.handle](../../../super_agent/local_backend.py)。这里 `request.*`、`outline.*`、`work.*` 分别落到私有数据目录 `<userData>/data/` 下的 `command-inbox.sqlite`、`outlines.sqlite` 和 `work.sqlite`。
3. 查 `work.next` 返回的是正在运行、等人工、授权到期，还是有可执行步骤。工作文件在 `<userData>/work/`。恢复先清理对应工作副本，再对账本中原步骤号执行 `work.abandon`。改恢复逻辑时同时检查打开详情和开工两个入口。

## 定向验证

在仓库根目录用 Python 3.10+、Node 24+ 和 Git 执行：

```sh
python3 -m unittest tests.test_local_backend tests.test_outline_plans tests.test_local_work tests.test_outline_roles
node --test desktop/test/blind-review.test.js desktop/test/workbench-learnings.test.js desktop/test/lead-tools.test.js desktop/test/lead-pilot.test.js desktop/test/counterexample.test.js
node --test desktop/test/work.test.js desktop/test/takeover.test.js desktop/test/github.test.js
node --test desktop/test/delivery-proposal.test.js desktop/test/chat-ask.test.js desktop/test/phone.test.js
```

上述测试覆盖真实 Python 账本、临时 Git 工作副本、模拟仓库接手和 PR，以及版本变更、双端确认与重放。改窗口入口时再跑 [开发流程 E2E](../../../desktop/test/e2e.js) 和 [GitHub E2E](../../../desktop/test/github-e2e.js)。模型选错或超支停住，转到[派活与费用](../dispatch/agent.md)。

正在规划、细化模块或征求点评时，`runOutline` 和 `refineArea` 在实际准备、模型调用、会审与入库边界更新 `PlanningProgress`。`outline:state` 读取本项目与需求的快照，切页后沿用原起始时间。[规划进度](../../../desktop/src/planning-progress.js) · [断网回归](../../../desktop/test/planning-progress.test.js)

**能收就收**（2026-12-23，用户选定）　[outline_plans.py](../../../super_agent/outline_plans.py) 的 `tidy`、`clip` 和 [local_work.py](../../../super_agent/local_work.py) 的 `parse_*`：AI 交回的内容过长按句截短，多余栏目忽略，坏的一条单独去掉。验收结论缺判断或证据、派活人选不认识、模块成圈仍会拒绝。用户自己的编辑不走 `tidy`。

**检查按难度**　`main.js` 的 `simpleOutline`：大纲只有一两个简单模块、用户没有指定点评的 AI 时不开会审，写完由上述盲审规则决定检查人。[planning-review.js](../../../desktop/src/planning-review.js) 的 `convene`：点评全部同意就不再请规划 AI 回复。

**开发插件 / 1A 主会话试点**（2026-12-28 起，设置 → 其他 → 开发插件，默认关）　[lead-tools.js](../../../desktop/src/lead-tools.js) 的 `LeadTools.forStep`：写模块的 AI 多几样可用可不用的工具。`check_run`（`verify.preflight`）用交接时的体检先自测（`Workspace.laneTouched` 看还没交的改动，不记版本、不拍截图、不算一轮）；`ask_user`（`human.ask`）带选项问用户，每步最多 2 次，托管时不问、按推荐做并记 `source: 'autopilot'`，不能放行红线（写 `look` 的只记成偏好和截图）；`ask_example` 在一句规则有几种理解时拿例子问，和 `ask_user` 合计每步 2 次；`library_search`（`project.read_context`）在 [library-shelf.js](../../../desktop/src/library-shelf.js) 的精简目录上做本地混合检索，单次摘要 ≤8 KB；`library_read` 读模块/经验全文（`library-texts.js`），公共角色走 `library.js` `getRole` 预览，用户点「采用」才入队；`delivery.propose` 在模块做完后固定 `proposalId + targetDigest`，写回仍须真人确认；`guide_read` 读 [lead-guide](../../../desktop/src/lead-guide/) 里的一章。开关关上、或需求提交时开关是关的（`project-store.js` `leadPilot`），一律走旧账本。打开后中等需求也可走快车道（`coordinator.mediumChange`）。分档见 [difficulty.js](../../../desktop/src/difficulty.js) `leadBand`，对照报告带 `leadBand`。经 [server-tools.js](../../../desktop/src/server-tools.js) 的 `run` 交给 Claude、ChatGPT、DeepSeek、智谱。见 [lead-tools.test.js](../../../desktop/test/lead-tools.test.js)、[lead-pilot.test.js](../../../desktop/test/lead-pilot.test.js)。

**界面做完自己看截图**　[worker.js](../../../desktop/src/worker.js) 的 `lookAtOwn`：第一轮写完有网页界面、体检通过，而且写的是能看图的 AI，就把软件拍的电脑和手机截图给它看，改一次再送检。没改、出错或改坏了都用第一版。测试 [loosen-ai.test.js](../../../desktop/test/loosen-ai.test.js)。

## 外部 MCP（F7 / 线 B）

* [主进程](../../../desktop/src/main.js) 的 `external-mcp` 由 [McpRuntime.handle](../../../desktop/src/core/mcp-runtime.js) 处理。首次没有 `<userData>/external-mcp.json` 时从空清单开始，文件损坏时保留并提示。导入先用 [McpConfig](../../../desktop/src/core/mcp-config.js) 校验整份 `mcpServers`，原子写入（0600）成功后再换运行中的配置。新服务及同名替换均撤销所有项目授权，其他服务保持原状。服务名限 1–32 位小写英文字母、数字、下划线、短横线。`allowTools` 省略表示不限，空数组全禁，`denyTools` 优先。
* 例子：`{"mcpServers":{"papers":{"url":"https://example.org/mcp","headers":{"Authorization":"secret:papers"}}}}`。在「设置 → 外部 MCP」保存名为 `papers` 的完整请求头值（可含 Bearer 前缀）。`env` 和 `headers` 的字面值以明文保存，凭据请用完整的 `secret:<key>` 引用。建连时才从 [Secrets](../../../desktop/src/secrets.js) 读取 `mcp:<key>`，轮换或删除密钥会断开引用它的连接。测试使用临时授权，握手取完目录就关闭。stdio 会以本机权限执行命令，只测试、启用可信服务。
* [ServerTools.run](../../../desktop/src/server-tools.js) 按运行所在项目挂接 Claude、Codex、DeepSeek、智谱，不依赖 SSH 或开发插件。首轮只追加 `ext_mcp_search` 和 `ext_mcp_call`，与其他工具合计按 UTF-8 检查 8 KiB 预算。组合超限时只精简已有工具说明，保留参数约束与注解。浏览器、盲审、独立搜索、无工具的纯文本和 SSH 操作员不接入。
* `McpRuntime.forRun` 首次使用时才通过 [registerExternalTools](../../../desktop/src/core/mcp-bridge.js) 建立本次 F2 延迟目录。`ext_mcp_search({query})` 找摘要，传 `{name}` 查完整定义。`ext_mcp_call({name, args})` 走 `invoke` 校验参数和项目范围，扫描全部结果后包裹为不可信资料，最多 16 KiB。仅显式只读、无破坏性声明的工具免确认。其余每次都要真人点允许，托管不豁免，复核运行禁止写。超时、取消、拒绝、撤权都不能放行。F2 审计由 [AI runner](../../../desktop/src/core/ai-runner.js) 绑定到该次派发的 `History.mcp`。
* 每个项目有自己的 [ExternalMcpHub](../../../desktop/src/core/mcp-hub.js)。关闭开关只停该项目对应连接，删除服务会停全部项目的对应连接。移除项目等待 `stopProject`，应用退出由 [quit-work](../../../desktop/src/quit-work.js) 等待 `stopAll`。工具接线回归运行 `node --test desktop/test/mcp-runtime.test.js desktop/test/mcp-hub.test.js desktop/test/tool-pipeline.test.js`，界面验证见[桌面地图](../desktop-ui/agent.md)。
