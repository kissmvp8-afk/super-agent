# #490 实施与验证计划

[返回总体规划](studio-roadmap.md) · 以下是建议的开发顺序。编号用于讨论依赖关系，不代表已创建的工单。每项都可以单独评审、关闭或推迟。

## 第一批合入什么

| 批次 | 建议拆分的 PR | 前置条件 | 验收与撤回 |
| --- | --- | --- | --- |
| 0A | 对照记录。区分等待用户、模型执行、排队、格式修复、校验和重试。沿用 [usage.js](../desktop/src/usage.js)，核对 [#488](https://github.com/kissmvp8-afk/super-agent/pull/488) 的覆盖范围。 | 无 | 同一需求的重试和子任务归到一起，不能重算并发墙钟时间。删去采集开关不改变路由。 |
| 0B | [交付版本绑定](https://github.com/kissmvp8-afk/super-agent/issues/490#issuecomment-8158129358)。先本地写回，再扩展至合并和付费训练。 | 无 | 分级、复核和批准同一版。过期、双端同时确认、目标变化和重启均有测试。异常时停止交付。 |
| 1A | 主会话试点。在已有项目中选取范围清楚、可本地验证的中等改动。对接 [#489](https://github.com/kissmvp8-afk/super-agent/pull/489) 可用的自测和提问能力。 | 0A，真实写回前须有 0B | 可关闭试点，保留未完成任务的旧账本。接入端权限不足、用户明确要大纲或无法隔离时走现有路线。 |
| 1B | ① 从实例生成验收用例。先做计算规则和表单校验，后接交互预览。 | 1A | 同一用户选择在桌面、手机和测试中含义一致。无法表达的例外退回自由文字澄清。 |
| 1C | ② 独立生成反例、缩短操作、回放与归档。 | 可先用手工用例，与 1B 并行 | 能重现的错误才进入回归库，误报可撤销。关掉反例生成后仍保留独立复核。 |
| 1D | ③ 白板双向追溯。选一个 S 文献编号或 F 实测编号，列出涉及的章节和原句。 | 无，可与 0A 并行 | 和人工标注比对，重复引用去重、同名章节分开、缺失和未知单列。只读，不触发模型。 |
| 1E | ③ 自动核验通过且依赖明确的章节试用局部更新。 | 1D，先与全量核验并跑 | 与全量结果一致，能跳过无关复核才启用。发现漏检立即恢复全量，保留旧版签核记录。 |
| 2A | ④ 为下一次验证推荐预算，先离线，再由人确认试用。 | 0A、0B，有可回看完整结果的候选 | 同预算对照，不牺牲终评质量。未能估价时不自动加开任务。 |
| 2B | ⑤ 从失败用例提出 Skill 修订，展示新旧版本的独立回放结果。 | 0A、1C，冻结留出集 | 可按项目切回上版，禁止候选改评测、授权和执行器。 |
| 3A | ⑥ 从一个决定派生两个版本，先比较，再挑选成果合回。 | 0B、1B、1D，沿用预算上限 | 父版本继续变化时重新比较，重启后分支隔离，取消可回收。无须等待自动预算或 Skill 优化。 |

0A 和 1A 依赖的是记录与工具的行为。若相关 PR 变更或未合入，先核实缺口，避免另起一套接口。优先让一条真实需求跑通，再扩大工具数量和适用范围。

## 六个试点分别怎样做

### ① 从一句话到一组可回放的选择

在[决定卡](../desktop/src/decision-cards.js)上增加可选的「例子、结果、适用条件」。候选解释由 AI 提出，应用只接受有限的规则或预览动作。先查现有规则和测试，删除明显矛盾的候选。在剩余例子里优先选能把候选分得最均匀的一笔。选择只约束当前范围，冲突时保留原决定并显示差异。

**最小演示**。商品金额取 95 至 105 的整数，券额取 0 至 5 的整数，共 66 个输入。四个候选是券前或券后，分别搭配 ≥100 或 >100。先问 100 元不用券的订单，再按[场景](studio-roadmap.md)选择第二笔。枚举四条回答路径，每条恰好剩一条规则。留一笔 102 元减 3 元的订单检查券前与券后逻辑。两问只适用于这个候选集，不能给所有需求设两问上限。

### ② 让检查者交回最短失败步骤

从[浏览器试用](../desktop/src/browser-trials.js)、[本地体检](../desktop/src/preflight.js)和[独立副本](../desktop/src/worker.js)接入。先隐藏作者自评，给检查者目标、固定版本、可观测结果和允许的操作。每次从干净副本重放，逐段去掉不影响失败的步骤。保存输入、预期、实际、版本与最小复现。对旧版也失败的用例标明历史问题。外部支付、发信等操作只允许模拟。

**校准**。在隔离样例中把 ≥ 改为 >，再去掉撤券后的重算。检查者应分别发现边界错误和状态错误，原始正确样例不能被误判。用可复现错误检出率、正确样例误报率和新增耗时比较两条路线。偶发失败单列，不能用增加检查次数冒充质量提升。

### ③ 从证据反查影响，再决定重做什么

[claim-links.js](../desktop/src/claim-links.js) 已按核验分句提取显式引用。[paper-proof.js](../desktop/src/paper-proof.js) 的章节指纹包含整份事实、原文和协议记录。[paper-work.js](../desktop/src/paper-work.js) 恢复时还会结合作者、独立复核者、签核和当前章节位置决定是否调用模型。必须分开记录指纹变化、实际复核和正文重写。

**可复验的旧版基线**。在仓库根目录运行 `node`（24 或更高版本），粘贴以下代码。它使用合成数据，不读取个人文稿。

```js
const { assess } = require('./desktop/src/paper-proof');
const { claimLinks } = require('./desktop/src/claim-links');
const facts = Object.fromEntries(Array.from({ length: 6 }, (_, i) => ['F' + (i + 1), (11 + i) + ' ms']));
function evaluate(facts) {
  const evidence = { facts, texts: {}, registers: [] };
  const sections = ['引言', '方法', '实验', '分析', '讨论', '结论'].map((title, i) => {
    const c = { title, body: '运行时间为 {{F' + (i + 1) + '}}。' };
    return { ...c, proof: assess(c, evidence) };
  });
  return { sections, evidence };
}
const before = evaluate(facts);
const after = evaluate({ ...facts, F3: '21 ms' });
const direct = claimLinks(before).filter(c => c.links.some(link => link.id === 'F3'));
const changed = after.sections.filter((c, i) => c.proof.identity !== before.sections[i].proof.identity);
console.log({ direct: direct.length, changed: changed.length });
```

在 `cb85511` 上得到 `{ direct: 1, changed: 6 }`。此例的目标是只改变第 3 章的绑定，并在真实恢复流程中验证它仍经独立复核。不能把指纹差异直接换算为节省的调用次数。

**保守边界**。核对正文、标题、图注、论证图、来源版本、实测值与单位。更换来源但原文相同也要识别。全称判断、新反例、未绑定论断、旧版签核和全局协议变化保留完整核查。全文安全扫描和最终导出校验始终执行。反向索引不能替代[论文导出](../desktop/src/paper.js)的独立检查。

### ④ 先排下一次验证，再选择谁来做

[短程筛选](../desktop/src/research-comparison.js)和[候选分叉](../desktop/src/research-fork.js)提供现成对照。先排除超预算、不具备权限和不可比的候选。对剩余方案列出补测成本、可能推翻的决定、还缺的证据和停止条件。优先做便宜且能区分方案的验证，预留一小部分经用户同意的探索预算。相同输入和同一预算只能预留一次。

**构造一个慢热候选**。最大化得分时 A 短程 80，两个完整种子 82、84。B 短程 79，假设完整种子为 86、88。现有 `needsConfirmation` 在该条件下不继续 B，补全模拟数据后 `ranking` 选 B。这只能说明可能漏掉后发优势。要估计发生频率，必须在有完整结果的历史样本或预先抽取的审计样本中回放，不能只看晋级者。终评固定数据、指标、种子和训练量，报告预算、错失最佳候选的次数与最终分差。

### ⑤ 让一次返工改善下一次工作

从[经验库](../desktop/src/experience.js)和[历史表现](../desktop/src/track-record.js)收集已脱敏的失败类型。以「移动端布局反复返工」为例，先加可验证的窄屏样例，再建议给开发 Skill 补一行检查提示。按项目或时间拆分用于改进的样例和独立验收样例，避免同一任务的改写版跨组泄漏。候选只能看改进集。

**采用条件**。固定模型、预算、工具与输入快照，比较原版、候选和去掉该提示的结果。只有通过留出任务、未增加越权或漏检且能指出具体收益时才建议启用。材料留在本机，真实模型回放计费前单独确认。遇到退化，按版本回滚并保留失败样例。

### ⑥ 在另一条时间线上试做

用[工作副本](../desktop/src/workspace.js)、[实验分叉](../desktop/src/research-fork.js)和[设计版本墙](../desktop/src/design-archive.js)做一次小范围分叉。记录父版本、分歧决定、引用的证据快照和分支预算。冻结的输入可按版本共享，草稿、会话和私有状态分开。接入端不能复制上下文时，用明确的交接摘要开新会话。

**合回演练**。主线继续改结算页，分支改券后包邮。用户只选中分支的运费逻辑。对共同基线做三方比较，列出依赖的用例与文案，处理冲突后在新副本重新验收，再生成新的交付提案。旧批准不继承。按用户选择保留或归档另一分支，仍被成果引用的证据不能随分支删除。

## 如何决定是否扩大试点

1. **先固定验收，再跑模型**。开发层先选六条真实需求，覆盖规则边界、交互状态、窄屏、跨文件修改、既有缺陷和途中改口。使用相同项目快照、模型版本、额度和检查标准，交替安排新旧路线先后，盲评结果。六条只适合发现明显差异，不能宣称普遍提效。
2. **同时算质量、等待和成本**。记录一次验收通过数、交付后退回数、人工介入次数、首个可用结果的等待中位数，以及含失败和重试的总费用除以合格交付数。零合格报失败，缺失价格标未知，另报模型调用、用量和计费覆盖率。沿用[协作对照口径](agent-collaboration.md)。
3. **先定停止线**。建议沿用 [#490 讨论中的初筛标准](https://github.com/kissmvp8-afk/super-agent/issues/490#issuecomment-8157852389)。若首次通过少两条及以上，或可比总用量超过旧路线的 1.3 倍，暂停扩围。任何越权、重复收费、错版写回或跳过必要复核立即停用相关路径。没有触发停止线也不代表试点成功。
4. **扩大前复测**。首批质量不降且至少一项核心指标改善，才进入更多项目的重复对照。完整保留超时、失败和反例。若独立复现多次阻塞、证明根因是现有账本或进程边界且局部修复无效，再讨论迁移。否则保留现有实现。

### 外部项目与可借鉴的机制

| 试点 | 一手材料 | 具体借鉴 |
| --- | --- | --- |
| 会话与评测 | [Orca](https://github.com/stablyai/orca/blob/3d5e355f/src/cli/skills/guides/orchestration.md)、[T3 Code 接入层](https://github.com/pingdotgg/t3code/blob/bb6439df/docs/internals/03_providers.md)、[T3 Code 评测](https://github.com/pingdotgg/t3code/blob/bb6439df/evals/README.md) | 异步回信、声明接入能力、用真实模型验证工具选择 |
| 交付 | [GitHub CLI](https://github.com/cli/cli/blob/19a8e684264c8e5c7e89949c0363c4b9b86fbf06/pkg/cmd/pr/merge/merge.go#L184)、[Terraform](https://github.com/hashicorp/terraform/blob/ff79b3b490ca06ec4acc0003212f46a0e89c9008/internal/backend/local/backend_local.go#L324-L340) | 预期提交匹配、拒绝过期计划 |
| ①② | [Playwright](https://github.com/microsoft/playwright/blob/854ed017757ddb4c8f064fbc8360e1f6e2c8921e/docs/src/codegen.md#L22-L35)、[Hypothesis](https://github.com/HypothesisWorks/hypothesis/blob/9e779bb67ffb27380b603308a40ef623015f1956/hypothesis/src/hypothesis/internal/conjecture/shrinker.py#L300-L323)、[Stryker](https://github.com/stryker-mutator/stryker-js/blob/a24f4b4f2a5311f97a1dfde6c30b02952fcdc2a7/packages/core/src/mutants/mutant-test-planner.ts#L79-L105) | 操作生成测试、缩小反例、校准测试检出能力 |
| ③⑥ | [marimo](https://github.com/marimo-team/marimo/blob/0351be5e62898a592376839609a86ba11bfe2cfc/README.md#L38-L46)、[Bazel](https://github.com/bazelbuild/bazel/blob/fdd85c86597d252bae5d231324971832508ed6db/src/main/java/com/google/devtools/build/skyframe/NodeEntry.java#L112-L134) | 标记过期依赖、输出不变时停止传播。项目级分叉是基于这些机制的扩展设想。 |
| ④ | [Optuna](https://github.com/optuna/optuna/blob/9fa7c90e431008144a828c90b4e09c5a347df06e/optuna/pruners/_hyperband.py#L47-L68)、[BoTorch](https://github.com/meta-pytorch/botorch/blob/7e173c954356df75aee16b435b4c496267adfe4f/botorch/acquisition/knowledge_gradient.py#L315-L389) | 分阶段分配资源、考虑采样成本和信息价值 |
| ⑤ | [GEPA](https://github.com/gepa-ai/gepa/blob/787d151907eaed16c68385b7e00fefbb2b8cf937/README.md#L31-L35) | 从执行反馈提出可比较的候选版本 |
