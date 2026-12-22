# 写作层 · 文稿、论文证据与交付

[返回代码地图](../../../README.md#代码地图)

科研方法贯通见 [逐项落地表](../../desktop-research-methods.md)：`paper.evidence` 接收调研 `method` 与研究层全部轮次的过程记录。`paper-work.advance` 在既有起草/复核中处理每章 `argument`；校验、文本与过程整理由 [research-method.js](../../../desktop/src/research-method.js) 的 `argument/argumentText/ledger` 负责。`filesFor` 生成 `argument-map.md` 和 `research-process.json`（纯 Markdown 格式输出 `.md`），遵循原匿名设置和 Obsidian 标记同步。论证图不能替代最终正文 S/F 核对，改章时旧图失效。对应测试 `research-method.test.js` 和原论文证据/恢复测试。

写作入口是 [floor-actions.js](../../../desktop/src/floor-actions.js) 的 `floors:document → documentAction`。先看 [Documents.create / advance](../../../desktop/src/documents.js) 是否建立了 `s.paper`。普通文稿按 [writing.json](../../../desktop/src/templates/writing.json) 起草和复核；分章论文交给 [paper-work.js](../../../desktop/src/paper-work.js) 的 `advance`。

| 功能单元 | 从这里定位 |
| --- | --- |
| 论文数字与判定或实测记录不一致 | [research-report.js](../../../desktop/src/research-report.js) 的 `reportedMetrics` 为交接、账本、论文和离线验算提供判定口径。原始值保存在轮次里，归档中的 `seedRuns` 用于逐种子复算。手工采集按指标的 `independentN` 计算有效样本数。测试 `research.test.js`、`research-records.test.js`、`paper-repro.test.js`。 |
| 项目 AI 使用台账与声明 | [ai-disclosure.js](../../../desktop/src/ai-disclosure.js) 的 `collectLedger / routeDisclosure / renderStatement` 读取本写作层（含专家团 `mockReview`）及同项目下方调研、研究层（含 `mockReviews`、`claimChecks`、`pivot`）的实际调用记录（`actualProvider / actualModel`），按[封板规则](../../../desktop/src/data/ai-disclosure-policies.json)逐项汇总披露位置。论文页通过 `ai-disclosure-update` 登记外部工具、目标刊会及逐项人工核验。未核验时显示中英草稿。双盲 ZIP 仅携带匿名声明。 |
| 润色论断、隐藏内容和原图 | [paper-integrity.js](../../../desktop/src/paper-integrity.js) 的 `detectStrengthDrift / scanPromptInjection / auditFigures` 分别对照章节前稿、扫描稿件与引文、核查自定义图。`STRENGTH_DRIFT` 要求复核，`PROMPT_INJECTION` 禁止放行。用 `figure-meta-update` 补登记图像类型及 AI 辅助情况。原始观测图的字节摘要随 `evidence-manifest.json` 交付。定向测试见 [ai-disclosure-integrity.test.js](../../../desktop/test/ai-disclosure-integrity.test.js)。 |
| 消融结果与领域事实 | [paper.js](../../../desktop/src/paper.js) 从复核过的同种子实测登记消融表的事实编号，标记缺组，并将带 `ablationId` 的轮次排除出主实验表（与 [paper-repro.js](../../../desktop/src/paper-repro.js) 离线验算口径一致）。领域事实与断言按 [protocol-registry.js](../../../desktop/src/protocol-registry.js) 的插件核对。端到端验收见 [research-protocol-e2e.test.js](../../../desktop/test/research-protocol-e2e.test.js)。 |
| 导出可复现归档、匿名代码与离线验算 | [floor-actions.js](../../../desktop/src/floor-actions.js) 的 `export-repro-zip` 读取下层每个研究房间的冻结快照。[paper-repro.js](../../../desktop/src/paper-repro.js) 的 `buildReproFiles / exportReproZip` 执行脱敏门禁，按房间打包代码和实测值。解压后运行 `node verify_repro.mjs --json` 可核对摘要、隐私、种子统计、协议覆盖和论文实测数字。回归见 [paper-repro.test.js](../../../desktop/test/paper-repro.test.js)。 |
| 设置章节、会议模板、接手已有草稿、只重写一章 | [documents.js](../../../desktop/src/documents.js) 的 `editPaper`、`attachDrafts` 处理入口；[paper-work.js](../../../desktop/src/paper-work.js) 的 `configure`、`reviseSection`、`reformat` 维护章序、反馈与重写进度。格式默认值归 [paper.options](../../../desktop/src/paper.js)。 |
| 文献和实验数据从哪里来 | [paper.js](../../../desktop/src/paper.js) 的 `evidence` 读取下层交付与研究轮次，并通过 `factKey / factMap` 保持跨轮次与补实验后的 `{{F编号}}` 稳定不漂移；[paper-sources.js](../../../desktop/src/paper-sources.js) 的 `resolveSources` 获取可核对的原文；[paper-work.js](../../../desktop/src/paper-work.js) 的 `evidenceFor` 持久化 `s.paper.factMap` 并汇成当轮证据。正文用 `[[S编号]]` 引来源，用 `{{F编号}}` 引实测。证据里带 `values`（每条事实的数值和单位）时，新写的章节标 `factStyle: 'value'`，正文里 `{{F}}` 只换成数值（`paper.js` 的 `factValue`），句子自己写明组别、轮次和指标；导出时 `factAppendix` 把这些章节引到的事实整句列进附录「正文实测数字出处」。没有这个标记的旧章节照旧展开成整句。线下采集（问卷、湿实验、人工测量）的轮次来自 [research-records.js](../../../desktop/src/research-records.js)，其事实 `origin` 为 `manual`、带 `record` 记录编号，句中写明「实测记录 M-…」，分组均值与组间比较也各成一条事实。核对上游时分别看 [调研](../survey/agent.md) 和 [研究](../research/agent.md)。 |
| 起草、独立审查、摘要或图注说过了头 | [paper-work.js](../../../desktop/src/paper-work.js) 的 `advance` 分章调度写与审、保留反馈。[paper.js](../../../desktop/src/paper.js) 的 `checkBody`、`checkReview` 校验正文与逐次引用；[paper-proof.js](../../../desktop/src/paper-proof.js) 的 `assess` 返回依据关系、原因及 `ALLOW / REVIEW / BLOCK`。生成文件时 `paper.filesFor` 会对当前证据再查一次。 |
| 参考文献、真实曲线、对比表 | [paper-bib.js](../../../desktop/src/paper-bib.js) 的 `resolveMetadata`、`auditNumericConsistency` 负责书目与数字复查；[paper-figures.js](../../../desktop/src/paper-figures.js) 的 `figures` 从实测轮次组图。[paper.js](../../../desktop/src/paper.js) 的 `filesFor` 组合章节、表和引用，`preflightManuscript` 查投稿格式。 |
| 导出 Markdown、LaTeX 工程、PDF 或 ZIP，重建、同步 Obsidian | [Documents.rebuildPaper](../../../desktop/src/documents.js) 调 [paper-work.buildBundle](../../../desktop/src/paper-work.js)；[paper.js](../../../desktop/src/paper.js) 的 `build` 生成分版本目录、尝试 XeLaTeX，`exportZip` 打包，`sync` 把制品写到所选笔记库。库外写入授权与自动交付时的离线降级（写 `syncWarning` 而不阻断交付）在 [floor-actions.js](../../../desktop/src/floor-actions.js) 的 `syncDocument / syncDelivery`。 |
| 回应审稿人、补实验或补引用 | [paper-work.js](../../../desktop/src/paper-work.js) 的 `planRebuttal`、`updateRebuttalItem`、`rebuttalLetter` 建立逐条回复。[floor-actions.js](../../../desktop/src/floor-actions.js) 的 `rebuttal-route` 动作把补实验、补文献请求交给 [FloorTickets.request](../../../desktop/src/floor-tickets.js)。 |
| 交付后结果自动回到论文 | [paper-followup.js](../../../desktop/src/paper-followup.js) 的 `follow` 在三处被调用：研究层交付（含结构化消融完成）、本论文递出的单子回单、论文自己重新交付后。消融有新实测变体时把「消融/结果/实验」章送回 `reviseSection` 重写，重建时 `paper.evidence` 带上消融表和效应量图；审稿意见的补实验/补文献单全部办结后，重写意见定位的章节（同一意见同时含实验和文献回单时并行合并 `supplementSources` 与双重要求，文献回单只把第二家核对过、无缺证据的开放原文加进 `supplementSources`），章节复核通过、论文重新交付后自动起草回复（立场、定位、最大修订区块）并重建回复信。回复不写数字，数字只在经独立复核的修订前后对照里，仍然只来自 `{{F编号}}`。`plan-rebuttal` 拆完即自动递单（`routeRebuttal`），超过 3 条上限时 `followPaper` 在前批回单后自动续派剩余条目，当场有数据的单子记为 `instantReturns`。回归见 [paper-followup.test.js](../../../desktop/test/paper-followup.test.js)。 |
| 专家团整篇审稿 | [paper-mock-review.js](../../../desktop/src/paper-mock-review.js)（提示词、按章均衡配额与解析）+ [paper-review-panel.js](../../../desktop/src/paper-review-panel.js)（席位与专家分配）：论文交付后（`documents.publish` 之后，`followPaper` 没有要重写的才轮到它）由 `floor-actions.js` 的 `reviewPaper` 请专家团审全文。五个席位：统计与方法学审稿人、领域审稿人、可复现性审稿人、伦理与合规审稿人、学术语言与写作审稿人；论文里有因果识别的词时加因果推断审稿人（挂接 4 份愚公因果推断模块）。每席只审自己的方向，轮流分给不是各章起草者的 AI（尽量不同家，同一家的席位依次跑），某席失败换一家再审一次；再由「责任编辑」合并去重、裁决分歧、按目标刊会评分卡（`data/review-rubrics.json`，与立项预审共用 `research-mock-review.checkScores`）打分定档，最多 8 条意见。责任编辑两次都答不上时按严重程度合并各席意见，不编总分。每席读：内置审稿要点（没有专家也能审）、写作/研究/调研三层匹配到的专家的全部检查项与知识（同名公共审稿人进对应席位，名为「责任编辑」的进编辑），以及这些条目和席位默认点名的愚公模块原文（`expertServices.catalog`，按预算截断，离线就不读）。AI 调用：每席 1 次 + 编辑 1 次（默认 6 次），失败才多。意见按类别进返修：补实验/补文献走 `routeRebuttal` 递单，写作意见带 `autoWrite` 由 `paper-followup.follow` 直接退回对应章节重写；没有研究层时补实验改成如实写局限。每篇只自动审一次（`paper.mockReview`，含 `panel`、`editor`、`decision`、`rulings`），审稿期间稿件变了最多再审一次；已导入真实审稿意见就不再模拟。论文页「请专家团再审一次」走 `paper-mock-review` 动作。回归见 [paper-mock-review.test.js](../../../desktop/test/paper-mock-review.test.js)。 |
| 匿名投稿、随稿证据清单、投稿压缩包 | [paper-bib.js](../../../desktop/src/paper-bib.js) 的 `anonymizeDoubleBlind` 处理匿名字段，`evidenceBundleManifest` 生成证据清单。投稿文件列表归 `paper.filesFor`，ZIP 由 [zip.js](../../../desktop/src/zip.js) 的 `createZip` 写入。 |

**出版图表与报告规范**　[paper-figures.js](../../../desktop/src/paper-figures.js) 按[九刊印刷规格](../../../desktop/src/data/figure-specs.json)绘制矢量 PDF/SVG。图上的样本点来自独立观测，消融区间与校正 p 值来自已核对的结果表。[checklist-engine.js](../../../desktop/src/checklist-engine.js) 读取[五份清单](../../../desktop/src/data/checklists)，`checklist-evaluate/update/export` 负责选用规则、记录人工页码与豁免原因、导出逐项证据。`highlights-update`、`authorship-update` 和 `figure-columns` 在论文页维护 Highlights、作者本人确认的四项资格、CRediT 与栏宽。[paper-compliance.js](../../../desktop/src/paper-compliance.js) 供预检与匿名导出共用。定向回归见 [paper-figures-checklists.test.js](../../../desktop/test/paper-figures-checklists.test.js)。

**投稿与返修**　论文页的[投稿面板](../../../desktop/src/renderer/paper-submission.js)通过 `floors:document` 访问当前写作楼层。候选期刊、投稿信、拒稿判断与清样保存在 `paper.submission`，审稿原话、评分、子问、已提交稿基线与回复保存在 `paper.rebuttal`。

| 入口 | 依据与产物 |
| --- | --- |
| `journal-audit`、`cover-letter` | [paper-submission.js](../../../desktop/src/paper-submission.js) 通过[学术库适配器](../../../desktop/src/survey-providers.js)按 ISSN 留存拟刊和提交前两份核查。DOAJ 收录、Crossref 元数据、WoS 检索与作者核对的官方 On Hold 状态分别列示。投稿信取已核实的论文实测记录或作者明确录入的发现、已读或指定文献、正式伦理号、预印本及目标刊的 AI 披露规则。 |
| `plan-rebuttal`、`rebuttal-response`、`rebuttal-route`、`rebuttal-letter`、`rebuttal-diff` | [paper-rebuttal.js](../../../desktop/src/paper-rebuttal.js) 保留完整评论及独立子问。边缘档审稿人的核心问题优先派单。章节行号分别以提交时原稿和当前修订稿为基准。多处修改可选区块，未完成的回复保留待补项。导出 `response-letter.md`、`marked-diff.md`，有冲突取舍时附 `revision-cover-letter.md`。旧项目保留原回复字段。 |
| `rejection-triage`、`galley-checklist` | 改投、级联和申诉供作者选择。申诉须有事实或技术错误、利益冲突、严重程序问题之一及可查出处。清样截止从实际接收时间计算 72 小时，核对作者身份、基金、图表、问询、OA 版本及通俗摘要。投稿、签署、向编辑发信及修改清样均由作者办理。 |

[离线回归](../../../desktop/test/paper-submission-rebuttal.test.js)覆盖模拟学术库、原始评论与两个版本的章节、旧稿兼容、真实楼层的本地脱敏导出。

**排查「审核过了，导出时被挡」**　先比对章节的 `sourceChecks`、`proofIdentity` 和当前证据。`filesFor` 依次调用 `checkBody`、`checkReview` 和 `proof.assess`，可据此找到出问题的句子或已失效的审核。若只有 PDF 缺失，从 `paper.build` 的编译结果查 XeLaTeX 与模板。章节状态存应用数据目录的 `documents/<需求 ID>.json`，本地工程是 `papers/<需求 ID>/<revision>/`，按版本同步时保护笔记库里的手写内容。

从仓库根目录运行论文回归：

```sh
node --test desktop/test/paper-submission-rebuttal.test.js desktop/test/paper-figures-checklists.test.js desktop/test/ai-disclosure-integrity.test.js desktop/test/paper-proof.test.js desktop/test/submission-paper.test.js desktop/test/research-topic-paper.test.js desktop/test/paper-repro.test.js
```

总管在文稿起草、核稿、待核实证据和图表时显示当前步骤。`documentAction` 提供披露、报告清单及导出操作的起止状态，操作结束或失败即从进度条撤下。[文稿动作](../../../desktop/src/floor-actions.js) · [项目进度](../../../desktop/src/project-live-progress.js)

**蜂群审稿**　[floor-actions.js](../../../desktop/src/floor-actions.js) 的 `reviewPaper` 选出候选并组织审稿席位，[review-swarm.js](../../../desktop/src/review-swarm.js) 的 `collect / edit` 管每家 AI 的队列、不同 AI 并行、一次跨供应商补审和责任编辑汇总。审稿中从 `paperReviews` 读取，结束后随 `paper.mockReview.swarm` 保存。解析失败不算交回。验证见 [paper-mock-review.test.js](../../../desktop/test/paper-mock-review.test.js) 与 [collaboration.test.js](../../../desktop/test/collaboration.test.js)。

**证据追溯图**　[claim-links.js](../../../desktop/src/claim-links.js) 的 `claimLinks` 按已有正文核查分句映射引用、核对摘录和事实编号。没有编号的句子不反推证据，不把材料全文发往白板。
