# 研究层 · 办公室、实验与训练机

[返回代码地图](../../../README.md#代码地图)

一间方向办公室对应一条研究需求。[Research.advance](../../../desktop/src/research.js) 驱动这一间房的实验，[ResearchOffices](../../../desktop/src/research-offices.js) 协调同层多间房。桌面研究页的 [renderer/research.js](../../../desktop/src/renderer/research.js) 读取 `research:view`；调试流程是否继续，要看主进程对 `nextAction` 的处理。

| 功能单元 | 从这里定位 |
| --- | --- |
| 结算冻结、获胜代码与全部运行耗时 | [Research._finish / reproSnapshot](../../../desktop/src/research.js) 在交付时原子写入研究目录的 `<request>.repro.json`。主状态的 `repro` 保存文件名、摘要和结算计数。每次实际开跑按尝试标识记账，固定协议的原始测量暂存于 `<request>.trials/`。[captureResearchRepro](../../../desktop/src/paper-repro.js) 冻结安全文本补丁、命令、种子、协议和环境，供[写作层](../writing/agent.md)导出。 |
| 固定训练量比较候选、初筛和独立种子复现 | [research-comparison.js](../../../desktop/src/research-comparison.js) 校验路线图，核对评估文件、训练量与种子，并从已确认的最好版本继续。短程初筛的测量只用于筛选。入口为 `Research.confirm / _change / _critique`。 |
| 事前假设、探索/验证、事后解释与异常记录 | [research-method.js](../../../desktop/src/research-method.js) 的 `study/hypotheses/freeze/outcomes/ledger` 共用方法记录。`Research._begin` 在开跑前留设计，`_analyze` 保存结果解释，`_ai` 让独立复核同时看到二者，`obsidian.writeExperiment` 同步。后续方案未声明设计不会自动继承旧“验证”标签。 |
| 核对训练、验证、测试清单是否重叠 | `machine.readMetrics` 调 `research-method.splitAudit`，评估文件可带 `splits:{unit,train,validation?,test}`。进入账本的是计数和指纹，不是原始标识；`_run` 保存、分析和复核读取。它只核对所报清单，不能保证没有泄漏；字段缺失不能补成已通过。测试 `research-method.test.js`。 |
| 一句话建三层、按方向分房、选择研究负责人 | [research-topic.js](../../../desktop/src/research-topic.js) 的 `topicPlan`、`topicManager` 建楼并依次派发。方向预览看 [ResearchOffices.preview](../../../desktop/src/research-offices.js)，研究、算法、执行的选人及替补看 [research-roles.js](../../../desktop/src/research-roles.js) 的 `selectJob`。 |
| 制定路线图、确认门槛、一轮实验怎么走 | [research.js](../../../desktop/src/research.js) 的 `_roadmap`、`confirm`、`nextAction`、`advance` 配合 [research.json](../../../desktop/src/templates/research.json)。桌面 `research:view` 调 `Research.view`；手机的 `research` 动作走 [main.js](../../../desktop/src/main.js) 的 `phoneActions.researchRoom`，读取同一房间的状态，再由 [experimentCard](../../../desktop/src/neighborhood.js) 和 `manager.roomState` 整理给手机。接手前的实验由 [floor-actions.js](../../../desktop/src/floor-actions.js) 的 `startFloor` 调 [takeover.js](../../../desktop/src/takeover.js) 的 `importResearch`。 |
| 缺文献暂停、收到回单后续跑 | [research.js](../../../desktop/src/research.js) 的 `recoverEvidence` 与 `_roadmap` 结合 [research-evidence.js](../../../desktop/src/research-evidence.js) 的 `ticketEvidence`、`decisions`，核对采用哪个来源、为什么改或保留路线。实际补查流程见 [调研层](../survey/agent.md)。 |
| 补查后发现新问题，或者公开资料确实没有 | `Research._ai` 将新问题追加到已有 `evidenceReview.questions`，经同一递单账本继续查。`research-evidence.decisions` 支持 `test`（理由、待验证假设、实验办法），在路线图标为待测并接受原有会审；不会因此确认路线图、修改协议或启动租机。共同的方法提示在 [research-guidance.js](../../../desktop/src/research-guidance.js)。 |
| 对照失活、技术重复、时间泄漏 | [research-preflight.js](../../../desktop/src/research-preflight.js) 拦截 `control-failed`。[research-protocol.js](../../../desktop/src/research-protocol.js) 的 `aggregateReplicates` 先合并同一训练种子下的技术重复，再给独立实体等权重。[research-method.js](../../../desktop/src/research-method.js) 的 `splitAudit` 支持 ISO 时间或数值区间，`methodology` 为桌面和配对手机提供质量摘要。 |
| 从获胜轮次重跑消融 | [research-ablation.js](../../../desktop/src/research-ablation.js) 的 `startPlan / recordResult / summaryTable` 记录 A0、各变体、实测种子与缺组。[research.js](../../../desktop/src/research.js) 的 `startAblation` 从 `research:ablation-start` 启动，各变体复用同一基线与评估文件指纹，统计给出 Welch 区间、Holm 和 BH 校正。 |
| 扩展领域协议 | [protocol-registry.js](../../../desktop/src/protocol-registry.js) 的 `register / get / matchGoal / list` 管理协议确认、测量、覆盖、论文事实和表单元数据。旧的 groups 与制动协议继续使用原有实测口径。 |
| 门槛、实验清单、误差、种子与对照 | [research-protocol.js](../../../desktop/src/research-protocol.js) 的 `confirm`、`measure`、`manifest` 绑定事前协议与每次尝试，`compareAgainstBaseline` 计算基线比较。[research.js](../../../desktop/src/research.js) 的 `judge` 对照门槛，`best` 与 `handoff` 选出可交接的轮次。 |
| 房间互相提醒、联合训练和全层综合 | [research-rooms.js](../../../desktop/src/research-rooms.js) 的 `record`、`context` 记配置变更与讨论；[research-offices.js](../../../desktop/src/research-offices.js) 的 `propose`、`decide`、`next`、`decided` 管联合方案，`synthesize` 汇总各方向。房间通信归该楼层的 `talk`，联合方案归 `joint`。 |
| 多轮没有进展，要不要回调研层 | [research-cycles.js](../../../desktop/src/research-cycles.js) 的 `signal`、`cycles` 判方向停滞、分大循环；[pivot-planning.js](../../../desktop/src/pivot-planning.js) 的 `judgePivot` 会审。[research.js](../../../desktop/src/research.js) 的 `decidePivot`、`resumePivot` 处理决定与交付后的续跑。机器离线或命令报错走技术故障恢复。 |
| 训练机连接、排队、租金和停机 | [machine.js](../../../desktop/src/machine.js) 的 `Machines.probe / claim / start / status / cancel` 与 [training-slots.js](../../../desktop/src/training-slots.js) 的 `SlotLedger`、`environment`、`shares` 管设备、占用和费用分摊；远端时限由 [training-lease.py](../../../desktop/src/training-lease.py) 执行。[research.js](../../../desktop/src/research.js) 的 `rentalQuote / approveRun` 处理授权，[machine-platform.js](../../../desktop/src/machine-platform.js) 管平台电源。 |
| 聊天室里研究层的汇报卡：每轮一句话加主指标小曲线 | 一轮定下来（`step: 'decided'`，`endedAt` 在 6 小时内）后，[floor-actions.js](../../../desktop/src/floor-actions.js) 的 `reportRound` 在每次 `research:changed` 时调 [research-report.js](../../../desktop/src/research-report.js) 的 `roundReport`，用 `floors.say` 在研究层的对话里记一条带 `report` 的消息（同一轮只记一次）。主指标取路线图第一条门槛，没有门槛时取 `optimization.key`；话里写明数值、比上一轮好或差、离目标多远。聊天室由 `app.js` 的 `roundReportCard` 和 `Room.spark` 画曲线、目标虚线、最好一轮的圈。测试 `research-report.test.js`、`room.test.js`。 |
| 论文里出现 default_min_seed_return 这类指标原名、只换种子的一轮被说成「更好」 | 评估脚本没写 `labels` 时，[machine.js](../../../desktop/src/machine.js) 的 `readMetrics` 用 [metric-names.js](../../../desktop/src/metric-names.js) 的 `readableName` 给能完全认出的键起中文名（认不全就保留原名）。路线图方案 `newSeed: true` 或改代码一步一个文件没改且方案只说换种子重跑时，[research.js](../../../desktop/src/research.js) 把这一轮标 `seedOnly`：不进 `best`、不和上一轮比优劣（research-cycles.js、research-report.js、renderer/stage.js 都按「换种子重跑」写）。方案要改东西却一个文件没改，直接退回改代码，不交给审改动。测试 `fifth-run-fixes.test.js`。 |
| 训练曲线、权重在哪、取回失败 | [live-metrics.js](../../../desktop/src/live-metrics.js) 解析运行日志，[tensorboard-reader.js](../../../desktop/src/tensorboard-reader.js) 读取事件；[model-files.js](../../../desktop/src/model-files.js) 的 `record / fetch / verify` 登记、取回并校验 checkpoint，[model-drive.js](../../../desktop/src/model-drive.js) 核对网盘文件，[drive-desktop.js](../../../desktop/src/drive-desktop.js) 处理仅在线状态。 |
| 问卷、湿实验、人工测量这类线下采集的数据 | 路线图 `collection: 'manual'`（AI 判断或用户在确认页勾选）时没有训练/评估命令和训练机。[research.js](../../../desktop/src/research.js) 的 `_begin` 让每轮停在 `collect`，`nextAction` 返回 `ask: 'collect'`；研究页的录入卡（[renderer/research.js](../../../desktop/src/renderer/research.js) `collectCard`）经 `research:record` 调 `Research.record`。[research-records.js](../../../desktop/src/research-records.js) 解析 CSV/TSV 或逐指标填写的数字，按「编号」列合并同一样本的重复测量、按「组别」列做两组 Welch 比较，生成实测记录编号 `M-xxxxxxxx`，原表存应用数据目录 `research/<需求 ID>.records/`。之后照常由软件判门槛、AI 写结论、另一家 AI 按独立样本统计复核；论文事实 `origin: 'manual'` 并在句中写明记录编号。不支持消融和固定训练量比较。测试 `research-records.test.js`。 |
| 开跑前静态预检与评估结果契约校验 | [research-preflight.js](../../../desktop/src/research-preflight.js) 的 `checkSnapshot` 在 `Research._review` 拦截语法错误和冲突标记；`validateMetricsContract` 在 `Research._run` 校验门槛键、协议 `trials`、固定预算 `budgetKey` 和 `SUPER_AGENT_SEED`，契约不符或读取失败自动回退 `_recoverToChange` 修复（租机仍须二次批准）。测试 `research-preflight.test.js`。 |

**立项前审查**　[research-compliance.js](../../../desktop/src/research-compliance.js) 的 `validateCompliance` 核对人体、动物、敏感个人数据和高风险算法四项声明。有风险时，`Research.confirm` 要求正式审批机构、批件号及方案版本，未完成的声明会保留以供补录。复用许可证提醒和功效估算存入研究状态。研究页可计算两组均值、两组比例、相关性的样本量与最小可检测效应；分配比按第二组除以第一组，脱落率按组上调人数。复杂设计需用专用统计软件复核。

**关卡自动把关**　不靠人记得去点。路线图 prompt 附 `ETHICS_PROMPT`，作者 AI 逐项判断四项伦理标记并写依据；`screenEthics` 再按课题原文里的受试者、问卷、小鼠、病历等词独立判断，两者任一为真就勾上（`Research._prefillGates`，依据存 `roadmap.ethicsScreen`）。涉及任一项时卡片写明理由，没有正式批件号不能开跑；人取消 AI 勾选的项须写理由（`ethicsOverride`，记在 `ethicsScreen.override`）。作者给出效应量时自动估样本量（`suggestedPower`，`source:'ai'`），明说不适用则记为跳过。路线图卡片发给人之前，驱动循环先请作者以外的 AI 按 `roadmap.venue`（默认第一套评分卡）自动预审一次（`_autoMockReview`，每个方案身份只跑一次；没有另一家 AI 或答复不合格记为 `unavailable`，不挡流程），风险标题写进卡片。首次确认路线图时、尚无结果前自动冻结预注册稿（`designAudit.preregistration.auto`）。

**预审与预注册**　[research-mock-review.js](../../../desktop/src/research-mock-review.js) 从[七套评分卡](../../../desktop/src/data/review-rubrics.json)生成预审要求并校验答复。`research:mock-review` 由路线图作者以外的 AI 执行，结果与方案身份保存在 `mockReviews`。`research:design-update` 可记录预审、功效或预注册的跳过理由；`research:power-calc` 保存参数与结果。`research:export-prereg` 基于 [research-method.freeze](../../../desktop/src/research-method.js) 生成 OSF / Registered Report Stage 1 的 JSON 和 Markdown，可导出匿名视图；落盘、文本清洗与勾选项配对在 [research-design-export.js](../../../desktop/src/research-design-export.js)。正式注册需向目标平台提交，本地导出保留冻结时间和当时是否已有结果。应用的调研与研究界面见 [research-design.js](../../../desktop/src/renderer/research-design.js)。

**换种子复现与结束这一层**　结论里的方案可带 `newSeed:true`（代码不动、只换随机种子）或 `stop:true`（到此为止）。`newSeed` 的一轮由 [research.js](../../../desktop/src/research.js) 的 `freshSeed` 取这一层没用过的种子，经 `SUPER_AGENT_SEED` 交给训练机，`validateMetricsContract` 核对脚本回报的 seed；指标和更早一轮逐位相同、种子也相同时记 `sameAs`，结论和复核提示会说明这是重跑。`stop` 方案自动模式不会开跑，研究页选它就调用 `research:end`；停着或卡住时只要有做完的一轮（`view().canEnd`），页面也给出「够了，这一层到这里为止」。结束时的脱敏门禁 [redaction.js](../../../desktop/src/redaction.js) 对能解析的 JSON 只检查解码后的字符串，避免把补丁里 Python 的文件读写换行误判成盘符路径。测试 `research-fresh-seeds.test.js`。

**导出组会简报**　研究页的按钮用 `floors:document` 的 `export-brief` 动作，将当前轮次、指标与调研进度交给 [progress-brief.js](../../../desktop/src/progress-brief.js) 的 `writeProgressBrief` 生成 HTML。

**排查「训练停下了」**　从 [floor-actions.js](../../../desktop/src/floor-actions.js) 的 `research:view` 看 `state.ask`、`pivot`、最近一轮和机器信息。方向判断查 `signal`，等待设备查 `SlotLedger.claim`，已开跑查 `Machines.status`；应用重启从 `Research.restore` 检查已有作业。每房轮次保存在应用数据目录的 `research/<需求 ID>.json`。修改轮次结构时一并检查 [写作的实测证据入口](../writing/agent.md)，让旧项目、失败尝试和接手前的记录都读得回来。

新入口的定向回归见 [research-design-gates.test.js](../../../desktop/test/research-design-gates.test.js) 与 [survey-providers.test.js](../../../desktop/test/survey-providers.test.js)。

从仓库根目录运行对应回归：

```sh
node --test desktop/test/research-ablation-stats.test.js desktop/test/research-protocol-e2e.test.js
node --test desktop/test/research.test.js desktop/test/research-cycles.test.js desktop/test/research-offices.test.js desktop/test/research-literature.test.js
node --test desktop/test/scientific-engine.test.js desktop/test/training-storage.test.js desktop/test/research-preflight.test.js
```

项目进度条读取实际运行的 Mock Review、待确认路线图的伦理声明、当前实验轮次与消融变体。需要个人批准花费或补齐正式伦理批件时，可从总管直接进入研究层。[楼层步骤](../../../desktop/src/floor-steps.js) · [项目进度](../../../desktop/src/project-live-progress.js)
