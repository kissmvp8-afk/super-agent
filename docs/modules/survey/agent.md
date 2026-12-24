# 调研层 · 文献检索与方向判断

[返回代码地图](../../../README.md#代码地图)

用户要知道「别人做到了什么、这个方向值不值得做」时，从 [Documents.advance](../../../desktop/src/documents.js) 读起。调研层先收集材料，再比较候选方向，最后交付推荐、取舍和出处。收到另一层的「帮我查文献」走递单入口，两条路径共享部分检索和读原文的能力。

| 用户遇到的事 | 在哪里改 |
| --- | --- |
| 研究目标被误引为文献实测 | [field-papers.js](../../../desktop/src/field-papers.js) 的 `checkMeasurements` 按原文或网页核对量值、单位与条件，过滤已标记撤稿的来源。测试 `field-papers.test.js`。 |
| 怎样比较选题、保留反查依据 | [research-framing.js](../../../desktop/src/research-framing.js) 的 `validateFraming` 支持 PICO、SPIDER、SPICE、PCC 和工程构题。通过 `survey:framing-options/update` 读取字段、保存 FINER 五维、Miles 七类空白与跨词反查，也可登记草稿或跳过理由。状态在当前文稿的 `framing`。研究负责人判断值不值得做时随 FIELD_JSON 一并起草（`FRAMING_PROMPT`、`fromAI`）：跨词反查只保留本次调研实际执行过的检索式，齐全记为完成，否则留草稿；AI 起草的带 `by`，人保存过的不会被覆盖。 |
| 选题有没有价值、会不会撞车 | [topic-value.js](../../../desktop/src/topic-value.js)（2026-12-22）：研究负责人随 FIELD_JSON 交 `value`，新颖性、重要性、可行性、被抢先风险各 1～5 分，出处须是本次读过的材料（`parseValue`，无出处的高分按 3 分记）；新颖性要列最相近工作。点评方按审稿人口径唱反调并打分（`CRITIC_VALUE_PROMPT`、`criticValue`）。[floor-actions.js](../../../desktop/src/floor-actions.js) 的 `fieldReview` 先取 OpenAlex 逐年发文数作参考（`fieldTrend`），再用「拟新增的贡献」不限年份查一次，由另一家 AI 逐篇判断撞车（`collisionCandidates/collisionPrompt/parseCollision`）。`gate` 汇总：任一项低于 3 分、两家差 2 分以上、撞车判为已做过、空白都没出处或漏交评分，`Documents.fieldFirst` 不自动往下，卡片不替用户推荐继续（`pending-cards.js`）。结果在 `field.value/criticValue/collision/trend/valueGate` 和领域现状报告「选题价值评估」一节。测试 `topic-value.test.js`。 |
| 怎样重建检索与纳排过程 | [Documents.fieldFirst](../../../desktop/src/documents.js) 逐次持久化查询、成功或失败、缓存命中、筛选理由和各批次去重数。`survey:export-prisma-s` 导出同名 JSON 与 Markdown。库内总命中取自数据库响应，与本次取回条数分列。旧项目缺少历史或来源未返回总数时，导出保留为未知。 |
| 如何配置学术库与核验文献 | [AcademicProviderRegistry](../../../desktop/src/survey-providers.js) 按[十家数据源规格](../../../desktop/src/data/academic-apis-spec.json)调度。`academic-keys:status/set/remove` 经系统钥匙串管理凭据，`survey:verify-source` 查 DOI、ISSN 或撤稿记录。WoS、Scopus、IEEE 需自备 Key，NCBI 和 Semantic Scholar 可匿名检索。收录与撤稿结论标明库名，没有肯定证据时保留未知。 |
| 哪些论文先读、哪些值得深究，研究假设怎样传到下一层 | [research-reading.js](../../../desktop/src/research-reading.js) 的 `screen/readInPasses` 记录第一遍取舍与可选 5C，经 `field-papers.studyInPasses` 精读，第三遍只重构关键材料。`field.method` 由 [research-method.js](../../../desktop/src/research-method.js) 的 `survey` 校验逐字摘录、来源与关系，再由 `floor-actions.researchNotebook` 与调研交接包传递。测试 `research-method.test.js`、`research-guidance.test.js`。 |
| 做实验期间怎样跟进新论文、撤稿或页面变化 | [research-horizon.js](../../../desktop/src/research-horizon.js) 的 `track/check` 把已选来源、内容指纹、信号、归属和递单放在现有 `floor.horizon`。`floor-actions.maintain` 独立调度，`main.js` 退出时取消；只有变化才调用研究负责人，相关变化走既有文献单，不直接开实验。2026-12-22 起：调研没列追踪问题时用拟新增的贡献或调研目标当默认问题（`track` 的 `fallback`）；记下 4 篇关键论文（`anchorsFrom`），每次跟进用 OpenAlex 查之后引用它们的新作品（`citingPapers`）；每周请研究负责人按最近进展更新检索词（`refresh`、`refreshedQueries`，失败沿用旧词）；新增 `scooped`（可能被抢先）：通知用户，并经 `Research.flagScoop` 记在研究状态上，下一轮结束时 [research-cycles.js](../../../desktop/src/research-cycles.js) 的 `signal` 返回 `scooped`，请规划和点评会审方向（每条只会审一次）。跟进只在桌面应用开着时运行，关机期间错过的检查在下次打开时补上。测试 `research-horizon.test.js`。 |
| 开工前要不要做深度研究，报告能否续读 | [documents.js](../../../desktop/src/documents.js) 的 `researchFirst` 管步骤，[deep-research.js](../../../desktop/src/deep-research.js) 的 `research` 选路径、`viaGemini` 轮询浏览器会话，`sessionPath` 定位断点。开关、离线判断与报告落盘在 [floor-actions.js](../../../desktop/src/floor-actions.js) 的 `deepResearch` 注入处。 |
| AI 怎样选来源、补查几轮、何时收束 | [research-guidance.js](../../../desktop/src/research-guidance.js) 的 `METHODS` 是可取舍的方法提示，`planPrompt/parsePlan` 经现有 `offices.draft(check)` 让研究负责人选择可用索引、平台、年份和批次；`followups` 依据独立点评继续查新问题。`floor-actions.js` 的 `fieldReview` 执行计划、保留已读材料并重新核对；过程写在现有 `documents/<需求>.json` 的 `field.inquiry` 和领域现状报告里。没有新增授权或独立账本。 |
| 调研交给浏览器里的 Gemini 会员（扩展配对、送题、收回报告） | [gemini-member-surveys.js](../../../desktop/src/gemini-member-surveys.js) 的 `GeminiMemberSurveys.begin/track/retry/skip` 把文稿状态和浏览器任务对上；[gemini-member-bridge.js](../../../desktop/src/gemini-member-bridge.js) 的 `GeminiMemberBridge` 在本机 127.0.0.1:19483 提供 `/v1/pair`、`/v1/next`、`/v1/event`，只认已配对扩展。扩展本身见 [gemini-extension/agent.md](../../../desktop/gemini-extension/agent.md)，设置入口是 `papers:settings` 的 `member-pair/member-folder/member-disconnect`。 |
| 没给 DOI 或检索词，系统会先查什么 | [floor-actions.js](../../../desktop/src/floor-actions.js) 的 `fieldReview` 由研究负责人生成检索计划，调用 `research-guidance.parsePlan` 校验，再组合学术库与平台检索。没有 AI 能交回可用计划时，用 [topic-keywords.js](../../../desktop/src/topic-keywords.js) 的 `topicQueries` 生成公开检索词，经 `research-guidance.fallbackPlan` 先查一批。跨层文献单仍由 [floor-tickets.js](../../../desktop/src/floor-tickets.js) 的 `prepare` 拟词。 |
| 调研太慢、第一批读得太少 | 2026-12-23 起边找边读（用户选定）：[field-papers.js](../../../desktop/src/field-papers.js) 的 `find` 同时问所有论文库，连不上、拒绝访问或限流的只问一次；带 `early` 时先交出已经找到的，其余由返回值的 `rest({ cutoff })` 补。[floor-actions.js](../../../desktop/src/floor-actions.js) 的 `fieldReview` 先读约六成，再从晚到的论文库和 AI 联网搜索里补齐；等待上限是 `EARLY_MS`、`LATE_WAIT`、`WEB_WAIT`，过点的记为「太久没有返回，没再等」。首批读 `FIRST_BATCH`（10 篇，最多 12），候选取两倍，[research-reading.js](../../../desktop/src/research-reading.js) 的 `target` 让打不开或不相关的换下一篇。平台检索按网站并行（`searchMultiPlatform`）。首批里连不上的论文库由 `find` 的 `rescue` 请一位 AI 到那个网站搜（网址表 `SITES`，提示词 `ai-web-search.searchPrompt` 的 `sites`），查到了就在「连不上」后面注明。测试 `survey-speed.test.js`。 |
| 找论文、代码、数据集或反例 | [field-papers.js](../../../desktop/src/field-papers.js) 的 `find` 合并学术索引并排序；[survey-sources.js](../../../desktop/src/survey-sources.js) 的 `classifyTopic`、`searchMultiPlatform` 选择相应平台，`snowballCitations` 追查引文。[ai-web-search.js](../../../desktop/src/ai-web-search.js) 的 `search` 汇入已连接 AI 的联网结果。Scholar 限频、遇阻暂停见 [ScholarGuard](../../../desktop/src/scholar-guard.js)。 |
| 搜到了，但只读到摘要，或者给出不可靠的结论 | [public-document.js](../../../desktop/src/public-document.js) 的 `readOfficial`、`pdfText` 读公开材料；[field-papers.js](../../../desktop/src/field-papers.js) 的 `readOne`、`study` 和 `checkMeasurements` 处理逐篇证据（缺失 `pdftotext` 时标记 `pdfToolMissing` 并向上透传，不再静默降级）。[survey-sources.js](../../../desktop/src/survey-sources.js) 的 `auditSurveyQuality` 记录覆盖和缺口。 |
| AI 联网摘要能否直接当证据 | `survey-sources.readFoundSources` 读取实际网页后才替换搜索摘要；`ai-web-search.toPaper` 不把 AI 的概括填进论文摘要。来源覆盖分只是提示，不是科学结论的通过率或开工条件。 |
| 调研报告要推荐哪个方向，下层收到哪些依据 | [documents.js](../../../desktop/src/documents.js) 的 `fieldFirst` 保存领域判断，`handoff` 在 4000 字限额内为 `\n出处：` 预留配额防止长报告截断引文，`advance` 按 [survey.json](../../../desktop/src/templates/survey.json) 起草、独立复核、交付。[research-evidence.js](../../../desktop/src/research-evidence.js) 的 `surveyChecks`、`comparisonGap` 核对每个选项的引文与对照；`Documents.supplementSurvey` 负责缺材料时递单。 |
| 「判断值不值得做」报错后重试从哪里接着 | [survey-checkpoint.js](../../../desktop/src/survey-checkpoint.js) 把查到的材料和研究负责人交回的原话存进 `documents/<需求 ID>-判断存档.json`，目标和设置没变、一天之内就接着用，判断收下后清掉。工作笔记由 [research-method.js](../../../desktop/src/research-method.js) 的 `survey` 收：分小项的栏目连成一段，单条不合格只去掉那一条并记进 `dropped`。 |
| 研究或写作途中要求补查某篇论文、补一批文献 | [FloorTickets.request / prepare / execute](../../../desktop/src/floor-tickets.js) 受理、定单并调度；[literature-order.js](../../../desktop/src/literature-order.js) 的 `perform` 按单检索、读取、产出回单，`requiredSources` 识别必须核对的指定材料。指定材料是 GitHub 链接时由 [github-source.js](../../../desktop/src/github-source.js) 读：仓库读 README、文件读原文、issue / PR 读正文和评论、release 读说明；公开副本打不开时用软件里登录的 GitHub 账号（`useAccount`，main.js 接入）读私有仓库。[research-evidence.js](../../../desktop/src/research-evidence.js) 的 `ticketEvidence` 区分摘录、已核对结论和证据缺口。 |
| 引用写的是 DOI 或带说明的链接，为什么读不到 | [source-link.js](../../../desktop/src/source-link.js) 的 `linkIn / doiOf` 识别输入中的来源。对照文献单中识别出的地址，再查 `public-document.js` 读取原文的结果。 |

**排查「还没搜就让我补论文」**　先区分报告上的「开工前读论文」和执行员的「补文献」单。前者查 `Documents.fieldFirst → fieldReview → research-guidance.parsePlan → find`；后者查 `FloorTickets.prepare → execute → perform`。用 [research-guidance.test.js](../../../desktop/test/research-guidance.test.js) 检查动态选源和连续补查，以 [research-literature.test.js](../../../desktop/test/research-literature.test.js) 复现确实搜过而资料仍不足的情形。

**状态与相邻模块**　需求状态在应用数据目录的 `documents/<需求 ID>.json`，`deep` 记录深度报告，`field` 记录领域判断，楼层递单另在楼层账本。项目资料、私人笔记和账户信息不能随检索词发送。到 [研究实验](../research/agent.md) 追踪路线图怎么采用文献，到 [写作发表](../writing/agent.md) 追踪引文怎么进入论文。

从仓库根目录运行调研回归：

```sh
node --test desktop/test/survey-topic-needs.test.js desktop/test/field-papers.test.js desktop/test/research-literature.test.js desktop/test/deep-research.test.js desktop/test/scholar-guard.test.js
node --test desktop/test/research-guidance.test.js desktop/test/ai-web-search.test.js
node --test desktop/test/research-design-gates.test.js desktop/test/survey-providers.test.js
```

升级依据与边界见 [自主科研查证](../../desktop-research-autonomy.md) 和 [两份资料逐项落地](../../desktop-research-methods.md)。`source-link.sourceKey` 统一来源身份，`research-evidence` 仍重导出以供原调用方使用，避免形成循环依赖。新一批证据回来后要重新点评，不能拿上一批的同意替代；主动检索也不能解除费用、事实、协议与项目写入约束。

总管页和楼层页共用调研步骤，显示文献检索、方案比较、独立复核及待决定的环节。步骤编号随本次任务实际包含的深度调研与检索步骤计算。[楼层步骤](../../../desktop/src/floor-steps.js) · [项目进度](../../../desktop/src/project-live-progress.js)

**白板上的并行检索**　[ai-web-search.js](../../../desktop/src/ai-web-search.js) 汇报每个检索引擎的开始、交回与失败。[floor-actions.js](../../../desktop/src/floor-actions.js) 的 `webSearchUpdate` 经 [Documents.fieldFirst](../../../desktop/src/documents.js) 保存每家最近一次的 `field.searchTeam`，交回线索数在核验与合并前统计。测试见 [ai-web-search.test.js](../../../desktop/test/ai-web-search.test.js)。

**按角度分几路**（2026-12-23，用户选定）　检索计划的 `angles`（[research-guidance.js](../../../desktop/src/research-guidance.js)）写 3～5 个角度，[ai-web-search.js](../../../desktop/src/ai-web-search.js) 的 `search` 一个角度交给一位 AI 同时查，每路最多搜 `SEARCHES` 次，到上限交已查实的部分；六成交回后，剩下的再等 `LAGGARD` 就放下。没有角度时每家查整个问题。报告初稿由强模型直接写。

**Gemini 搜索被拒**（2026-12-24 实测）　Orca 装的 `orca-status` 钩子对每个工具都回 `ask`，agy 在 `-p` 下没人能点，就拒掉搜索、整轮取消。`permissions.allow` 不收 `custom(...)` 这种写法，改权限没用。[agy-hooks.js](../../../desktop/src/agy-hooks.js) 只在这次运行的文件夹里关掉这一个钩子（写 `.agents/hooks.json`，跑完删；写代码的运行不碰），全局设置不改；别的钩子照旧。被拒时卡片写明原因。测试见 [agy-hooks.test.js](../../../desktop/test/agy-hooks.test.js)。

**实时子步骤与判断依据**　[floor-actions.js](../../../desktop/src/floor-actions.js) 的 `fieldReview` 沿 `find/read/judge/followup/collision/gate` 上报 `live`（子步、依据、轨迹），经 [Documents.fieldFirst](../../../desktop/src/documents.js)（`compactFieldLive`）写入 `field.live` 并由 [floor-steps.js](../../../desktop/src/floor-steps.js) 的 `fieldLines`（及完成后 `fieldDoneSummary`）透传。测试见 [live-ai-progress.test.js](../../../desktop/test/live-ai-progress.test.js)。

**聊天室里的并行过程卡**（2026-12-23，用户给的录屏）　[run-lanes.js](../../../desktop/src/run-lanes.js) 的 `survey` 把 `field`（`startedAt / stages / searchAt / endedAt / tokens / searchTeam`）、`prismaSearch`、`prismaScreening` 整理成几路：论文库、网站、每个角度一位 AI、读论文；停下时这一程留在 `fieldStopped`，下次开始才清掉。只有一路、补充追问和旧记录没有卡。随 `rooms[].run` 到页面。测试见 [run-lanes.test.js](../../../desktop/test/run-lanes.test.js)、[run-card-e2e.js](../../../desktop/test/run-card-e2e.js)。
