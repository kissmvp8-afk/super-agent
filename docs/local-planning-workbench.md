# 本地工作台主链接线

`super_agent/planning_workbench.py` 现在将真实现有模块组合为一个本地入口，而非仅在合成中台 fixture 中连接：

- `receive_and_start`：经过注入 verifier 核验的命令 → CommandInbox → PlanningIntake → 持久规划领取。
- `prepare_question`：复用 PlanningDecisionGate 查询已有决定。已有决定直接返回；确实必须问且策略允许时，一次性返回原中台协议 ask 数据。已领取问题只返回等待状态，不反复提问。
- `resume_batch_from_hub`：读取全部受信引用后，以同一事务记录整批答案并领取全部恢复。重复 key、任一非法/陈旧答案、任一恢复失败均不留下半批决定。
- `resume_from_hub`：通过注入的认证 hub answer source 读取一个真实 Job.context.answers，再在同一 SQLite 事务内完成 PlanningAnswers 记决定/草稿和规划恢复领取。不会返回“已执行”。

这是本地 Python 模块接线，不是在线飞书完成部署。它没有 listener、Lark CLI fork、模型调用、凭据或发消息功能。ask 要由原 worker 使用既有 run/token 提交，原插件收发保持不变，旧按钮可直接使用，自由文字补丁不是前置。

认证边界：命令 verifier 与 hub source 必须由可信安装注入并真实验证来源。read_answer 的 reference 是来源定位参数，不是可信身份声明。严禁使用把 JSON 原样返回的生产实现，严禁凭 by 或 verified=true 当认证。这里的测试边界仅使用进程内对象模拟，不声称已连接真实账号。

单本人配置不扩展为复杂身份体系。本入口不建立跨应用身份映射，不篡改 answer.by；当前沿用 PlanningAnswers 的原身份匹配规则。命令与中台使用不同应用 open_id 时会安全拒绝，需要经过核验的现有绑定接线才能上线，不能凭名称或字符串推断同一人。现有 active/revoked binding guard 继续生效，入口不会绕过它。

不确定结果：意向已 accepted 时不重复 dispatch；claimed/uncertain 不自动重置；问题已 claim 不重发。回答与恢复在一次本地事务内，数据库失败全部回滚；恢复记录成功返回后若调用方丢失结果，需对账，不能重复领取并执行。没有自动超时重置。

验证：`python3 -m unittest discover -s tests -p test_planning_workbench.py -v`。
10 项覆盖本地全链、重启不重发、已有决定免问、来源拒绝、原始字典不作认证、文字草稿、不同 app actor 拒绝、事务回滚、不确定投递和已有身份绑定限制。测试不代替真实 hub transport、手机回调及独立上线验收。
