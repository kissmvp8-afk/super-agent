# 两份参考资料如何进入科研流程

本页接续 [自主科研查证](desktop-research-autonomy.md)，记录 PR #240 的进一步实现。参考资料是用户提供的《[跨学科科研方法论全景指南](https://share.gemini.google/Lk5c451vttth)》和《[跨领域新方向探索的情报图谱](https://share.gemini.google/K4HYTNLzBo01)》。采用方法，不导入其中未经核实的市场数字、2026 年统计、产品能力判断或来源排名。

用户少做的事：不用自己筛完论文再喂给 AI，不用在调研、实验和写作之间重述假设与限制，不用另做实验设计和失败记录表，不用天天重查同一批资料。AI 决定方法是否适用；程序负责记录真实来源、区分事前事后、执行既有权限与预算。

## 逐项对照

“已有”表示复用 main 中的能力，不算本次新建；“引导”表示 AI 得到了方法提示，不宣称程序已经证明该科学判断。

| 资料中的方法 | 实际落实 | 入口与验收 |
| --- | --- | --- |
| 第一份：Heilmeier 问题框架，问题、现状、突破点、价值、风险、资源、里程碑 | 新增调研 `field.method.brief`，AI 从已知背景整理。字段按需选，不要求用户答八道题。进入研究提示和论文过程记录。 | `research-method.survey/surveyText`；`research-guidance.test.js` 的真实 `fieldFirst` → 研究上下文测试 |
| 两份：按学科和问题选来源，原始材料、反例、当地语言与历史经典并用 | PR 前半段已改为 AI 选择现有索引、平台、年份、查询与引文追踪。补查新缺口后重新独立点评，不凭固定关键词覆盖判断。 | `research-guidance`、`floor-actions.fieldReview`；`research-guidance.test.js` |
| 第二份：领先信号与可靠结论分开，不能把搜索摘要当原文 | 已有来源分级、平台与撤稿字段继续用；AI 联网摘要只作线索，读到原文才成为证据。没有给全部信源新建专用连接器。 | `survey-sources.readFoundSources`、`ai-web-search.toPaper`；原文读取与失败页回归 |
| 第一份 §5.1：三遍阅读、5C、关键论文虚拟重构 | 新增初筛记录，AI 选精读、重构、暂缓或略过。5C 按可见信息选填；只有选中的关键论文做第三遍，基于实际读到的有限原文，明确“尚未实际复现”。 | `research-reading`、`field-papers.studyInPasses`；`research-method.test.js` 实际读取、未读材料与重构测试 |
| 第二份：横向核对、支持/反驳/仅提及、同源转载不算多份证明 | 新增主张—来源工作图，记录关系、范围、逐字摘录和规范来源标识；程序核对摘录确实在已读材料，撤稿不能作为正向依据。关系判断仍交给独立点评，不能靠登记一条边自证。 | `research-method.survey`、原 `critiquePrompt`；伪造摘录、撤稿、空重复来源测试 |
| 第一份 §4.2：竞争解释、可证伪预测、小判别实验 | 新增假设列表、推翻条件和可选对照。沿用 `research-protocol.registerHypothesis` 编号；不规定必须几个假设。没有现成文献时可经原有递单与会审提出探索实验。 | `research-method.hypotheses`、`research-evidence.decisions`；假设编号、缺材料转实验回归 |
| 第一份：探索与验证分开，防止事后编假设 | 新增可选 `study.mode`，在 `_begin` 中保存这一轮设计、时间、协议指纹和门槛快照。后续新方案未声明设计，不自动继承旧的“验证”标签。旧轮次也不补造预注册。 | `research-method.freeze`；修改路线图、重启、第二轮不继承标签测试 |
| 第一份：事前分析、样本划分、排除、停止、基线 | `study` 支持这些说明，由负责人选择适用项并随路线图或下一轮选项交回。既有协议和用户批准仍管执行；本地留档不等同于向期刊或注册平台提交预注册。 | `Research.normalizeRoadmap/parseConclusion/_begin`；设计保存测试 |
| 第一份：随机种子、对照、消融、不确定性、与基线比较 | **已有** `research-protocol` 的多种子、方差、区间、基线比较、消融规划和实验清单，继续复用。方法提示鼓励按问题采用，未新设“所有课题必须凑三次”等门槛。 | 原 `research.test.js`、`scientific-engine.test.js`、`paper-proof.test.js` |
| 第一份：主动排查数据泄漏 | 新增可选评估清单 `splits`，按脚本报告的样本/受试者/组标识核对训练、验证、测试交集。只保留计数和指纹；缺清单不报安全，清单无重复也不等于证明不存在其他泄漏。分析和复核同时收到核对结果。 | `machine.readMetrics` → `Research._run/_ai`；交集、重复、空测试集、标识不持久化测试 |
| 两份：保留异常、反例、失败和偏离，不只选最好结果 | 新增结论 `outcomes/deviations/surprises`。结果解释只能引用开跑前已登记的假设和本轮真实指标；由另一家 AI 审。导出带所有轮次，执行错误与科学结论分开。 | `Research._analyze/_ai`、`research-method.ledger`；不存在指标、技术失败保留、独立复核上下文测试 |
| 第一份 §5.2：主张—理由—证据—推理依据—限定，核心贡献、图表驱动与 CCC | 新增每章 `argument`，引用既有 S/F 编号，随起草保存、交给复核、导出 `argument-map.md`。核心贡献与 CCC 属于写作引导；是否言过其实仍由原有最终正文证据检查判断。 | `paper-work.advance`、`research-method.argument`；真实起草→复核→导出、改章清除旧图、伪造摘录仍拦截 |
| 第一份 §5.3：逐条回应审稿意见 | **已有** `paper-work.planRebuttal/updateRebuttalItem/rebuttalLetter`，继续保留。尚未把外部投稿网站、自动投递、编辑沟通变为自动化工作流，不宣称本次完成自动投稿。 | 原 `submission-paper.test.js` 及论文恢复回归 |
| 第二份：地平线扫描与弱信号登记，明确归属人、复审时间、下一步行动 | 新增 `floor.horizon`，每天跟进负责人已选公开查询/页面。有变化才请负责人判断 watch/test/adopt/defer；相关变化用现有文献递单查证，单号留在信号中；不自动改目标或启动实验。没有活跃研究/写作、项目归档、离线时不查。 | `research-horizon`、`floor-actions.maintain`；不变零 AI、一次投递、重启恢复、停止、预算错误、后台任务不阻塞停机测试 |
| 第一份：FAIR、复现与 AI 使用记录 | 新增过程包 `research-process.json`（Markdown 输出为 `.md`），含事前设计、门槛、协议指纹、代码提交、实际报告的种子、尝试、模型、结果和偏离。随既有论文工程同步至私人 Obsidian，遵循匿名与标记边界。缺记录保留缺失。 | `paper.evidence/filesFor`、`research-method.ledger`、`obsidian.writeExperiment`；过程导出、匿名、手写区域不变测试 |
| 第一份：定理证明、盲分析、湿实验、特定因果识别、伦理审批；两份：线下访谈、闭门会议、职业成长建议 | 相关方法只作为负责人可选择的指导。软件没有取得实验室设备、伦理审批或闭门资料权限，也没有通用证明器/因果识别适配器；本 PR 不宣称这些已经自动完成。 | 留作真实领域任务验证与适配，不拿通用单测代替科研验收 |

## 数据沿哪条路走

```text
领域查证：检索计划 → 第一遍取舍 → 按需精读/重构 → 方向判断与独立点评
  documents/<request>.json：field.inquiry、field.reading、field.method
                         ↓ 项目上下文 / 调研交接包 method
实验：roadmap.study / option.study → round.method（开跑前）
    → 真实 metrics 与 splits 核对 → conclusion.outcomes/deviations/surprises → 独立复核
                         ↓ paper.evidence.methods/researchNotes
写作：每章 argument + 正文 S/F → 独立复核 + 原有正文证据检查 → 论文与过程包

持续跟进：floors.json 中 floor.horizon → 内容变化 → 负责人判断 → 原有 literature 递单
                                             ↓
                         当前项目上下文 / Obsidian 资料室「新资料跟进」
```

没有新增第四套账本、IPC、权限开关、AI 岗位或用户确认步骤。界面文件未改；阅读取舍与工作笔记在既有调研报告中查看，实验设计在既有实验日志中查看，信号汇总在资料室中查看。日志只存方法记录和有限摘录，不存完整提示词、账号凭证或原始数据清单。程序读取用户所选库和现有项目范围，管理标记以外的内容不改。

`horizon` 的 test/adopt 表示值得补查，不表示研究结论已证实或训练已批准。页面变化会带来一次 AI 相关性判断，可能增加按量成本；调用照常走 `ResearchOffices` 的派活、预算与取消。新资料跟进与机器维护独立调度，不能挡住租机停机。单个页面失败会留下明确记录，等下个周期再试；没有偷偷把失败当作“没有新资料”。

目前每个调研层跟进最近一次查证计划中的至多六条公开查询和六个已读页面；它不是全部文献或全部撤稿的监控服务。记录中的下一次检查时间指来源复查，不代表每条旧信号每天都重新调模型评审。负责人明确不再追踪问题时停止后续检查，已有信号记录保留。

## 模型调用变化与实际边界

- 一批候选论文新增一次初筛；AI 每选一篇做第三遍，新增一次思想重构。暂缓/略过的材料不调用精读，实际总调用增减取决于选择。不会要求所有论文三遍全读。
- 工作笔记、实验设计、结果解释和论证图随现有步骤返回，不各开一个模型回合。
- 新资料每天先查公开来源，内容未变时 **零 AI**；有变化才判断，之后可能通过既有递单继续读原文。不会绕过月度预算。
- 本地留档防止无意覆盖，**不是防篡改公证**。作者和复核者的科学判断仍可能错。流程测试不代表真实课题上的研究价值、检索召回率或论文正确率。
- 测试用合成论文、假模型、临时库和模拟指标；本轮没有真实模型调用、租机、投稿或私人资料上传。

## 回归入口

```sh
cd desktop
node --test test/research-method.test.js test/research-horizon.test.js test/research-guidance.test.js \
  test/research-literature.test.js test/research.test.js test/research-topic-paper.test.js \
  test/scientific-engine.test.js test/submission-paper.test.js test/paper-proof.test.js test/architecture.test.js

# 全部桌面单测；隔离开发环境的 Codex 配置与其他测试遗留临时数据
research_test_tmp=$(mktemp -d /tmp/sa-methods-tests.XXXXXX)
env -u CODEX_HOME TMPDIR="$research_test_tmp" node --test 'test/*.test.js'

# Linux 已有虚拟显示器时；否则使用 xvfb-run -a
PW_CHROMIUM=/usr/bin/chromium DISPLAY=:0 node test/e2e.js
PW_CHROMIUM=/usr/bin/chromium DISPLAY=:0 node test/floors-e2e.js
PW_CHROMIUM=/usr/bin/chromium DISPLAY=:0 node test/github-e2e.js
PW_CHROMIUM=/usr/bin/chromium DISPLAY=:0 node test/phone-e2e.js
```

合并前仍需审阅；本地通过不等于 GitHub CI 或 macOS/Windows 安装包已通过。
