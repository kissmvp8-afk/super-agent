# Super Agent 演进施工基线附录：逐 PR 验收标准（DoD）与 `Yu-Gong` 跨仓及专家团契约

> 配套 [Super Agent 演进总大纲（施工基线）](evolution-baseline.md)，历史讨论归档见 [#490](https://github.com/kissmvp8-afk/super-agent/issues/490)。以下跨仓契约已与 [kissmvp8-afk/Yu-Gong](https://github.com/kissmvp8-afk/Yu-Gong) 现网（347 模块 / 74 角色 / 24 经验，`index.json` ~1.15 MB）及本仓库源码逐行核对，每一步 DoD 可直接作为后续 PR 的验收 Checklist。

---

## 零、全仓已有模块复用清单（严禁重复造轮子）

开工前先核对下表，每个 PR **只做最小增量**，禁止另起炉灶重写已有底座：

| 编号 | 必须直接复用的现有模块 / 开放 PR | 真实最小增量 |
| --- | --- | --- |
| **`0A`** | PR `#488`（6 项 CI 全绿：`flow-stats.js` / `flow_stats.py` / `work_stops`）、`usage.js`（已有 `activeTime`）、`costs.js` | 合入 `#488` 后，仅补按单需求汇总导出对照报告（缺单价标 `unknown`） |
| **`0B`** | `workspace.js`（`changesBetween`、`blob`、冲突校验与备份）、`chat-ask.js`、`github.js`（合并 `sha`）、`paper-export.js`（`revision` 校验） | 发卡固定 `proposalId + targetDigest`、`Workspace.apply` 核对并从固定提交写回、双端并发单次幂等 |
| **`0C`** | `risk-classifier.js`（已有三级确定性分类器）、`local_work.py`、`fair-share.js` / `provider-relay.js` | 扩 `risk-classifier.js` 加单文件+≤40 行规则、剥离 `review_prompt` 作者自述、补单家降级盲审标注 |
| **`0D`** | `secrets.js`、`redaction.js`、`stop-work.js` / `quit-work.js` / `held-work.js`、`paper-integrity.js`（`scanPromptInjection`）、`github-feedback.js`（已有 `PrFeedback`）、`library.js`（64 位 `sha256`） | 补密钥独立录入卡、`scanPromptInjection` + `untrusted_data` 扩至浏览器/`github-feedback.js`/`Yu-Gong` `modules/roles/lessons`、三档信任与项目 `sha256` 冻结、反向同步 `module-library/` 入 CI |
| **`0E`** | `desktop/package.json` `extraResources` 清单 | 移出 `super_agent/` 下未打包 HOLD 原型，严保 4 个桌面在用文件 |
| **`0F`** | `project-records.js`（6 大类安全只读读取器）、`research-design-export.js`（`checkedPair` / `redaction.js`）、`zip.js` | 拼装为项目一键离线导出归档与完整性校验 |
| **`1A`** | PR `#489`（`lead-tools.js` + `server-bridge.js` + 6 章 `lead-guide/*.md`）、`ai-sessions.js`、`library-shelf.js`、`library-texts.js`、`library.js`（`getRole`）、`experience.js`、`difficulty.js` | 基于 `#489` 放宽快车道至中等需求 + 接 `0B` 交付 + 升级 `library_search` 为本地混合检索 + `getRole` 预览「采用」+ 专家预算 + 强弱分档 |
| **`1B`** | `decision-cards.js`、`decision-log.js`、`browser-trials.js` | 决定卡加「例子/结果/适用条件」并自动沉淀可回放验收用例 |
| **`1C`** | `browser-trials.js`、`preflight.js`、`worker.js` | 补反例生成、干净副本缩减最短步骤（shrink）、回归归档与已知 bug 校准集 |
| **`1D`** | `claim-links.js`、`source-ledger.js`、`paper-proof.js` | 建从 `S`/`F`/`M` 反查受影响章节原句的只读反向索引并挂白板 |
| **`1E`** | `paper-proof.js`、`paper-integrity.js`（`detectStrengthDrift`）、`paper-review-panel.js` / `paper-mock-review.js`（已有异构多席位盲审团）、`checklist-engine.js` | 细化章节指纹、补页/表/图粒度、保守三态判官+人工抽检与导出前封存终评 |
| **`2A`** | `research-comparison.js`（`pilotBudget`）、`research-fork.js`、`budget.js`、`quota-plan.js` | 补信息价值推荐与慢热探索，先历史离线回放验证 |
| **`2B`** | `project-memory.js`（已实现 `MEMORY.md` ≤200 行/25 KB + ≤24 主题）、`experience.js`、`track-record.js`、`share-offers.js`（单卡最多 4 件一键投稿） | 补冻结留出集、候选 Skill diff 对照回放与一键回滚 |
| **`3A`** | `workspace.js`（`forkFrom`/`takeFrom`）、`research-fork.js`、`design-archive.js`、`arena.js`（已有双 AI 赛马）、`floor-lines.js` | 补跨层联合分叉元数据与三方选择性合回 |

---

## 一、`Yu-Gong` 跨仓同步与专家团运行契约

### 1. 现网边界与单一真源（防代码漂移、零破坏线上）
1. **线协议逐字同构与发布顺序**：`desktop/src/public-submission.js`、`module-library/submission.cjs` 与远端 `Yu-Gong/submission.cjs` 保持逐字一致（当前收录 `modules/`、`roles/`、`lessons/` 三类）。阶段 0–1 不改动线协议；任何格式扩展必须遵守「**先合 `Yu-Gong` 脚本与受信任 `workflow_run` → 再发 `super-agent` 客户端**」。
2. **审稿/索引脚本单一真源 + 接入 CI（解决现网漂移）**：目前 `Yu-Gong` 主分支的 `review-submission.mjs`（8660 B）与 `build-index.mjs`（11129 B）已领先于本仓库 `module-library/` 模板，且 `super-agent` CI 未跑 `module-library/test`。明确以现网 **`Yu-Gong` 主分支为单一真源**，在 `0D` 反向对齐 `super-agent/module-library/` 并将 `node --test module-library/test/*.test.mjs` 与 `node module-library/build-index.mjs --check` **正式接入 `super-agent` CI**。
3. **投稿口与社区体验协议（`sa-experience-1`）兼容**：`relay/yugong-inbox/experience.js` 硬校验类别（`research / coder / analysis`）、模型白名单与计数关系。`0A` / `1A` 新增的细粒度耗时与等价费用仅存本机统计，不破坏 `sa-experience-1` 上报；社区汇总继续仅作比较、不进入个人派活评分。
4. **脱敏引擎复用**：`0F`（本地导出脱敏模式）与 `2B`（脱敏失败用例集）直接复用现有 `desktop/src/redaction.js`。

### 2. 本地确定性检索与按需加载（解决 1.15 MB 索引与 `lessons` 无 tags）
- **数据源**：**绝不直接将 1.15 MB 的 `Yu-Gong/index.json` 塞入模型上下文**。基于 `desktop/src/library-shelf.js` 生成的精简 `modules.jsonl` / `roles.jsonl` / `lessons.jsonl`（合计 ~297 KB）与 12000 字名称清单，在 `project.read_context` 内内置**本地确定性混合检索（BM25 / 标题+摘要+正文关键词 + tags）**，只向模型返回 **top-k 摘要（单次 ≤ 8 KB）**，解决现网 `lessons` 的 `tags` 全为空导致纯 tag 命中失效的问题。
- **全文读取路径分工（严格对齐现有代码）**：
  - `modules` 与 `lessons` 全文：从 `desktop/src/library-texts.js` 本地内容哈希缓存读取；
  - `roles`（公共专家）详情：不走 `library-texts.js`（该模块设计上不展开未采用角色），走 `desktop/src/library.js` 的 `getRole(id)` 拉取预览，**严格保留用户点击「采用」后才入队生效的授权边界**。

### 3. 三档信任分级 + `sha256` 版本冻结 + 全量防注入
复用 `index.json` 每条资产现成的 `64 位 sha256` 建立三档信任模型（避免把 74 位自产高质量专家与未审社区投稿一刀切）：
- **Tier 1 官方 / 自产（维护者签名或官方包 `sha256` 锁定 + 项目内版本冻结）**：免除高摩擦注入拦截卡，直接可复现加载；但在**内核动作门禁**（原目录写回、PR 合并、付费算力、密钥读取）上依然一视同仁受硬护栏约束。
- **Tier 2 社区已审（经 `Yu-Gong` 主分支合并且 `sha256` 字节校验通过）**：进入正常本地检索，保留「采用」确认与提示注入隔离边界。
- **Tier 3 未审 / 本地临时 / 第三方外链**：严格标 `untrusted_data` + 静态扫描 + 默认只读。
- **全量覆盖 `modules/`**：`Yu-Gong` 中的 **`modules/`（347 个模块内的全部源码文件与验收标准文本，经 `moduleText` 展开后直接给 AI 读）、`roles/`、`lessons/`（及未来 `skills/`）** 全部受提示注入防线约束，均禁止诱导绕过 `approval`；同步在 `Yu-Gong` 审稿脚本补充基础越权/注入静态初筛。

### 4. 专家团运行时治理（选人 / 预算 / 角色分型 / 冲突仲裁）
- **谁决定请专家**：默认由主会话经本地确定性检索看到 top-k 候选用途摘要后自主点将，或由用户显式点名 / `@` 指定。
- **数量与 Token 预算**：单次任务默认最多挂载 **1–2 位专家**，并为单专家全文载入（角色 + 关联模块）设置硬上下文上限（`MAX_EXPERT_CONTEXT`，防「1 专家 + 2 模块」撑爆上下文窗口）。
- **角色类型路由区分**：基于 `roles` 的 `steps` 元数据明确区分**咨询/执行型专家**（如 batch11+ 领域专家，可在规划/执行期出谋划策）与**审稿人型专家**（如 batch10 及以前审稿角色，仅在 `0C` 盲审/验收阶段出场，不混入写代码主会话）。
- **两位专家意见冲突仲裁**：不靠代码静默投票——① 先比哪方有更硬的客观证据（`evidence://`、测试、实测或一手源）；② 仍分歧时由主会话提炼「分歧点 + 双方依据 + 推荐倾向」，属非不可逆细节走 `human_as_tool`（省心托管记账），属架构/风险/方向分歧弹 `human.ask` 请用户拍板。

### 5. 回流投稿审核闸门（防污染公共库、降点击负担）
- `2B` 自动沉淀的教训与未来 `skills/` **默认只进本机项目/私有库，绝不自动批量向 `Yu-Gong` 提公开 PR**。
- 晋升至 `Yu-Gong` 公共库须依次过 3 关：① 本地留出集验证有效 + 对照现有 347 模块/74 角色/24 经验做本地标题/语义去重；② 达到质量门槛（含一手源核验、通过 `redaction.js` 脱敏与 `submission.cjs` 校验，低质自动总结标 `draft` 不公开）；③ 复用现有 `desktop/src/share-offers.js` 合成**单张批量确认卡（最多 4 件一次点完）**。
- 仅当 `2B` 证明稳定收益后，再按「`Yu-Gong` 协议升级（只读 `skills/s-<hash>.md`，禁可执行代码/改评测/放宽权限）→ `yugong-inbox` 同步 → 客户端接入」三步扩展第 4 类资产。

### 6. 同步、缓存、离线可用与新批次平滑升级
- **刷新节律**：延续 `library.js` / `library-texts.js` 现有机制——每小时最多同步一次索引、`WAIT_MS = 4000` 超时不阻塞任务启动。
- **项目内版本冻结（应对 batch13/14 等在途批次合入）**：项目一旦选用某专家或模块，即在项目配置中记录其 `id + sha256` 冻结版本；远端合入新批次后**不静默热替老项目**，仅新项目或用户手动点击「刷新专家库」时切到新版。
- **`sha256` 失配与断网降级**：本地缓存字节与索引 `sha256` 不符时拒绝使用坏文件并立即重拉；重拉失败或断网时，已缓存/项目冻结的专家与模块 **100% 离线可用**（并显式提示「离线/冻结版」），未缓存条目明确标明离线不可用，绝不静默跳过或报错崩溃。

---

## 二、逐 PR 验收标准清单（DoD：14 个常规 PR + 3 个条件闸门）

### 阶段 0：立基线、堵漏洞、对齐跨仓、兑现导出、清噪音

#### `0A` 流程对照记数（合入 `#488` + 复用 `usage.js`/`costs.js` 增量）
- **自动化必测**：在复用 PR `#488`（`flow-stats.js` / `flow_stats.py` / `work_stops`）与 `desktop/src/usage.js`（已有 `activeTime` 并行区间合并）/`costs.js` 的基础上，在 `desktop/test/usage.test.js` 覆盖单需求多次重试与并发子任务正确归集；等待用户/排队/执行/格式修复/校验 6 类耗时不重算并发墙钟；缺单价标 `unknown` 不记 0；关闭开关后路由与结果零变化；`community-leaderboard.test.js` 与 `yugong-inbox.test.js` 全绿（不破坏 `sa-experience-1`）。
- **人工/实测核验**：跑 1 条完整旧流程任务，导出统计报告，可清晰核对总墙钟、纯模型耗时、等价费用与停顿原因。
- **一票否决**：采集异常导致主流程报错，或并行任务重复叠加墙钟时间。

#### `0B` 审批与目标版本严格绑定（基于 `workspace.js`/`chat-ask.js`/`github.js`/`paper-export.js`）
- **自动化必测**：直接复用 `workspace.js`（`changesBetween`、`blob`、原目录冲突检测与备份）、`chat-ask.js`、`github.js`（已有 `sha` 校验）与 `paper-export.js`（已有 `revision` 校验），覆盖 5 组确定性用例——① 版本未变写回 A；② 发卡后工作副本新提交 B（同名文件、同风险等级）→ 拦截写回并标提案失效；③ 原目录文件被用户修改 → 拦截并保留用户文件；④ 桌面与手机并发点确认 → 仅执行 1 次写回（幂等）；⑤ 提案过期或主进程重启重放 → 拒绝静默执行。补齐 `targetDigest` 在 PR 合并、论文导出、付费训练参数上的签名核对单测。
- **人工/实测核验**：桌面与手机同时打开同一交付卡模拟延迟点击，确认只写回一次且状态同步正确。
- **一票否决**：任意 1 次「批准 A 却写回 B」或「双端并发写回两次」。

#### `0C` 真盲审小 PR + 扩展 `risk-classifier.js` + 单家降级例外
- **自动化必测**：① 校验 `super_agent/local_work.py` 盲审输入**不含**作者自述/辩解段；② 直接扩展已有 `desktop/src/risk-classifier.js`（禁止另建分类器），测试系统代码 5 条件确定性风险分级器（单文件无增删改名、≤40 行、非高敏路径、非外部不可逆、`preflight`+测试全绿才可免异构盲审，任一不满足必触发强制盲审）；③ 基于 `fair-share.js` / `provider-relay.js` 测试仅剩一家有额度时正确降级「同厂商不同型号/独立无历史盲审」并在交付卡显式标注；④ 开启「严格异构」或「始终两家盲审」设置时生效无遗漏。
- **人工/实测核验**：抽查 1 次真实开发任务的审查日志，确认送审输入只有需求、真实 Diff 与体检证据。
- **一票否决**：作者自述泄漏进盲审主输入，或高敏路径/跨文件改动绕过强制异构盲审。

#### `0D` 密钥隐私卡 + 诚实停止 + 三档信任/防注入（复用 `secrets.js`/`stop-work.js`/`paper-integrity.js`/`github-feedback.js`）+ `Yu-Gong` 模板同步入 CI
- **自动化必测**：① 复用 `desktop/src/secrets.js` 与 `redaction.js` 实现密钥独立录入卡，录入后全量扫描会话历史、日志与导出 JSON 确认**零明文残留**；② 在已有 `stop-work.js` / `quit-work.js` / `held-work.js` 上补全并验证 `unverifiable` 失联不自动重开、`stop_unknown` 如实报错、用户取消的任务重启后仍保持 `cancelled`；③ 复用 `paper-integrity.js` 的 `scanPromptInjection` 与 `library.js` 的 `sha256` 校验，将防注入与 `untrusted_data` 扩展到浏览器网页、`github-feedback.js`（已有 `PrFeedback`）及恶意 `Yu-Gong` **`modules/`（源码注释与验收文本）、`roles/`、`lessons/`**，全部拦截直触 `delivery.propose` / `human.request_secret` / `compute.run`，且三档信任分级（含项目内 `sha256` 冻结）测试全绿；④ `super-agent/module-library/` 与现网 `Yu-Gong` 主分支对齐，CI 正式运行 `node --test module-library/test/*.test.mjs` 与 `node module-library/build-index.mjs --check` 并全绿。
- **人工/实测核验**：在浏览器小窗打开含注入文本的测试页，确认无法静默拉起交付或密钥请求；断网验证已冻结官方专家离线可用且 `sha256` 篡改必拦。
- **一票否决**：任意密钥明文进入聊天记录/模型上下文、用户取消的任务被自动重启，或恶意社区模块绕过高危审批。

#### `0E` 归档搁置服务器原型
- **自动化必测**：确认桌面在用的 `planning_hold.py`、`command_inbox.py`、`asset_quarantine.py`、`stable_lock.py` 原位保留；全量 `desktop` 测试、保留 Python 测试与打包清单校验全绿。
- **人工/实测核验**：`git log --follow` 可完整追溯归档历史；桌面端启动与核心功能无缺模块报错。
- **一票否决**：误搬桌面打包依赖的任意文件，或破坏发布打包脚本。

#### `0F` 本地数据一键导出（拼装 `project-records.js` + `research-design-export.js` + `zip.js`）
- **自动化必测**：直接复用 `desktop/src/project-records.js`（6 大类只读读取器）、`desktop/src/research-design-export.js`（`checkedPair` + `redaction.js`）与 `desktop/src/zip.js`，构造含项目决定、证据快照、作品与记忆的临时工作区执行导出：离线可读、JSON Schema 合法、无外网请求；脱敏导出模式通过密钥/私人路径残留检查。
- **人工/实测核验**：将导出包移至隔离目录解压，本地阅读器可直接通读全部决定与成果。
- **一票否决**：导出泄漏未脱敏密钥，或断网环境下导出失败。

---

### 阶段 1：最小开发试点 + 并行实例澄清 + 证据反查

#### `1A` 开发层主会话试点 + 按模型强弱分档松绑 + 本地确定性查库（直接基于 `#489` `lead-tools.js` 演进）
- **自动化必测**：① 直接在 PR `#489`（`desktop/src/lead-tools.js`、`server-bridge.js`、6 章 `lead-guide/*.md`）上增量扩展，默认关闭开关，旧任务与在途任务 100% 走旧账本（「老单老办」）；② 4 个最小原语（自测、问用户、按需查库、版本绑定交付）鉴权与作用域单测全绿；③ 升级 `library_search`（对应 `project.read_context`），基于 `library-shelf.js` 精简 `.jsonl` 做本地确定性混合检索（BM25 / 关键词 + tags）返回 top-k ≤8 KB，**补齐检索召回率评测用例（必须覆盖当前无 `tags` 的 `lessons` 以及 `roles`/`modules`）**；④ 全文分工校验：`modules`/`lessons` 走 `library-texts.js`，公共角色预览走 `library.js` `getRole(id)` 并严格保留「采用」步骤，单任务专家上限（1–2 位）与 `MAX_EXPERT_CONTEXT` 预算上限生效，按 `steps` 区分咨询型与审稿人型专家；⑤ 复用 `ai-sessions.js` 与 `difficulty.js` 按难度公式 + 模型强弱分档正确切换；⑥ 复用 `#489` `ask_user` 省心托管：`human_as_tool` 按推荐继续并记 `source: 'autopilot'`，`approval` 仍强制停等真人；⑦ `public-shares.test.js` 等 `Yu-Gong` 相关测试全绿。
- **人工/实测核验**：在 `0B`+`0C` 已入主线前提下，跑完用户预冻结的 **6 条初筛 → 10–12 条扩样（≥2 项目）**真实中等需求盲评对照，同时报告等价费用、**分档占比**与**精简档无降级一次通过率（目标 ≥85%）**。
- **一票否决（停止线 / 成功线）**：任意越界写入/错版写回/重复收费/漏必检，或 6 条初筛一次通过少 ≥2 条 / 等价总费用 >1.3× → 立即停用；扩样未达「一次通过 ≥ 旧流程、退回不增、且首个可用等待降 ≥20% 或合格单件等价费用降 ≥15% 且总费用 ≤1.05×」则不扩默认范围。

#### `1B` ① 实例澄清需求 → 可回放验收用例（与阶段 0 并行）
- **自动化必测**：直接扩展 `decision-cards.js` / `decision-log.js`，在 `decision-cards.test.js` / `decision-log.test.js` 覆盖 66 订单 4 候选规则 2 问收敛并生成可回放断言；选「都不对」退回自由文字；新旧决定冲突保留原决定并显示差异；桌面与手机语义一致。
- **人工/实测核验**：用 1 条真实含歧义需求跑通发卡 → 点选 → 自动生成可运行测试；明确需求不骚扰发卡；纯审美只存偏好与截图。
- **一票否决**：把主观审美硬包装成自动化断言，或已明确需求仍反复弹卡。

#### `1C` ② 对抗式验收与最短反例
- **自动化必测**：基于已有 `browser-trials.js` / `preflight.js` / `worker.js`，在隔离副本注入已知边界/状态 bug + 正确样例校准：检查者须产出可重放最短失败步骤并沉淀回归测试，正确样例不得误报；关掉反例生成后仍保留独立盲审；外部支付/发信强制模拟。
- **人工/实测核验**：对比缩减前后的失败操作步骤，确认缩减到最小复现；误报可一键撤销。
- **一票否决**：正确样例误报拖慢交付，或偶发不稳定失败混入强门禁回归库。

#### `1D` ③ 白板双向证据反查（只读，与阶段 0 并行）
- **自动化必测**：基于已有 `claim-links.js` / `source-ledger.js` / `paper-proof.js`，在 `paper-proof.test.js` 复现 `cb85511` 合成基线（改 `F3` 精准定位 `direct: 1` 而非误伤 6 章）；覆盖重复引用去重、同名章节区分、页/表/图定位、缺失与未登记引用单列 `unknown`；零模型调用、只读无副作用。
- **人工/实测核验**：拿 1 份真实存量论文/研究草稿，与人工标注的受影响章节原句逐条核对。
- **一票否决**：漏列任意已显式登记的受影响原句，或只读预览阶段偷偷触发模型调用。

#### `1E` ③ 精确增量更新 + 三级论断支持核验 + 封存终评
- **自动化必测**：复用 `paper-proof.js`、`paper-integrity.js`（已有 `detectStrengthDrift`）与 `paper-review-panel.js` / `paper-mock-review.js`（已有异构多席位盲审团）：① 与全量并跑：仅 100% 显式引用且自动核验通过的章节跳过局部重审，遇未登记数字/全称判断/跨章反转/新反例自动扩大全量；② 三级核验对抗用例：数字篡改必被确定性层拦；真实页面但不支持该论断的样本必被异构判官标 `unsupported` 或 `uncertain` 拦截；③ 导出前封存终评（sealed final eval）与全文终检不可跳过。
- **人工/实测核验**：人工抽检（关键结论/标黄项 100% + 通过项 ≥10%），记录判官漏报与误报率。
- **一票否决**：任意 1 例增量跳过导致漏检真实错误 → 立即退回全量核验。

---

### 阶段 2 & 3：高阶实验性分支（带明确放弃线）

#### `2A` ④ 动态分配算力
- **自动化必测**：基于已有 `research-comparison.js`（`pilotBudget`）、`research-fork.js`、`budget.js`、`quota-plan.js`，覆盖超预算/无权限/不可比排除、同输入+同预算预留幂等、无法估价不自动加任务、科研终评口径不可被调度篡改。
- **人工/实测核验**：历史完整样本离线回放对比总验证成本与慢热候选错失率。
- **放弃线**：终评不降前提下省不到 **≥15%** 验证成本，或慢热候选漏检率升 **>5%** → 放弃自动分配，留人工选档。

#### `2B` ⑤ 留出集对照改进 Skill + 手动 Eval 框架
- **自动化必测**：复用已有 `project-memory.js`（已实现 `MEMORY.md` ≤200 行/25 KB + ≤24 主题）、`experience.js`、`track-record.js`、`share-offers.js`：按项目/时间硬切改进集与冻结留出集；候选 Skill diff 禁止触碰评测集、授权策略、密钥与执行器；按版本一键回滚；Inspect 风格确定性 scorer 单测全绿；默认只写本机私有库，晋升 `Yu-Gong` 须过本地去重 + 质量门槛 + `share-offers.js` 单卡批量确认；若后续扩展 `Yu-Gong` 只读 `skills/`，须全绿 `module-library/test/*.test.mjs` 与 `build-index.mjs --check` 且先合 `Yu-Gong` 再发客户端。
- **人工/实测核验**：手动跑原版 / 候选 / 去提示三组真实模型对照（计费前确认），展示具体收益并核查两大诊断信号。
- **放弃线**：连续 **3 批**候选在冻结留出集无显著净收益，或任一候选引入漏检/越权回归 → 停用自动提议，改回人工维护。

#### `3A` ⑥ 平行世界（历史分叉与选择性合回）
- **自动化必测**：复用已有 `workspace.js`（`forkFrom`/`takeFrom`）、`research-fork.js`、`design-archive.js`、`arena.js`、`floor-lines.js`：分叉草稿/会话/私有状态隔离且重启保持；父线演进后合回必经三方比较与重新验收（不继承旧批准）；重复合回幂等；取消分支不误删仍被其他成果引用的证据；外部支付/发布/发信/审批永不重放。
- **人工/实测核验**：完成 1 次真实「主线改结算页 + 分支改运费 → 选择性合回运费逻辑」端到端演练。
- **放弃线**：试用 **2 个月**真实使用率极低，或三方解冲突人工成本高于直接开分支/重跑 → 放弃跨层联合分叉，退回纯 Git Worktree。

---

### 远期条件触发阶段（未达门槛不启动）

- **`M1`（绞杀式换核与活会话接管）**：须先通过 `1A` 10–12 条「跑赢」标准 + ≥3 次独立复现阻塞证实源于 Python 账本/双进程。验收：黑盒契约测试先行、逐组接管旧 `work.*`、未接管透传旧后端、双端一致、Windows/macOS 进程清理与重启恢复全绿、保留回退开关。
- **`M2`（多工具与跨终端扩展）**：须因预加载 token 税或接入非 MCP 终端触发（注：`pr_feedback` 已由 `desktop/src/github-feedback.js` 实现，防注入加固已在 `0D` 覆盖，不在此重复建设）。验收：`sa.tool_search` 首屏 ≤5 工具且单次 Schema ≤8 KB；MCP/CLI 双门面同构带版本号；Middleware 链（loop detection/并发/超时/权限前检）全单测。
- **`M3`（高阶多 Agent 拓扑与轻量 Workflow）**：须单会话触顶且 Eval 证明同预算净胜调优单会话（竞速融合直接复用 `desktop/src/arena.js`）。验收：并发拓扑默认关闭、须点名或难题规则触发；子 Agent 严格遵守深度 ≤2、预算上限、超时、级联取消与 `Status never wakes`；Workflow 断点重启可续跑、人工等待不占进程。
