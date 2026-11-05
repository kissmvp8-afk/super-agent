# 单本人主链离线接线验证

范围：只本人使用，不建设多用户身份系统，不 fork 官方 CLI，不以自由文字补丁作为前置。

新增 `tools/simulate_owner_planning.py` 是**仅测试用的合成中台**，不能部署为认证层。它使用进程内 session 对象模拟已认证 channel/worker，并模拟原 hub 的本人 answerers、实际送达 card/ref、交付版本、首个回答有效和文本 trim 语义。不会调用 CLI、读取凭据、联网或启动模型。

已有真实业务模块完成的路径：

1. 已核验的开发意向进入 `PlanningIntake`，领取规划任务。
2. `PlanningDecisionGate` 查决策，生成应问问题与稳定 about。
3. 合成 hub 建卡，模拟原插件报告真实消息 ref 与版本。
4. 本人点击旧选项按钮。合成 hub 核验 session、白名单、card/ref 后生成 context answer。
5. 固定安装配置中的命令应用本人和中台应用本人身份可不同；测试 fixture 在同一事务内校验命令来源，再通过现有事务加入方法传递预配置的中台本人身份。映射不来自模型或回调，不推断两个 open_id 等同。
6. `PlanningAnswers` 核对任务/问题/选项/决策上下文，将具体选项记入有来源的决策知识，恢复规划仅可领取一次。
7. 自由文本仅作可选支路验证，保留为待解释草稿，不作为批准，原 hub 的首尾空白裁剪在测试中可见。

现存 `planning_identity_bindings` 若已绑定或撤销，fixture 仍受既有 guard 限制，不能借单人模式绕过。没有改变任何生产授权函数或旧接口。

## 结果与实际接线缺口

12 项本地合成测试通过：按钮全链、未答不继续、字符串不能替代 session、非本人/错消息/错卡、版本、文本草稿、重复答案、错误问题、旧决策、撤销约束。

命令：`python3 -m unittest discover -s tests -p test_owner_planning_simulation.py -v`。

这证明 Python 主链按预期消费模拟的可信中台结果，**不证明真实 Lark 或原中台的认证实现，也不是 TypeScript 插件实际端到端运行**。测试 helper 刻意放在 tools，不放入生产 super_agent 包；不得把它暴露给 HTTP、模型工具或未认证回调。

生产只需固定的本人配置与经过认证的原 hub worker 传输，不需要复杂账号映射服务。但仍需在安装时核验唯一中台应用/本人 open_id，并确认与命令应用已授权本人的对应关系；当前尚未读取真实身份或实现该生产 transport。不能直接把回调中的 by/open_id 或名称当已核验身份，也不能把这套合成 session 当安全凭据。自由文字 CLI 补丁不是旧按钮主链接线的前置。

## 已核对的模拟边界（固定上游 22312e1）

再次核对 `kernel/decide.ts` 的 answer/delivered：身份及 ref 校验在先；已回答卡直接 changed=false，不再校验新回答内容；新回答 trim 后再限长，空白转 null。交付使用版本高水位 Math.max，保留首个非 null ref。本 fixture 已覆盖这些边界，不再错误强制交付版本等于 1。

fixture 不模拟真实应用认证，已删除未使用的 hub_app 字段，不能据此声称应用已核验。只有一个进程内合成通道/worker capability；实际唯一应用和用户对应仍需生产安装及认证 transport 验证。Python helper 的 choice=None/text=None 表示省略该字段，非 JSON wire null；它不是完整 HTTP 协议实现。通知卡、所有内核状态、投递重试和日志未模拟。

依据：https://github.com/KKKKhazix/agent-autoloop/blob/22312e16419fc9f542a58044cfbb76f4aec80623/kernel/decide.ts
