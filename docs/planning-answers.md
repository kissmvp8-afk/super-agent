# 规划中台答案与恢复骨架

新增 `PlanningAnswers`，与 `PlanningDecisionGate` 共用已验证的同一 SQLite 文件及事务连接。只消费可信中台 worker 提供的 `Job.context.answers`，不处理开发命令机器人消息、HTTP 回调、登录或真实发送。不能把任意 JSON 的 `by` 字段当作身份认证。

字段依据固定上游 [protocol/schema.json](https://github.com/KKKKhazix/agent-autoloop/blob/22312e16419fc9f542a58044cfbb76f4aec80623/protocol/schema.json) 的 `context-answer`：card、title、options、choice、text、about、by、at。现有 `PhoneApprovals` 是版本批准流程，不用于本模块。

## 绑定与存档

- `accept_answer(command_id, key, answer, context=...)` 要求问题已由门控领取；校验任务、租户、原意向用户、精确 title/options/about 和合法 choice。此处 by 必须与 Source.actor_id 相同，跨平台身份映射尚未提供，不能凭显示名替代。
- 首次经认证的答案将 card 绑定到问题的随机 about 标识，同一 card 不能绑定另一个问题。这是消费已鉴权上游答案后的本地关联，不是模块自己向平台核验的送达证据，也不是接收前已经核验卡片的声明。
- 首次答案必须匹配问题展示时的完整决定证据指纹，任何已提交决定变更都拒绝过期答案。相同答案重复投递仅返回已有结果；投递时间变化不算新决定，改变内容或卡片则拒绝。
- 可信项目配置 `decision_options` 逐键指定哪些选项是具体决定。仅这些选项且没有额外文字说明时，把用户看到的选项原文记为 confirmed decision；不设置隐藏值映射。已有冲突决定只替代仍与展示指纹一致的当前版本，保留全部历史链与新来源。
- “另行说明”等非具体选项、自由文字，或者按钮附带文字，全部保存为 draft knowledge，状态 needs_interpretation。不会忽略可能改变含义的备注，更不会把自由文字直接归纳成已确认决定。没有自动语义理解或自动追加提问。
- 存档引用 `hub:card:...:question:...`，保留已验证字段的原文回答；不保存额外未知字段。复用现有知识库凭据样式检测，它不是完整秘密检测器，不应发送密钥。

## 原子恢复

答案账本、知识版本、知识审计和 pending 恢复记录在一个写事务内提交；失败整体回滚。`claim_resume` 再查任务认领与决定指纹，只返回一次包含固定 task_id、command_id、原始开发意向、答案原文和知识条目引用的恢复材料。它不启动模型、写代码、建仓或授权执行。

重复答案不会生成第二条恢复记录。恢复认领后丢回执仍不能自动重领；需要后续独立核对机制。若存档后知识再次改变，恢复被拒绝，以免沿旧决定继续。这里的决定只是当前规划事实，不替代付款、权限、部署等操作所需授权。

## 尚未完成

真实 worker 的认证和可信上下文生成、卡片实际发送、原插件自由文字输入 UI、needs_interpretation 后的人工/模型审定、恢复执行器及回执丢失核对尚未接通。接口能接收协议中的自由文字不表示手机界面已提供输入框。

本地验证：`python -m unittest tests.test_planning_answers -v`，使用合成数据，无真实模型、账号或部署。

已加入真实子进程退出回归：知识写入后、答案账本提交前退出必须整体回滚；答案提交后退出仍只有一个恢复记录；恢复认领提交后退出禁止重放。并发重复投递只产生一份知识版本与审计，不依靠内存去重。
