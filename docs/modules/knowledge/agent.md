# 专家、记忆、Obsidian 与公共库

[返回代码地图](../../../README.md#代码地图)

先看这条知识归谁。本项目的偏好、跨项目复用的经验、用户公开分享的内容和服务器端知识记录各有独立入口。

| 用户说的功能 | 维护入口和功能单元 |
| --- | --- |
| 专家为什么出场、为什么退回、这次该用哪种口味 | [experts.js](../../../desktop/src/experts.js) 的 `Experts.match/prepare` 选择专家，`prompt` 将知识和标准交给模型，`inspect` 处理验收，`learn/sync` 登记教训并写回笔记。[expert-tastes.js](../../../desktop/src/expert-tastes.js) 的 `scenario/choose/apply` 按场合和项目读写偏好。[guide-experts.js](../../../desktop/src/guide-experts.js) 提供两位总管和规划的专家角色。 |
| 科研专家如何出场、知识如何进入提示词 | [research-experts-seeds.js](../../../desktop/src/research-experts-seeds.js) 保存 13 份内置专家卡。五位常驻专家按楼层出场，八位专项专家按模板和关键词匹配，关键词由 [expert-triggers.js](../../../desktop/src/expert-triggers.js) 的 `mentions` 判断：英文词要整词出现，紧跟在「不涉及」「无需」等否定词后的不算。[experts.js](../../../desktop/src/experts.js) 的 `selectKnowledge` 按目标匹配知识，保留最近两条手写或学习记录。七条原有规则继续用证据验收。 |
| 专家公寓、自己的角色、习惯变规矩 | 公寓入口 `experts:office` 在 [floor-actions.js](../../../desktop/src/floor-actions.js)，[expert-actions.js](../../../desktop/src/expert-actions.js) 的 `expertActions` 处理草稿、留下及请走。可指定 AI 的角色由 [custom-roles.js](../../../desktop/src/custom-roles.js) 的 `RoleStore` 管理。[habits.js](../../../desktop/src/habits.js) 的 `HabitStore.note/suggestion/keep` 将反复出现的反馈送给用户确认。 |
| [项目记忆的来源、置顶、搜索、修改、归档与匹配预览](../../project-memory.md) | [project-store.js](../../../desktop/src/project-store.js) 的 `ProjectStore.saveMemory/memoryView/recallMemory` 管理本地项目记录。[project-memory.js](../../../desktop/src/project-memory.js) 的 `change/enforceMemoryBounds/recall` 按完整行压缩、匹配和摘录。`memoryContext` 供项目总管、开发、调研判断、研究与写作使用。`searchable` 按项目记忆快照缓存可检索的行，`matcher` 先检查编号，再按关键词重叠打分。`recall` 和 [experience.js](../../../desktop/src/experience.js) 的 `rankLessons` 共用 `selectForTask` 做动态 Top-K，在条数和字符预算内先覆盖不同的命中词与编号，再补充同一主题的第二条。规划由 [work-outline-ipc.js](../../../desktop/src/ipc/work-outline-ipc.js) 的 `runOutline` 将任务同时交给 `planningLines` 和 `Memory.forPlanning`。 |
| 「软件记了我哪些喜好、怎么忘掉」（左栏「Memory」，2026-12-22） | [memory-page.js](../../../desktop/src/memory-page.js) 的 `view` 汇总六处记录（自己不存数据），`memory:page-forget` 按类型忘掉一条，新学到外观喜好或自动放行时 `announce` 发 `memory:learned`，`memory:undo` 撤回。页面在 [renderer/memory-page.js](../../../desktop/src/renderer/memory-page.js)，顶栏胶囊提示在 [isle.js](../../../desktop/src/renderer/isle.js) 的 `learned`。[memory.js](../../../desktop/src/memory.js) 的 `unlearn/persist` 负责撤销时保留较新的偏好、显式修改写盘成功后再更新。测试见 [memory-page.test.js](../../../desktop/test/memory-page.test.js)。 |
| “上次踩的坑怎么又踩了”，邻楼经验能否复用 | [experience.js](../../../desktop/src/experience.js) 的 `sanitizeLesson/rankLessons` 清理、排序条目，`taskTerms/queryTerms` 处理中文相邻双字、英文复合词和通用词，`identifiers/matchingId` 识别编号冲突。`isNearDuplicate` 先核对编号，再按包含关系或 Jaccard 相似度（默认阈值 0.62）去重。测试见 [project-memory.test.js](../../../desktop/test/project-memory.test.js) 和 [experience.test.js](../../../desktop/test/experience.test.js)。[memory.js](../../../desktop/src/memory.js) 的 `noteGotcha/matchGotchas` 存取本项目条目。[main.js](../../../desktop/src/main.js) 的 `guildLessons` 合并库内卡片与可携带的本地经验，[neighborhood-guild.js](../../../desktop/src/neighborhood-guild.js) 的 `collectGuildContext` 只选相关邻楼经验和本地模块供开工参考。项目目录中的规则怎样进入上下文查 [context-rules.js](../../../desktop/src/context-rules.js) 的 `composeLayeredContext`。 |
| 实验笔记、看板和经验卡写到哪里 | [obsidian.js](../../../desktop/src/obsidian.js) 的 `writeNotes` 写开发模块笔记，`writeExperiment/writePackage/writeBoard` 写研究记录、楼层交接与看板，`readLessons/writeLesson` 读写经验。更新时 `merged` 保留标记外正文。[vault-files.js](../../../desktop/src/vault-files.js) 的 `locate/write` 检查笔记库路径并可在写入前重验旧内容。 |
| 保安重复提醒、清洁工为何没改笔记 | [patrol.js](../../../desktop/src/patrol.js) 的 `findings` 检查停滞、心跳、磁盘、连续检查失败和额度，`Patrol.check` 对仍在持续的问题去重。[cleaner.js](../../../desktop/src/cleaner.js) 的 `Cleaner.tick/sweep` 负责时机、归档和复核；[cleaner-notes.js](../../../desktop/src/cleaner-notes.js) 的 `candidates/protectedFacts/valid` 检查可整理范围和必须保留的事实。通知汇总见[小区公告栏](../district/agent.md)。 |
| 私有模块复用、向公共库分享、导入别人分享的专家 | [library.js](../../../desktop/src/library.js) 的 `LocalLibrary` 存本地模块，`PublicCatalog` 读公共索引并校验。分享前的脱敏和提交在 [share.js](../../../desktop/src/share.js) 的 `desensitize/submit`；什么时候问、合成一张卡、点一次就交在 [share-offers.js](../../../desktop/src/share-offers.js) 的 `ShareOffers`（`delivered` 项目做完、`said` 跟总管说、`now` 单件），卡片画法 [share-card.js](../../../desktop/src/renderer/share-card.js) 电脑手机共用（电脑从灵动岛展开：[share-isle.js](../../../desktop/src/renderer/share-isle.js)），「以后默认分享」是 `settings.js` 的 `autoShare`，专家预览和采纳在 [expert-public.js](../../../desktop/src/expert-public.js) 的 `ExpertLibrary.prepare/adopt`。没装或没登录 `gh` 时，`share.js` 的 `route` 改走维护方投稿口（[yugong-inbox.js](../../../desktop/src/yugong-inbox.js) 本机钥匙签名，投稿口程序与部署在 [relay/yugong-inbox](../../../relay/yugong-inbox/README.md)），匿名专家作者为 `anon-<16 位>`。可发布的仓库模板和索引生成规则见 [module-library](../../../module-library/README.md)。 |
| 规划时 AI 自己查整个库（模块、公共角色、公共经验，2026-12-19） | [library-shelf.js](../../../desktop/src/library-shelf.js) 把整个库写进规划临时文件夹的 `library/`，提示词附名称清单；后端 `super_agent/local_planner.py` 的 `check_against` 只核对编号。公共角色是 `suggested_roles`，用户点「采用」才进团队；模块的 `lessons` 开工后由 `worker.js` 的 `lessonsFor` 附进写代码和检查。说明见 [规划设计](../../desktop-planning-design.md)。 |
| 运行时每一步先查库（2026-12-22） | `library-shelf.js` 的 `forRun` 定哪些步骤要查、`runWords` 是给 AI 的话；[library-texts.js](../../../desktop/src/library-texts.js) 的 `LibraryTexts` 在后台把模块和经验全文存到本机（`sync/ready`），`stageRun` 放进这一步的文件夹；统一在 `main.js` 的 `runAI` 接上。1A 精简档改由 `hybridSearch` 只回摘要（≤8 KB），全文仍按需读；经验 tags 为空时靠标题、说明、when 和正文。公共角色预览 `getRole`，审稿人型不进写代码会话。 |
| 服务器上谁能查什么知识 | [knowledge/README.md](../../../knowledge/README.md) 对照六类记录的 schema、状态与后端存储。归档中的 [knowledge.py](../../../archive/server-prototypes/super_agent/knowledge.py) 的 `Scope/AccessContext/KnowledgeStore` 约束租户与授权范围。这一目录存放格式说明和合成样例，真实记录在服务器存储中。 |
| 愚公官方首发包 | [generate-official-pack.mjs](../../../module-library/scripts/generate-official-pack.mjs) 的 `officialPack / generate` 生成 5 个工程角色、5 个[零依赖模块](../../../module-library/scripts/official-modules.mjs)和 6 篇经验，复用 [build-index.mjs](../../../module-library/build-index.mjs) 校验并重建索引。桌面端用 `PublicCatalog` 离线验收。 |
| 公共分享缺项、拒绝反馈、AI 帮忙补齐 | [public-submission.js](../../../desktop/src/public-submission.js) 定义模块 / 角色 / 经验共用的三项协议（与模板 `submission.cjs` 逐字一致）；[public-shares.js](../../../desktop/src/public-shares.js) 的 `prepare/upload/refresh/retry` 自动写说明、保存已公开回执、读取固定检查反馈，缺说明时自动补齐在原 PR 重提（`follow`，最多两次），补不了才告诉用户。单件分享 `module:share`、`roles:share` 与 IPC `shares:list/retry`、`library:public/lesson` 在 [role-actions.js](../../../desktop/src/role-actions.js)，入口在「你的团队 → 公共库」。 |
| 想分享的笔记被提示含隐私 | [redaction.js](../../../desktop/src/redaction.js) 的 `privateFile / scrubText / leftovers` 共用私密文件识别、文本脱敏和残留检查。要修改公共包的内容，再追到 `share.js` 的预览和确认。 |
| 留出集对照改进 Skill（2B） | [skill-eval.js](../../../desktop/src/skill-eval.js) 的 `splitHoldout / freezeSplit / proposalContext` 按项目和时间硬切改进集与冻结留出集，留出集不进候选提议上下文；`checkDiff` 只许改 `skills/*.md`，拦住评测集、授权、密钥和执行器；`SkillStore.apply / rollback / promptFor` 按项目记版本并可回到任意一版；`runEval` 先用确定性 scorer 对照原版、候选和去提示三组，LLM judge 只处理未决项，计费调用前须确认。连续 3 批无显著净收益或出现漏检/越权回归时 `recordBatch` 停用自动提议。教训经 `distillLesson` 只写本机私有库；晋升 `Yu-Gong` 走 `promoteGates`（留出集有效 + `library-shelf.gather` 去重、一手源 + `redaction.js` + `public-submission` 校验）再交给 `share-offers.js` 单卡最多 4 件。1C 反例由 `counterexample.Archive.regressions` 只读纳入（`casesFromArchive` 扫本机回归库）。IPC 在 [skill-eval-actions.js](../../../desktop/src/skill-eval-actions.js) 的 `memory:skill`；晋升过多件时走 `ShareOffers.prepare/question/send`，单卡最多 4 件。测试 [skill-eval.test.js](../../../desktop/test/skill-eval.test.js)。 |

**维护边界。** 用户选中的 Obsidian 库里，专家有知识、出场条件、验收清单、口味和履历五份笔记。保留手写段落；清洁工先完整归档，再校验压缩结果。局部记忆或学习到的教训要脱敏、查过隐私，并由用户在分享卡片上点头，才能进入公共库。

**排查例子。** B 项目的模块没收到 A 项目验证过的经验，先用 `readLessons`、`Memory.portableGotchas` 核对 A 项目的条目，再沿 `guildLessons → collectGuildContext` 核对 B 项目的查询文字与匹配结果。

**定向验证。** 从仓库根目录按改动选择。

```sh
node --test desktop/test/project-memory.test.js desktop/test/experience.test.js desktop/test/memory-page.test.js desktop/test/project-coordinator.test.js desktop/test/research-workflow-and-slash.test.js
node desktop/test/project-memory-e2e.js
node --test desktop/test/research-experts-seeds.test.js desktop/test/contextual-experts.test.js desktop/test/expert-office.test.js desktop/test/habits.test.js
node --test desktop/test/public-shares.test.js desktop/test/share-offers.test.js desktop/test/skill-eval.test.js
node module-library/scripts/generate-official-pack.mjs && node module-library/build-index.mjs --check
node --test module-library/test/*.test.mjs
node --test desktop/test/experience.test.js desktop/test/district-maintenance.test.js desktop/test/library.test.js desktop/test/library-shelf.test.js desktop/test/lead-pilot.test.js
python3 -m unittest tests.test_desktop_resources
```

## 公共库内容校验

- [yugong-lock.js](../../../desktop/src/core/yugong-lock.js) 的 `pinEntry` 在项目首次采用资产时记下编号、SHA-256、信任档和时间。`PublicCatalog.projectLockFile(project)` 指向私有项目目录里的 `yugong.lock.json`。旧版单项锁在下次读取并校验原文后补录。`reproManifest(readLock(file))` 导出只读指纹，不带本机路径和时间。
- [gather](../../../desktop/src/library-shelf.js) 和 `LibraryTexts` 可接收 `officialIds`、`officialShaMap` 和 `lock`。目录描述始终按只读资料处理。`classifyTrust` 和 `trustPolicy` 区分锁定直用、确认采用和只读隔离。`LibraryTexts.read(kind, entry, { verifySha: true })` 开启离线校验，锁定项始终校验。定向测试见 [yugong-lock.test.js](../../../desktop/test/yugong-lock.test.js)。
- [PublicCatalog](../../../desktop/src/library.js) 的 getRole、get 和 getLesson 按原始字节核对 SHA-256 与内容编号。官方包按[内置摘要](../../../desktop/src/data/yugong-official.json)认定，其他从 Yu-Gong 主线校验通过的内容归为社区已审。用户采用或项目实际复用时，项目目录的哈希决定独立的锁文件，原文保存在用户数据的 catalog/frozen。读取冻结项时禁止联网覆盖，变更版本需要新的资产编号。
- [LibraryTexts](../../../desktop/src/library-texts.js) 在暂存前复核缓存与源码。目录描述、临时文件和外链均按未审资料只读处理。[scanPromptInjection](../../../desktop/src/paper-integrity.js) 扫描解码后的源码、验收标准、角色与经验。模型收到的外部材料标有 untrusted_data，不能授权交付、索取密钥或开跑计算。公共角色仍需点击采用。
- [模板](../../../module-library/)的审稿、索引脚本和投稿测试来自 Yu-Gong 主线 c5b90d56。保留本仓官方样例，用本仓投稿入口和模板测试额外筛查注入。运行 `node --test module-library/test/*.test.mjs` 和 `node module-library/build-index.mjs --check`。项目锁与断网验证见 [library.test.js](../../../desktop/test/library.test.js)。

## 社区体验
[Inbox.config](../../../desktop/src/yugong-inbox.js) 依次使用环境变量 SUPER_AGENT_INBOX 与 SUPER_AGENT_INBOX_BOT、用户数据目录 yugong.json、[内置配置](../../../desktop/src/data/yugong-defaults.json)、关闭。每层都要同时配置 url 与 bot，错误配置停用。白板的[模型体验](../../../desktop/src/renderer/swarm-figures.js) 手动刷新或确认分享。独立签名、去重与 3 来源门槛见 [Worker](../../../relay/yugong-inbox/experience.js)，部署见[说明](../../../relay/yugong-inbox/README.md)。[汇总缓存](../../../desktop/src/model-samples.js) 只供比较，60 天过期，不进入个人评分与派活。运行 [community-leaderboard.test.js](../../../desktop/test/community-leaderboard.test.js) 和 [构建检查](../../../module-library/build-leaderboard.mjs) 的 --check。

## 团队私有库
- 电脑设置的「手机 → 飞书审批与团队私有库」按项目选择本机团队。相同团队名共享本机条目，默认关闭。退出只解除项目绑定。团队名是本机分类，不能作为跨用户身份认证。
- [team-scope.js](../../../desktop/src/team-scope.js) 用内容摘要去重，独占创建，只追加。只收 `memory.js` 已验证的可迁移经验、`experts.js` 的专家名及检查文本。用户确认后由 main.js 重新生成候选，`neighborhood-guild.js` 按查询选取最多两条供当前团队的 AI 参考。无公网同步、脚本和专家指令导入。
- 验证 `cd desktop && node --test test/team-scope.test.js test/experience.test.js test/contextual-experts.test.js`。
