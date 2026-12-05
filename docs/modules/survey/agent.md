# 调研层 · 文献检索与方向判断

[返回代码地图](../../../README.md#代码地图)

用户要知道「别人做到了什么、这个方向值不值得做」时，从 [Documents.advance](../../../desktop/src/documents.js) 读起。调研层先收集材料，再比较候选方向，最后交付推荐、取舍和出处。收到另一层的「帮我查文献」走递单入口，两条路径共享部分检索和读原文的能力。

| 用户遇到的事 | 在哪里改 |
| --- | --- |
| 开工前要不要做深度研究，报告能否续读 | [documents.js](../../../desktop/src/documents.js) 的 `researchFirst` 管步骤，[deep-research.js](../../../desktop/src/deep-research.js) 的 `research` 选路径、`viaGemini` 轮询浏览器会话，`sessionPath` 定位断点。开关、离线判断与报告落盘在 [floor-actions.js](../../../desktop/src/floor-actions.js) 的 `deepResearch` 注入处。 |
| 调研交给浏览器里的 Gemini 会员（扩展配对、送题、收回报告） | [gemini-member-surveys.js](../../../desktop/src/gemini-member-surveys.js) 的 `GeminiMemberSurveys.begin/track/retry/skip` 把文稿状态和浏览器任务对上；[gemini-member-bridge.js](../../../desktop/src/gemini-member-bridge.js) 的 `GeminiMemberBridge` 在本机 127.0.0.1:19483 提供 `/v1/pair`、`/v1/next`、`/v1/event`，只认已配对扩展。扩展本身见 [gemini-extension/agent.md](../../../desktop/gemini-extension/agent.md)，设置入口是 `papers:settings` 的 `member-pair/member-folder/member-disconnect`。 |
| 没给 DOI 或检索词，系统会先查什么 | [floor-actions.js](../../../desktop/src/floor-actions.js) 的 `fieldReview` 生成正反检索词、组合学术库与平台检索；模型格式解析看 [field-papers.js](../../../desktop/src/field-papers.js) 的 `queriesFrom`，本地公开词兜底看 [topic-keywords.js](../../../desktop/src/topic-keywords.js) 的 `topicQueries`。 |
| 找论文、代码、数据集或反例 | [field-papers.js](../../../desktop/src/field-papers.js) 的 `find` 合并学术索引并排序；[survey-sources.js](../../../desktop/src/survey-sources.js) 的 `classifyTopic`、`searchMultiPlatform` 选择相应平台，`snowballCitations` 追查引文。[ai-web-search.js](../../../desktop/src/ai-web-search.js) 的 `search` 汇入已连接 AI 的联网结果。Scholar 限频、遇阻暂停见 [ScholarGuard](../../../desktop/src/scholar-guard.js)。 |
| 搜到了，但只读到摘要，或者给出不可靠的结论 | [public-document.js](../../../desktop/src/public-document.js) 的 `readOfficial`、`pdfText` 读公开材料；[field-papers.js](../../../desktop/src/field-papers.js) 的 `readOne`、`study` 和 `checkMeasurements` 处理逐篇证据。[survey-sources.js](../../../desktop/src/survey-sources.js) 的 `auditSurveyQuality` 记录覆盖和缺口。 |
| 调研报告要推荐哪个方向，下层收到哪些依据 | [documents.js](../../../desktop/src/documents.js) 的 `fieldFirst` 保存领域判断，`advance` 按 [survey.json](../../../desktop/src/templates/survey.json) 起草、独立复核、交付。[research-evidence.js](../../../desktop/src/research-evidence.js) 的 `surveyChecks`、`comparisonGap` 核对每个选项的引文与对照；`Documents.supplementSurvey` 负责缺材料时递单。 |
| 研究或写作途中要求补查某篇论文、补一批文献 | [FloorTickets.request / prepare / execute](../../../desktop/src/floor-tickets.js) 受理、定单并调度；[literature-order.js](../../../desktop/src/literature-order.js) 的 `perform` 按单检索、读取、产出回单，`requiredSources` 识别必须核对的指定材料。[research-evidence.js](../../../desktop/src/research-evidence.js) 的 `ticketEvidence` 区分摘录、已核对结论和证据缺口。 |
| 引用写的是 DOI 或带说明的链接，为什么读不到 | [source-link.js](../../../desktop/src/source-link.js) 的 `linkIn / doiOf` 识别输入中的来源。对照文献单中识别出的地址，再查 `public-document.js` 读取原文的结果。 |

**排查「还没搜就让我补论文」**　先区分报告上的「开工前读论文」和执行员的「补文献」单。前者查 `Documents.fieldFirst → fieldReview → queriesFrom/topicQueries → find`；后者查 `FloorTickets.prepare → execute → perform`。可用 [survey-topic-needs.test.js](../../../desktop/test/survey-topic-needs.test.js) 检查公开关键词，以 [research-literature.test.js](../../../desktop/test/research-literature.test.js) 复现确实搜过而资料仍不足的情形。

**状态与相邻模块**　需求状态在应用数据目录的 `documents/<需求 ID>.json`，`deep` 记录深度报告，`field` 记录领域判断，楼层递单另在楼层账本。项目资料、私人笔记和账户信息不能随检索词发送。到 [研究实验](../research/agent.md) 追踪路线图怎么采用文献，到 [写作发表](../writing/agent.md) 追踪引文怎么进入论文。

从仓库根目录运行调研回归：

```sh
node --test desktop/test/survey-topic-needs.test.js desktop/test/field-papers.test.js desktop/test/research-literature.test.js desktop/test/deep-research.test.js desktop/test/scholar-guard.test.js
```
