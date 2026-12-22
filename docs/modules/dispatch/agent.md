# 派活、模型调用、费用与授权

[返回代码地图](../../../README.md#代码地图)

要追一笔任务的派活，先识别岗位。开发模块的大纲记录谁负责做和审，研究层通过专门的角色选择器挑规划、执行员和点评人。两条路径都会使用供应商能力、额度和实际运行记录。

## 按用户问题定位

| 用户看到什么 | 功能单元与入口 |
| --- | --- |
| 「我连了哪些 AI」「这次实际用哪个模型」 | [providers.js](../../../desktop/src/providers.js) 管供应商 ID、能力档位（含 Codex `gpt-6-luna`/`gpt-6.2-sol`/`gpt-6.3-astra` 三档）、`modelFor`、`effortForTask` 与允许的型号；Gemini 的 ID 是 `antigravity`。[settings.js](../../../desktop/src/settings.js) 的 `setConnected`、`setRole` 记录连接状态和指定人选。思考强度：Claude 写常规模块 `medium`（2026-12-22 用户选定），难模块和检查 `high`；难不难只看难度分，不看分给了哪个模型，退回一次自动升一档（`costs.escalateWrite`）；质量优先时常规也是 `high`。[ModelCatalog.choose](../../../desktop/src/model-catalog.js) 对照程序能提供的型号，[model-info.js](../../../desktop/src/model-info.js) 给界面提供模型和推理强度信息。 |
| 「这个开发模块为什么派给它」「蜂群多路怎么按难度分给不同 AI」 | 大纲确认前由 [local_score.py](../../../super_agent/local_score.py) 的 `prepare_labels` 按难度分标记 `light`/`normal`/`hard`，[local_work.py](../../../super_agent/local_work.py) 将事前难度透传到模块 `level` 并记录实际执行的 `model`/`effort`。主进程搜 `runOutline`、`outline:fast`，看候选和用户指定岗位如何传给 [costs.recommend](../../../desktop/src/costs.js)。运行时多路并行由 [swarm-router.js](../../../desktop/src/swarm-router.js) 的 `SwarmRouter`、`classifyChapterDifficulty`、`classifyResearchTask` 与 `effectiveParallel` 统一负责跨层在途计数（`runAI` 内 `acquire`/`release`）、多提供商分散与低额/预算缩容，分别通过 `Worker` 的 `pickJob`/`extraRunningProviders` 以及 [floor-actions.js](../../../desktop/src/floor-actions.js) 的 `pickChapterJob`/`pickBranchJob` 接入三层，严守固定派活与写审独立。 |
| 「这个模块的难度分怎么来的」「难度由谁定」（2026-12-22 用户定为标准） | 公式在 [local_score.py](../../../super_agent/local_score.py) 的 `POINTS`、`score`：起点 1；需要推理或设计算法 +3；出错代价大（丢数据、安全、付款、并发）+3；和别的模块共用接口 +2；每等一个模块 +1（最多 +2）；验收条件 ≥4 条 +1；组成部分 ≥4 个 +1；主要复用现成模块 −1；只有文档、配置、格式 −2。≤0 轻，1–3 常规，≥4 难。前两条由规划 AI 在 `judge` 里答是或不是并写理由，没答时按关键词兜底；其余由程序数。大纲每出一版都重算（`prepare_labels`、`preserve_labels`、`rescore`），AI 自己写的分不算数。模块卡上画成图（[module-figure.js](../../../desktop/src/renderer/module-figure.js)，2026-12-22 用户嫌文字太多，在三版样张里选了「圆环」）：写的 AI、难度环、查的 AI 一行，环上一段颜色一个来由，鼠标或键盘停上去才在下面一行说出来；用户点三个圆点直接改档（`score.set`，再点一次回到按分数），以后的版本一直沿用。同一个文件还画问题的选项卡片，图案由规划 AI 从 `OPTION_ICONS` 里挑（大纲 `questions[].icons`，不认识的丢掉，没有就显示编号）。档位同时定写的模型（`follow_models`，每家 AI 每档用哪个模型由 [difficulty.js](../../../desktop/src/difficulty.js) `modelTiers` 给）和思考强度（`providers.workEffort`）；用户点名或固定过的人选不动，检查的人选仍走原来的规则。现在「轻」和「常规」用同一个模型，因为大纲可选的型号里没有轻档。改公式只由用户决定：`suggest` 只看按分数定档的模块，满 12 个结果才说话，常规一次通过不到一半就建议难档门槛减 1，难的几乎全过就建议加 1，主进程 `suggestLimits` 出卡片，点头才写进设置的 `difficultyLimits`；说「先不改」后 14 天内不再问。 |
| 「派活为什么按我以前的选择来」（2026-12-19） | 默认是公共评分表：[model-choices.js](../../../desktop/src/model-choices.js) 的 `table()` 从 `providers.RANKING` 算出各家在规划、写代码、检查、看界面上的 0–100 分。用户在大纲里把某个模块改给另一家（`outline:edit` → `outlineChanges`），或用 `/model`（[slash-actions.js](../../../desktop/src/slash-actions.js) `applyPatches` → `stageRole`），都按任务类型记一次；`score()` 按 n/(n+1)、最多 80%（改 1 次占一半，4 次起封顶）把用户的选择混进公共分，三个月后一次改动算半次。新大纲里（只在 draft，不在用户让 AI 整理时）`runOutline` 的 `scoreFor` 用 `steer()` 把同类任务挪到用户偏好的那家（同一类至少改过 2 次、明显领先、不和另一半同一家）；`dispatchPolicy` 把同样的偏好写给规划 AI；「AI 助手」派活一节列出「按你的实际使用，目前最好的是 X」。 |
| 「模型排行榜」（2026-12-19） | 顶栏「排行榜」（[renderer/leaderboard.js/.css](../../../desktop/src/renderer/leaderboard.js)）打开一整页：按岗位和任务类别切换，一行一个「模型 · 思考强度」，横条分公共评分和你的使用两段。数据 `models:leaderboard` → model-choices.js `leaderboard()`（`combosOf` 列组合：Claude/Codex 四档强度，Antigravity 的档在模型名里，其余不分档；公共分 = 0.9×排名分 + 8 + 模型档 + `EFFORT_STEP`）。`/effort` 在 `applyPatches` 记成 `{role, effort}`；同一岗位改过 2 次起，worker 的 `workEffort` 先问 `effortFor()`。只存本机 `<userData>/model-choices.json`。 |
| 「实验该由谁拍板」「谁照单执行」 | [research-roles.js](../../../desktop/src/research-roles.js) 的 `selectJob` 分开处理 `research`、`algorithm` 和 `runner`/`execution`，先读岗位设置和可用人选，再考虑替补、成绩与成本；`seats` 选点评席。科研方向、算法取舍、照单执行在这里走不同分支。[planning-review.js](../../../desktop/src/planning-review.js) 的 `selectCritic`、`convene` 负责点评和留档。 |
| 「这家 AI 是不是经常做错」 | [local_score.performance](../../../super_agent/local_score.py) 从步骤及验收结果提取观测。[score-cells.js](../../../desktop/src/score-cells.js) 的 `Cells.observe`、`counts` 按实际供应商、型号、岗位、类别、难度和推理强度归组；`estimate` 返回首次通过或最终接受的计数、区间和未知数。旧周账单仍由 `costs.Scorecard`、`weeklyBill` 读取。 |
| 「订阅还有多少」「怎么突然换了 AI」 | [quota.read](../../../desktop/src/quota.js) 读取受支持供应商的订阅窗口，[QuotaReadings.forRouting / readFresh / throttled](../../../desktop/src/quota-readings.js) 处理时效（含 `STALE_MS` 过期校验与 30 秒刷新防并发盲区）、低额度与限流；主进程 `feasibleJob` 在 `<=10%` 处硬拒，`<50%` 交由限流与 `SwarmRouter` 分流。[provider-relay.js](../../../desktop/src/provider-relay.js) 的 `runWithRelay` 与 [floor-actions.js](../../../desktop/src/floor-actions.js) 的 `relay`（保留 `light`/`normal`/`hard` 三档并按预估敞口校验预算）在故障时换人。开发模块多轮退回后的换人另查 `costs.helperOrders` 和 [WorkLedger._rescuers / _failovers](../../../super_agent/local_work.py)。[quota-value.js](../../../desktop/src/quota-value.js) 的 `shadow` 提供旁路比较。 |
| 「按量调用为什么要确认」「这周花了多少」 | [主进程 runAI](../../../desktop/src/main.js) → [MonthlyBudget.runAI](../../../desktop/src/budget.js) → [planner.run](../../../desktop/src/planner.js)。`terms`（含当前已花+预留敞口快照，防并发审批穿透）、`begin`、`answer` 对预计可能超出月上限的调用按当前报价确认，`finish` 结算。订阅调用仍由 [Usage.record](../../../desktop/src/usage.js) 记用量。周账单读 `costs.weeklyBill`；租训练机的逐轮报价另见[研究层](../research/agent.md)。 |
| 「CLI 跑不起来」「第二轮返工从头来」 | [planner.js](../../../desktop/src/planner.js) 的 `argsFor`、`run` 把模式、型号和推理强度翻成供应商命令。[session-ids.js](../../../desktop/src/session-ids.js) 判断程序和模式能否续接。[AiSessions.find / remember](../../../desktop/src/ai-sessions.js) 按需求、模块、供应商和工作目录找回 Claude/Codex 写作会话；[Worker.perform](../../../desktop/src/worker.js) 在原会话缺失时用完整提示重开，复核使用独立会话。 |
| 「ChatGPT 的回答怎么是一段段出来的」 | [codex-live.js](../../../desktop/src/codex-live.js) 用 `codex app-server` 收正文；`planner.run` 只在聊天（带 `onText` 的 plan 模式）时用，接不上就退回 `codex exec`。见 [codex-live.test.js](../../../desktop/test/codex-live.test.js) |
| 「全交给 AI」「撤回许可」「保存 API Key」 | `Settings.setHandsOff` 管托管档，`setDispatchMode` 管成本档。[PermitStore.covering / decide / record](../../../desktop/src/permits.js) 管开工范围、每次确认的红线和可学习规则。[permit-actions.js](../../../desktop/src/permit-actions.js) 注册 `permits:revoke`、`permits:widen-rule`、`throttle:lift`（解除/恢复限流同步刷新楼层与手机状态）。[Secrets.set / get](../../../desktop/src/secrets.js) 在主进程使用 Electron `safeStorage`，界面只可查询是否已保存。 |
| 「要我点头的事出现在聊天框上方」「为什么页面自己点不了允许」 | [chat-ask.js](../../../desktop/src/chat-ask.js) 的 `create` 返回 `askDialog`（与 Electron `dialog` 同形，主进程把它传给各 `*-actions.js` 和浏览器小窗）：`showMessageBox` 在页面装好卡片（`ask:ready`）后改成聊天框上方的卡片，`answer` 只认一次性 id、合法序号、出现满 `MIN_SHOWN_MS` 后紧跟真人输入（窗口 `input-event`）的回答；红线（`type: 'warning'`）手机上只能看。页面没准备好、`native: true` 或测试替换了 `dialog.showMessageBox` 时走原生对话框。页面一半在 `renderer/ask-card.js`，手机在 `mobile/app.js` 的 `drawAsks` 与 `phone.js` 的 `ask-answer`。测试 `desktop/test/chat-ask.test.js`、`desktop/test/ask-card-e2e.js`。 |
| 「我在聊天里拍过的板还看得到吗」（白板项目中心的小菱形） | [decision-log.js](../../../desktop/src/decision-log.js) 的 `create`：[chat-ask.js](../../../desktop/src/chat-ask.js) 的 `onAnswer` 把真人答过的请你定夺按项目记下（问题、选项、选了哪个、推荐的是哪个，每个项目留最近 30 条），`floors:list` 的 `asked` 交给白板画成决定账本。窗口关掉而取消的卡不算决定。测试 `desktop/test/decision-log.test.js`。 |

## 状态归属与排查

[主进程](../../../desktop/src/main.js) 在 `app.getPath('userData')` 下组装各存储。追「为什么这次换模型」先看 `settings.json` 的岗位与固定选择，再看订阅窗口、`SwarmRouter` 在途负载与 `scorecard.json.cells` 的同格样本，最后查 `runAI` 实际传给 CLI 的型号及 `usage.json` 的运行记录。需要修难度判定时改事前标签或 `swarm-router.js`，需要修归因时改 `performance` 与 `Cells.observe`。两者的测试夹具应各自覆盖旧数据和未知结果。

涉及钱或授权时，`budget.json` 保存月上限及费用预留，`permits.json` 保存开工范围和授权记录。`keys.json` 保存密文；排查接线请使用测试替身，保留已有的解密和页面访问边界。

## 定向验证

从仓库根目录执行（Node 24+）：

```sh
node --test desktop/test/difficulty.test.js desktop/test/module-figure.test.js desktop/test/swarm-router.test.js desktop/test/dispatch-optimization.test.js desktop/test/score-cells.test.js desktop/test/budget.test.js desktop/test/permits.test.js desktop/test/ai-sessions.test.js desktop/test/chat-ask.test.js
```

调整事前难度或步骤归因时加跑 `python3 -m unittest tests.test_local_score`。改供应商命令查 [planner.test.js](../../../desktop/test/planner.test.js)，改订阅窗口查 [quota.test.js](../../../desktop/test/quota.test.js)。这些测试使用本地数据或替身；真实供应商登录和账单需另行验证。

**按本机评价选模型**　设置 → 高级 → 规划由谁做 → 研究课题。选择「按我的评价自动分配」时，`role:set('research', null)` 打开 `Settings.personalRouting`，保留原负责人作后备。选回具体 AI 时关闭。白板的 `research:rate` 由主进程按当前项目和成果核对，见 [research-feedback.js](../../../desktop/src/research-feedback.js) 的 `results / rate / preference`。评价按路线图、实验代码、结果分析分开，同一项重复点选可撤销，写入 [Cells](../../../desktop/src/score-cells.js) 的独立类别，不进入首次通过率和周报。90 天内同岗位同款模型至少 3 次有效评价后才参与偏好判断。明确指定执行员、独立点评、服务可用性和费用审批照旧。见 [research-feedback.test.js](../../../desktop/test/research-feedback.test.js)。

**同伴比较**　[model-samples.js](../../../desktop/src/model-samples.js) 的 `local / Samples` 生成本地统计、核验手动交换的快照并分开聚合。主进程选择文件，导入数据不写入调度评分。[swarm-intent.js](../../../desktop/src/swarm-intent.js) 解析自然语言中的蜂群范围、路数与开关。
