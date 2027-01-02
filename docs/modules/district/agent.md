# 小区、总管与待处理事项

[返回代码地图](../../../README.md#代码地图)

首页输入框找小区总管，项目内输入框找项目总管。调试一句话的去向，先确认用户是从哪一个输入框发出的。已经选定楼层时查[楼层对话](../floors/agent.md)。

| 用户说的功能 | 维护入口和功能单元 |
| --- | --- |
| “上周我定的报告格式是什么”“登录写在哪个文件里” | [processTurn](../../../desktop/src/core/engine.js) 在项目总管的 [replyWithRelay](../../../desktop/src/provider-relay.js) 外创建 [forTurn](../../../desktop/src/coordinator-lookup.js)，保留滚动摘要作目录。只有这条入口提供 [项目查询](../../../desktop/src/project-lookup.js)，小区总管和 [跨项目提问](../../../desktop/src/ask-across.js) 尚未接入。 |
| “三条线进展怎么样”“今晚排得下吗” | [coordinator.js](../../../desktop/src/coordinator.js) 和 [floor-talk.js](../../../desktop/src/floor-talk.js) 共用 [roles/answers.md](../../../desktop/src/roles/answers.md)：话里可以夹图块，边写边显示。岔路 `:::fork` 就是选择题（`answerParts.choice`）。读法与例子见 [answer-parts.test.js](../../../desktop/test/answer-parts.test.js)。 |
| “我的项目都怎么样了”，小区改名 | 桌面 `assistant:ask` 和手机首页共用 [phone.js](../../../desktop/src/phone.js) 的 `askAssistant`。[neighborhood.js](../../../desktop/src/neighborhood.js) 的 `buildingBrief` 汇总一栋楼，[attention.js](../../../desktop/src/attention.js) 的 `districtReport` 汇总各楼的进度、待办和花费，按需要你拍板、有风险（`RISK_KINDS`：失败、卡住、巡检、清洁工）、正常推进分组，最后给一条建议。改名从 [main.js](../../../desktop/src/main.js) 的 `district:set-name` 到 [settings.js](../../../desktop/src/settings.js) 的 `setDistrictName`。 |
| “记个想法，下次接着聊”，确认建楼或加到已有项目 | [idea-guide.js](../../../desktop/src/idea-guide.js) 的 `prompt / parse` 让 AI 理解上下文（小区总管的角色设定在 [roles/district.md](../../../desktop/src/roles/district.md)，由 [roles.js](../../../desktop/src/roles.js) 的 `role` 读入；改口吻和做事方式只改这个文件，输出字段的规矩仍在 `prompt`），`apply` 校验并保存结构化事实，`missing` 检查交接条件。[idea-inbox.js](../../../desktop/src/idea-inbox.js) 的 `IdeaInbox.turn` 保存对话，`act` 处理确认和归档。[idea-actions.js](../../../desktop/src/idea-actions.js) 的 `planter` 才把已定背景交到目标项目。桌面入口是 `ideas:card`，两端共用 [idea-box.js](../../../desktop/src/renderer/idea-box.js)。 |
| “具体项目卡由项目总管建立” | 小区只需知道 `problem`，首页只显示名称和想法；`planter` 创建项目后经 `IdeaInbox.receive` 交原话、事实、来源和附件，不提交需求。`prepare` 使用项目总管 AI 整理 `kind:project` 卡片；`pending` 让项目续聊先补卡片。项目卡确认后才提交需求或创建研究课题三层。[main.js](../../../desktop/src/main.js) 的 `ideaAction / projectMessages` 负责接线，旧 `foundProject` 入口也必须经过此交接。 |
| “这句话是补充，还是另开需求” | 项目总管的角色设定在 [roles/project.md](../../../desktop/src/roles/project.md)，同样由 `role` 读入，项目里的日常对话 `coordinator.coordinatorPrompt` 和整理项目卡的 `idea-guide.prompt` 都用它；改口吻和职责只改这个文件。总管熟悉的软件功能写在 [roles/features.md](../../../desktop/src/roles/features.md)，由 [feature-guide.js](../../../desktop/src/feature-guide.js) 的 `guide` 连同从 `slash-commands.js` 生成的命令速查一起放进项目总管和小区总管的提示词。要用户拿主意时，总管回答 JSON 的 `choice`（问题、2–4 个选项、各自后果、推荐和理由）经 [coordinator-choice.js](../../../desktop/src/coordinator-choice.js) 的 `clean` 存在那条回答上，电脑和手机画成 `Room.card` 决定卡片；点一个选项就说出它的 `say`（默认「我选「…」」，也可以是一条 / 命令），`coordinatorTurn` 开头用 `pick` 认出来、`answerChoice` 记下勾，并把问题和后果一起交给总管。加了用户能感知的新功能就在 features.md 补一条，新命令会自动进速查。[main.js](../../../desktop/src/main.js) 的 `coordinator:send` → `coordinatorTurn`；[coordinator.js](../../../desktop/src/coordinator.js) 的 `coordinatorPrompt` 让总管的 AI 读完整句再定（回答、补进哪条、另开、出建议、停或继续），没有任何按字眼直接建需求或补充的捷径，`pickCoordinatorJob` 选总管；以前留下的「补充还是新开」卡片仍由 `coordinator:route-choice` 回到原消息。[project-store.js](../../../desktop/src/project-store.js) 的 `routeQuestion`、`attachSupplement` 管理这段关联。 |
| “在这个项目里问另一个项目”“@ 某个项目”“你问的是哪个项目？” | [ask-across.js](../../../desktop/src/ask-across.js)：`at` 认句首的 @；没有 @ 时由项目总管那一次回答顺便认（`coordinatorPrompt` 的 `others`、动作 `ask_project`），不另跑 AI。`settle` 定问谁：只对得上一个就问，几个都像或有重名出选择题（选项带 `project`，`coordinator-choice.js` 的 `clean(…, { own: true })` 才留），都对不上直说。`turn` 请那边的总管只凭 `facts`（简报、对话、各层步骤和交付过的东西）答一次，接线在 [main.js](../../../desktop/src/main.js) 的 `across / acrossTurn`。只读：不往那边写对话、需求、信。项目卡还没定时由 `recognisePrompt` 单独认一次。问了谁存在回答的 `across` 上，电脑和手机画成「已问某项目」一行。测试 [ask-across.test.js](../../../desktop/test/ask-across.test.js)、`ask-across-e2e.js`。 |
| “用某项目的成果”“让那边补一组对照” | [floor-mail.js](../../../desktop/src/floor-mail.js) 的 `districtInquiry`：从交付过的交接包里找，找到就转进本项目的信箱；没有就给那边留一句话，在项目里说的还会当场问一次那边的总管（`missed`）。`handover` 分「明说要借」和「可能只是在问」，后一种又像提问的交给上一行。 |
| “一口气说了几件事”“这件另外做”“先放三天” | [request-split.js](../../../desktop/src/request-split.js) 的 `kindsOf` 按关键词认该放哪类层（几件事由总管的 AI 用 `propose` 拆，AI 不在时才靠它）；[request-scope.js](../../../desktop/src/request-scope.js) 的 `checkScope`、`parseOutOfScope` 识别范围外工作；[request-snooze.js](../../../desktop/src/request-snooze.js) 的 `pickTarget` 定位暂缓对象。记住选择用 `ProjectStore.snooze`。自然语言代替按钮的动作在 [assistant-intents.js](../../../desktop/src/assistant-intents.js)。 |
| 待办、楼层来信里出现 [[S1]]、{{F2}} 或「。。」 | 给人看的字经 [plain-words.js](../../../desktop/src/plain-words.js) 的 `plainWords`：[[S3]] 读成「出处 3」、{{F12}} 读成「实测 12」，重复的句号合并。[attention.js](../../../desktop/src/attention.js) 的 `add`、[floor-tickets.js](../../../desktop/src/floor-tickets.js) 的回执、documents.js 的报错、research.js 的卡住说明都用它；给 AI 的提示词保留原标记。 |
| “为什么电脑、手机、楼门口的待办数不同” | [attention.js](../../../desktop/src/attention.js) 的 `requestNeeds` 将需求状态变成待办，`districtView` 统一按楼分组。待办在总管对话里的展示用 [pending-cards.js](../../../desktop/src/pending-cards.js) 的 `cardsFor`；新卡去重用 [card-push.js](../../../desktop/src/card-push.js) 的 `fresh`。决定卡片自身状态在 [decision-cards.js](../../../desktop/src/decision-cards.js)。 |
| “把这个项目从列表移除”“放回来”“还在干活能不能移除” | [project-shelf.js](../../../desktop/src/project-shelf.js)：`parse` 只认整句说的是移除/放回项目的话（疑问句、删项目里某样东西的话交给 AI），`say` 由 `askAssistant` 先问，几个对得上时给选项；`remove` 在忙时先返回 `busy`，点头后停下再移除。只改 `settings.json` 的 `projects / removed`，文件夹、聊天记录、GitHub 仓库都不动。项目卡「转到旧项目」后的空项目自动收进「已移除」。测试 [project-shelf.test.js](../../../desktop/test/project-shelf.test.js)、`project-shelf-e2e.js`。 |
| “左栏项目旁的预计时间怎么算的”“为什么有的项目没写” | [neighborhood.js](../../../desktop/src/neighborhood.js) 的 `buildingBrief` 给每条需求记下开始、做完和做到几成（开发层取 `work.summaries` 的 `started_at/finished_at` 与模块数，研究层取 `createdAt/doneAt` 与约定轮数，调研和写作取文档的 `createdAt/doneAt`），存为 `brief.pace`。`projects:list` 用 [renderer/delivery-eta.js](../../../desktop/src/renderer/delivery-eta.js) 的 `history` 汇总所有项目做完的事，再由 `estimate` 算出 `brief.eta`：先看本项目同类的用时中位数，没有就借别的项目，都没有就不写；做了几成的按它自己的速度。左栏 `app.js` 的 `projectEta` 用 `label` 写成「预计周三」，有事等你时写「回复后约 3 小时」。测试 `delivery-eta.test.js`。 |
| “总管正在干什么”“为什么离开后只收到一条简报” | [doing.js](../../../desktop/src/doing.js) 的 `track / watchRun` 把当前操作变成一行进度，[doing-line.js](../../../desktop/src/renderer/doing-line.js) 负责显示：在聊天室最底下的气泡里，做完的每一步打勾带用时，答完收成「用了 N 步 · X 秒」（app.js 的 `answeringBubble / answerArrived`；输入框里的 `#composer-doing` 是空的，只管「停」）。[report-digest.js](../../../desktop/src/report-digest.js) 的 `describe / summarize` 整理模块汇报，[notify.js](../../../desktop/src/notify.js) 的 `Notifier` 处理桌面通知。 |

**对话附件。** 桌面 `assistant:ask` 接受附件或私有句柄；有附件时必须交给可读文件的 AI。`attachments.stageInto` 支持去重暂存旧卡与本轮的多个句柄，AI 判断去向前不改旧卡附件；`IdeaInbox.turn` 在 `apply` 成功后才把新附件挂进选中的卡。`planter` 在开工前交给需求。文件字节不进消息历史或 localStorage，详见 [附件流程](../../desktop-chat-attachments.md) 与 `chat-attachments.test.js`。

**先说话、后给动作。** 两位总管的提示词让 AI 先把对用户说的话写在 `<<<REPLY` 与 `REPLY>>>` 之间，再写动作 JSON。[reply-draft.js](../../../desktop/src/reply-draft.js) 的 `replyFormat` 写格式说明，`replyOf` 取出写完的话（没有就退回 JSON 里的 `reply`），`draftOf` 在 AI 还在写时取出已写的部分，交给 [doing.js](../../../desktop/src/doing.js) 显示成正在打字的气泡。

**理解需求的边界。** 首页闲聊和卡片续聊（包括“好”、混合回答和已齐全卡片的修改）都交给总管 AI；带原版本 `ref` 的同一句投递重试可重用回执。两位总管共用 `idea-guide.summary / conversation / prompt / validate / apply`：在聊与已长成卡给标题、已确认要点、最近三句原话；归档卡只给标题和短摘要；项目列表包含所有项目的名字、目标及原话摘要。最近聊天最多 30 句、每句 800 字、总计 6000 字。其他项目的内容只作去向参考，不套用偏好。

`match` 并入旧卡，`new:true + related` 另开有关联的卡，`kind:route + target` 提议归到已有项目，每次附 `reason`；没有字词重合度自动关联。`uncertain:true` 只问一句，不改事实、关系或目标，也不能确认开工。`validate` 检查可见编号及新字段，`apply` 才更新卡片；显式继续归档卡会恢复笔记并保留手写内容。AI 分别返回 `facts`、`sources`、`guesses`、`reply`；“你定吧”返回 `accept:{mode:'delegate',fields,quote}`，确认旧建议返回 `mode:'confirm'`。引文只可来自卡片原话、本轮或近期用户聊天，AI 的话不能自证；不按字数或轮数补满事实。旧卡更正用 `correction` + 明确字段或 `null`。最终建楼、权限和预算仍走原门禁。

**项目总管托底。** 新项目卡 `establish:true` 首次整理也比对其他项目。AI 的 `route` 经同一 reducer 生成 `redirect`，两端 [project-card.js](../../../desktop/src/renderer/project-card.js) 显示理由及“转到旧项目 / 继续新建”。`ideas:card` / 手机 `ideas` 的 `transfer / stay` 按卡片版本确认；转交由 `idea-actions.transfer` 调用 `IdeaInbox.receive` 复制原话、事实、来源和附件句柄，再经 [floor-mail.js](../../../desktop/src/floor-mail.js) 的 `transferIdea` 在既有楼层邮件账本双向留据，完成才归档源项目卡。稳定编号可重试；已有任务的项目不走空项目归档。项目 `archived` 展示值从已转出的项目卡推导，不删除文件、不另建存储。`stay` 保留决定，旧项目接收卡 `establish:false` 不再反向建议转回。只有项目卡确认才交规划，手机沿用原 `allowStart` 门禁。编程错误和无效关系字段直接报错，只有 AI 不可用会保留待重试卡。

**项目记忆。** [ProjectStore](../../../desktop/src/project-store.js) 的 `buildRollingContext` 按本轮问题读取置顶、相关与最近记录。`keepOffer` 只在确认时写入总管的建议。项目记忆与原聊天分开保存，编辑范围和测试见[记忆模块](../knowledge/agent.md)。

**数据归属。** 项目的简报、对话、补充和暂缓日期由 `ProjectStore` 存在桌面私有目录的 `projects-coord.json`。灵感卡和项目卡共用 `ideas.json`；项目卡 `scope` 是项目 id、`origin` 指原灵感，稳定 id 防止重试重复建卡。消息只存 `projectCard` id，`projectMessages` 只在最新一条消息附上实时卡片，不复制业务状态。`IdeaInbox.sync` 分别同步到 Obsidian 的 `Super Agent/灵感箱/` 和 `Super Agent/项目卡/`，只改标记内。项目卡不计入首页灵感数。公告栏是各项目状态的只读汇总，处理动作必须写回对应需求、楼层或预算账本。

**项目卡在首页。** 等用户补充、确认或选去向的项目卡由 `IdeaInbox.waiting` 列出，经 `districtInputs().projectCards` 进 `districtView`（`kind: 'project-card'`），所以首页的牌、楼顶铃铛、待你处理和手机都有；卡片只把人带到项目里的那张项目卡，确认仍在项目卡上点。`cardPushCheck` 不再在项目对话里重复发。建好后，首页上面那句「去点确认」由 `answer-parts.js` 的 `settled` 去掉。

**交接门槛。** 小区不能用完整的项目清单阻止建项目；项目总管必须先整理项目卡，给谁用、问题、成功标准和第一版范围齐全且经用户确认后才交规划；研究课题（`research:true`）只需问题和成功标准（`idea-guide.missing`）。`ideas:card` / 手机 `ideas` 的 `prepare` 只重试整理；`confirm` 在小区建项目，在项目内交规划。手机后者须有 `allowStart`。AI 离线保留已建项目和原卡，不提前开工；已有项目的手写简报不覆盖。

**先听懂再动手（2026-12-27）。** 用户说「网络刚才断了」，因为有「刚才」两个字，没经过 AI 就被补进了研究层的任务。现在每句话都由总管（楼层里是那一层）的 AI 读完再定，建需求、补需求不再有字眼捷径。字眼只用来猜「他可能是要软件办这件事」（加层、拆层、改托管、改并发和通知、先放几天、转交成果、分享到愚公……），猜到了先走 [heard-first.js](../../../desktop/src/heard-first.js) 的 `judge`（`main.js` 的 `meant`），轻量 AI 说是才办；说不是就照常交给总管。连不上 AI 时什么都不动，出一张「对，就这么办／不是，别动」（选项带 `order`），普通话出一张可以勾的建议。不用问就办的只有：打开一页、整句「停下／继续」、/ 命令，以及「记住：」「团队规矩：」「研究课题：」这种写明了的格式。蜂群在 AI 不在时仍按关键词兜底（`swarm-intent.js`）。新加听字眼就动手的功能，先走 `meant`。测试 [heard-first.test.js](../../../desktop/test/heard-first.test.js)。

**提问还是要改（2026-12-24）。** 靠 AI 读整段话判断。`coordinator.js` 的 `mayBeAsking` 只认“可能是在问”的字眼，不决定建不建任务；`onlyAsks` 只在整句就是一个短问句或一句“继续”时才推翻 AI 的建任务决定。漏判时先改提示词，别往字眼表里堆规则。测试见 [ask-not-change.test.js](../../../desktop/test/ask-not-change.test.js)。

**说了就办（2026-12-27）。** 路线图停着等用户时，用户在总管或研究层对话里说「直接开始吧，就用公开数据集」，由 AI 在动作里写 `gate`（数据来源、要开始、要重拟），[roadmap-gate.js](../../../desktop/src/roadmap-gate.js) 照着替他答，再把真实结果接在回答后面。AI 判断必须有批件或拿不准的仍问用户，开跑永远由用户点卡片。`route_existing` 没有真的转过去（整句只是一个问句、那条已收尾）时，回答后面照实说没转。`parseTuning` 只把说成「以后都直接开始」的当习惯。测试 `desktop/test/roadmap-gate.test.js`。

**排查例子。** 项目里的补充被当成新需求时，先看总管那次回答的动作（`parseCoordinatorOutput`）和提示词里的任务总览，再看 `core/engine.js` 的 `processTurn` 走了哪个分支，最后核对 `ProjectStore` 中的提问是否仍绑定原消息。

**定向验证。** 从仓库根目录按改动选择。

```sh
node --test desktop/test/project-lookup.test.js
node --test desktop/test/heard-first.test.js desktop/test/project-coordinator.test.js desktop/test/request-split.test.js desktop/test/request-scope.test.js desktop/test/request-snooze.test.js
node --test desktop/test/idea-inbox.test.js desktop/test/neighborhood.test.js desktop/test/pending-cards.test.js desktop/test/card-push.test.js desktop/test/decision-cards.test.js
node --test desktop/test/project-intake.test.js desktop/test/phone.test.js
# 真实窗口 + 测试模型：小区建楼 → 项目卡；IEEE 来源 → 95% 目标 + FPS 提问；解析失败保留输入和原卡
cd desktop && xvfb-run -a node test/idea-intake-e2e.js
```

项目卡由用户点确认按钮交给规划。`apply` 根据用户原话和上轮提议核对确认字段与数字，并按真实缺项修正交接文案。`IdeaInbox.turn` 在空回复、解析或校验失败后，以主力模型重试一次。[字段与引文](../../../desktop/src/idea-guide.js) · [整理与重试](../../../desktop/src/idea-inbox.js) · [项目卡回归](../../../desktop/test/project-intake.test.js)

**项目总管翻资料**　模型自行决定是否调用 `project_list`、`project_find`、`project_read`。用 `path` 选目录或记录，`query` 找原文，有 `next` 就用它作下一页的 `offset`。一次用户提问合计最多查 24 次。换家重新授权，不沿用上家的资料。进度通过当轮捕获的 [doing](../../../desktop/src/doing.js) 报给原来那一行。模型读到的内容仅作证据，查完仍按用户这次的话决定动作，继续、停下、开任务都照旧。交回的查询前后多说一句、一次写几条都算，写坏的让它重写。原文参与当轮数字核对，不另存进聊天。

[project-records.js](../../../desktop/src/project-records.js) 经项目已有模块读任务、楼层、归档聊天、决定和记忆。[project-files.js](../../../desktop/src/project-files.js) 从绑定的项目根目录逐段检查，不跟随链接，按 [github.js](../../../desktop/src/github.js) 的 `looksSecret` 排除密钥，递归搜索不进依赖和构建目录（`BUILT`）。单读 `tasks/编号` 时才试训练机连不连得上。提示词里的目录（[stop-reasons.js](../../../desktop/src/stop-reasons.js) `researchHolds`）只点名记录里还有什么，比如伦理没过、预审几条风险；单读时 `record` 给全文，不剪字、不减条，最近一次预审 `latestReview` 排在前面。工具没有切换项目的参数，也没有增加手机成员或团队共享入口。

**导出项目归档（2026-12-29，演进基线 0F）**　[project-export.js](../../../desktop/src/project-export.js) 的 `build` 把一个项目的决定、证据快照、作品、记忆、任务、楼层、聊天和文件清单打成一个断网也能看的 zip：给人看的 Markdown、给程序读的 `data/*.json`、JSON Schema（`schema.json`）和带 SHA-256 的 `manifest.json`。改了 `data/` 的字段要同时改 `ENTRIES`，不兼容的改动加 `SCHEMA_VERSION`。

- 只拼现有的读取和脱敏：记录走 `project-records.js` 的 `entries`（同一套读取，给的是还没转成文字的值），文件清单走 `project-files.js`，作品走 [works.js](../../../desktop/src/works.js) 的 `delivered`（不替用户构建或运行），脱敏规则在 [redaction.js](../../../desktop/src/redaction.js) 和 [research-design-export.js](../../../desktop/src/research-design-export.js)。加一种密钥写法改 `redaction.js`，不要写在这里。
- 两种都隐藏认得出的密钥。原样版留着本机路径和邮箱；脱敏版连它们一起去掉，图片、PDF 这类没法检查文字的文件不收。`cleaned` 按行看，也认写成文字的 JSON 里的 `\n` 和 `\"`；`assertSafe` 对最后要写的每个文件再查一遍，查出一处整份不导出，报错只说文件和种类。
- 没读出来、不敢收、要先构建才有的，都写进 `manifest.json` 的 `omitted` 和包里的 README。全程不联网、不调 AI，也不去试训练机。
- 入口是项目行「⋯」里的「导出项目归档」，IPC 是 `project:export`，只收列表里的项目，只写到系统保存框选的地方。
- 测试 `node --test desktop/test/project-export.test.js`，真窗口在 `desktop/test/project-shelf-e2e.js`。

**总管上下文的各层实时进度**　[main.js](../../../desktop/src/main.js) 的 `coordinatorTurn` 将轻量 `projectBrief(folder, requests, false, false, false).floors` 传入 [project-store.js](../../../desktop/src/project-store.js) 的 `buildRollingContext`，在有楼层步骤时追加「各楼层当前步骤与实时判断」段落及 `:::steps <标题> floor=<楼层id> request=<任务id>` 绑定提示（未传 `floors` 时输出不变）。测试见 [live-ai-progress.test.js](../../../desktop/test/live-ai-progress.test.js)。
