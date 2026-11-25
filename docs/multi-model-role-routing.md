# 多模型协作怎样减少人工接手

2026 年 11 月 25 日。建议 Super Agent 按任务的难点选模型，同时给每个岗位一种可以核对的交付物。编写者交付固定版本的改动，检查者交付可复现的发现，工作台负责判定下一步。人的时间留给业务取舍、主观验收和授权变更。

## 八个产品和项目里的具体做法

下表依据官方文档、代码和实例。Aider 是命令行结对工具，OpenHands 与 Google ADK 两行引用的是开发框架能力。这些资料用来比较分工机制。各家的实际完成率、费用和延迟，还需要用相同任务测量。

| 来源 | 谁负责什么 | 值得移植的部分 |
| --- | --- | --- |
| Aider | Architect 给出解法，Editor 把解法变成可应用的编辑，两者可单独选模型。官方也列明这多用一次模型请求。 | 只有设计和编辑确有不同难点时才拆。2024 年 Aider 在自己的编辑评测里报告过特定配对得到 85%，这给出了比较组合的办法，当前项目仍需用自己的任务重新评测。[工作方式](https://github.com/Aider-AI/aider/blob/5dc9490bb35f9729ef2c95d00a19ccd30c26339c/aider/website/docs/usage/modes.md#L111-L130) · [原始评测](https://github.com/Aider-AI/aider/blob/5dc9490bb35f9729ef2c95d00a19ccd30c26339c/aider/website/_posts/2024-09-26-architect.md#L14-L26) |
| Kilo Code | 官方已弃用单独的 Orchestrator 模式，Code、Plan、Debug 可以直接委派子任务。自定义检查者可指定模型并禁用编辑。普通子会话有自己的对话历史，也共用父级工作目录。 | 让岗位绑定模型与工具，省掉人手动切模式。并行写入前约定接口，独立修改使用不同工作副本。[子任务](https://github.com/Kilo-Org/kilocode/blob/b12e612bd3ad9c4073ea57caaf0197fad7f98d63/packages/kilo-docs/pages/code-with-ai/agents/orchestrator-mode.md#L8-L29) · [只读检查者示例](https://github.com/Kilo-Org/kilocode/blob/b12e612bd3ad9c4073ea57caaf0197fad7f98d63/packages/kilo-docs/pages/customize/custom-subagents.md#L112-L130) · [并行工作流](https://github.com/Kilo-Org/kilocode/blob/b12e612bd3ad9c4073ea57caaf0197fad7f98d63/packages/kilo-docs/pages/automate/agent-manager-workflows.md#L40-L75) |
| Vibe Kanban | 官方已发布逐步停运公告。其工作台可保存适合快速迭代、复杂规划或评审的配置。同一工作区里的会话看得到对方改过的文件，对话历史彼此独立。 | 换模型时由工作台交接需求、决定、版本、未解决项和证据链接。仅把下一个模型指向同一目录，会丢掉上一位收到的约束。[配置预设](https://github.com/BloopAI/vibe-kanban/blob/3f095f0186f6e68d67143d38b02da2238f6524d8/docs/settings/agent-configurations.mdx#L11-L21) · [会话边界](https://github.com/BloopAI/vibe-kanban/blob/3f095f0186f6e68d67143d38b02da2238f6524d8/docs/workspaces/sessions.mdx#L10-L21) · [官方停运公告](https://github.com/BloopAI/vibe-kanban/blob/3f095f0186f6e68d67143d38b02da2238f6524d8/README.md#L18-L21) |
| OpenHands SDK | 专家可继承父模型，也可加载指定的模型配置。未登记的显式配置或工具会报错。官方委派例子让两个专家分别返回结果，再由主 Agent 汇总。 | 在开工前检查已选模型和工具是否能用。两种专业角色可以共用模型，用户固定指定的模型不可用时，应按已批准的后备顺序处理。[配置与工具校验](https://github.com/OpenHands/software-agent-sdk/blob/6ea14663331f8b322e19be3e81567efa1219e592/openhands-sdk/openhands/sdk/subagent/registry.py#L220-L253) · [协作示例](https://github.com/OpenHands/software-agent-sdk/blob/6ea14663331f8b322e19be3e81567efa1219e592/examples/01_standalone_sdk/25_agent_delegation.py#L2-L7) |
| Amazon Bedrock Agents | AWS 示例由主管把请求分给预测、设备维护和负载管理三个专家。关联专家时指定其别名、职责说明，以及是否转交对话历史。 | 给主管一张清楚的分工表。知道哪位专家负责后直接派工，交给它完成任务需要的上下文，多专业任务再汇总。[岗位分工](https://github.com/aws-samples/bedrock-multi-agents-collaboration-workshop/blob/463ec4594d49ab06d2a531d2222e458159250367/README.md#L19-L49) · [关联参数](https://github.com/aws-samples/bedrock-multi-agents-collaboration-workshop/blob/463ec4594d49ab06d2a531d2222e458159250367/utils/bedrock_agent_helper.py#L913-L926) |
| Dify | 分类节点可以选用不同模型，类别说明决定输入走哪条路径。节点失败可进入预定义分支，记录错误或调用后备服务。 | 明确输入可以走短流程。把模型不可用、验收失败、缺少业务决定分开处理，每种情况交给能解决它的角色。[分类与选模](https://github.com/langgenius/dify-docs/blob/90ecf48756d5ae3fcfd41e16bc7583d7373434b7/en/cloud/use-dify/nodes/question-classifier.mdx#L6-L34) · [失败分支](https://github.com/langgenius/dify-docs/blob/90ecf48756d5ae3fcfd41e16bc7583d7373434b7/en/cloud/use-dify/build/predefined-error-handling-logic.mdx#L39-L54) |
| GitHub Copilot 与第三方编码 Agent | 官方文档标为公开预览。任务可从 issue 交给 Agent，在 PR 中带着上下文继续修改。仓库能独立要求状态检查，并指定可信的检查来源。 | 任务有负责人，结论有独立证据。即使两个模型都同意，也应按当前提交的必需检查决定能否交付。[Agent 与 PR](https://github.com/github/docs/blob/bd60abd2de5c9285e34ce3ea794274e973b0633e/content/copilot/concepts/agent-capabilities/about-agents/about-third-party-coding-agents.md#L17-L31) · [仓库检查要求](https://github.com/github/docs/blob/bd60abd2de5c9285e34ce3ea794274e973b0633e/content/repositories/configuring-branches-and-merges-in-your-repository/managing-protected-branches/about-protected-branches.md#L93-L103) |
| Google ADK | 并行分支可以共用会话状态，结果可分别写入各自的输出键。评测既能检查指定动作是否按顺序发生，也能允许无关动作或不同顺序。 | 可并行做互不依赖的检查。评价协作时同时看最终成品和关键步骤，例如复核是否针对编写者提交的那个版本。[并行结果](https://github.com/google/adk-docs/blob/f5fc31dba218f1b36a0b60c4dae5ecac80233ff8/docs/agents/workflow-agents/parallel-agents.md#L33-L45) · [轨迹评测](https://github.com/google/adk-docs/blob/f5fc31dba218f1b36a0b60c4dae5ecac80233ff8/docs/evaluate/criteria.md#L45-L79) |

## 给 Super Agent 的分工方案

当前桌面端已有按岗位的提供商推荐、普通和困难模型配置、自定义角色，以及随大纲冻结的模块分工。工作台会把几位编写者的本轮摘要合并，主审和专项审查员检查指定提交的临时副本。可以在这些机制上增加可验证的交接。[现有推荐](../desktop/src/providers.js) · [分工与工作账本](../super_agent/local_work.py) · [检查快照](../desktop/src/worker.js)

| 工作 | 如何选模型 | 交付给下一位的东西 |
| --- | --- | --- |
| 规划 | 验收标准清楚且只改一个模块时沿用短流程。跨接口或验收条件互相制约时，用在该类规划题上通过率高的推理模型。 | 模块负责人、依赖、接口样例和可检验的验收条件。能从项目决定或仓库查到的事实由 Agent 查。 |
| 编写 | 从已连接、获准读取该项目并具备编辑能力的模型中，选能稳定通过这一类任务且总耗时、费用合适的模型。每个改动有一位编写负责人。 | 基线提交、结果提交、改动说明与怎样复现。接口约定后，可分别在独立副本中实现。 |
| 验证 | 可机器判断的条件先由工作台取得同一提交的真实测试结果。主审用独立上下文找遗漏。只有涉及特定难点时才加专家，例如让有图像能力的模型检查窄屏截图。 | 每项标准的结论、对应版本和证据。界面偏好等原定人工标准仍交给人。只有一个可用模型时，可分开编写和审查会话，并加重对独立测试的依赖。 |
| 纠错与升级 | 明确的缺陷回给原编写者。报告前后矛盾先回给原审查者。只读请求遇到服务不可用，可在事先批准的同能力后备模型和预算内切换。写入结果不明时先核对提交和工作账本。 | 传递具体发现和已试过的办法。遇到业务口径冲突、需要扩大授权或达到重试上限，向人集中展示一个决定及其影响。 |

选人时先满足用户固定的岗位、数据可见范围、工具权限和输入类型，再根据本项目同类任务的成绩排序。比如已连接 Claude、Codex 和 Gemini，可以试验让 Claude 拆跨模块接口、Codex 实现、具备图像输入的 Gemini 检查窄屏截图。若历史样例显示交换规划与实现模型更好，就更新下一次规划的推荐。已经批准的大纲继续按其中记录的分工执行。

例如做「按月导出账单」，规划者先查项目已有的时区和跨月规则，给出月末最后一分钟的输入与预期结果。编写者实现导出。运行器用固定样例检查金额和日期，检查者复核遗漏的边界。已知样例失败就把输入、预期、实际值及提交直接送回编写者。如果项目资料同时要求按 UTC 和用户本地月结算，才请用户决定采用哪一种口径。

## 本次已落地的一处交接修正

调研后的本地重放发现，主审和专项审查员的提示示例都把“通过”和非空的必修问题列在一起。旧调度器收到这样的报告，可以直接结束一个只有自动验收项的模块。本分支改正了示例，并在调度处处理矛盾。原审查者收到原问题清单，重新检查同一提交，不重启编写。明确报告自动项失败时直接退回编写者。连续两次拿不到一致报告，沿用已有上限，连同原因停下。

下表使用实际 SQLite 工作账本和固定模型回复。主审分配给 Codex，专项检查分配给 Gemini，编写者分配给 Claude。这些名称用于核对调度目标，此实验没有调用在线模型。

| 输入 | 原版下一步 | 本分支下一步 |
| --- | --- | --- |
| 主审报通过，同时列出导出缺陷，所有自动项均报通过 | 完成 | 原主审在同一提交复核，收到原缺陷 |
| 主审通过，专项审查员报通过又列出缺陷 | 完成 | 原专项审查员在同一提交复核 |
| 明确通过且无遗留问题 | 完成 | 完成 |
| 明确要求修改，或自动项明确报失败 | 原编写者返工 | 原编写者返工 |
| 大纲指定截图由人验收 | 等人验收 | 等人验收 |

两条冲突样例的直接放行数从 2 降到 0。正常通过的样例没有增加模型步骤。回归还覆盖了原问题跨重启保存、授权到期后停止、复核确认缺陷后自动返工，以及复核后恢复人工验收。这验证了调度行为，模型是否真的找全缺陷仍需真实任务测量。[账本回归](../tests/test_local_work.py) · [专项岗位回归](../tests/test_outline_roles.py) · [Electron 窗口流程](../desktop/test/e2e.js)

## 下一步怎样验证少人介入也可靠

1. **优先接入独立测试证据。** 当前自动项的证据可以由模型以文字填报。先选择仓库已有、获准运行的检查，把提交、检查名、退出状态和日志引用绑定在一起。测试失败、结果缺失或来自旧提交时，工作台应能区分原因并正确派工。
2. **再用项目样例决定岗位用谁。** 在相同输入、仓库版本、工具权限和总预算下，比较单模型单会话、同模型分设两个角色、不同模型分工。覆盖普通修复、跨模块接口、视觉任务和含有已知缺陷的验收样例。保留未参与调参的样例，按岗位记录模型版本或可确认的别名、通过率、漏检和不必要返工。先筛可靠性，再在合格组合中比较成本和延迟。
3. **最后开放自动换模型。** 只允许使用大纲预先同意的候选，先在只读检查上验证断线、配额耗尽、旧事件重复到达和授权到期。用每个完成需求的人工回访次数、主动处理时间和尾部交付时延衡量收益，同时跟踪已知缺陷的错误放行率、误退率及未完成需求。这样能发现因搁置困难任务而被低估的人工成本。
