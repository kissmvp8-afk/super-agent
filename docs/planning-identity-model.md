# 可信身份绑定与答案证据：本地模型

实现 `PlanningIdentityBridge`，解决跨应用 open_id 不能直接互认的问题。它是可测试的持久约束模型，不是已经上线的 Lark 认证器。源码调查见 `lark-answer-identity-boundary.md`。

## 注入的信任边界

必须由受信安装配置提供唯一的决策机器人 `DecisionEndpoint(hub_id, channel_id, tenant_id, app_id)`、验证器及验证机构白名单。接口没有自动发现身份、登录或获取凭据。

验证器必须实现三个方法：
- `verify_binding`：独立认证绑定操作的授权者，验证原命令用户与决策机器人操作者的身份关联，并核实任务版本和真实投递 card/ref，返回 `VerifiedBinding`。
- `verify_answer`：验证真实平台事件，确认应用、租户、操作者、事件 ID、消息 ref、卡片、选择/文字与中台权威答案一致，返回 `VerifiedAnswerEvidence`。
- `verify_revocation`：认证针对这条绑定及版本的撤销权，返回 `VerifiedRevocation`。

这些 Python 类型本身不是认证证明。仅把输入转换成类型、传入 `verified=true` 或持有共享 channel/owner/worker token 都不满足验证器职责。测试里的 `TestOnlyVerifier` 是合成替身，严禁用于网络入口。实际认证器与平台回调证据保留尚未实现。

## 持久约束

绑定被收窄到单个已交接规划问题，记录完整原命令 Source、独立决策应用和通道、operator open_id、task_id、planning claim_id、问题 ID、决定证据指纹、card、message ref、来源引用、版本及 active/revoked 状态。当前最小实现只允许同一租户的不同命令/决策应用，不支持跨租户绑定。不同应用间同一个 open_id 字符串仍须完整可信绑定，不能仅凭字符串推定身份。

“本人”“链接”、昵称或其他角色标签不能替代 open_id。合法 ou_ 格式只是输入格式检查，不证明真实账号存在，真实验证仍属于验证器。

- 同一 grant 仅在任务及问题证据版本仍匹配、绑定仍 active 时幂等；内容变化拒绝，同一问题只允许一个 active 版本。具体决定入库后改变了问题证据指纹，此时重试 establish 会拒绝过期 grant，而不是重新授权；应保留首次 binding_id/version，用答案消费幂等路径核对，不通过重新建立绑定恢复权限。
- 撤销保留历史；新的独立验证 grant 才能建立下一版本，旧版本/旧事件不能恢复权限。
- card 或已投递 ref 不得改绑到另一问题；答案必须匹配完整 endpoint、operator、card、ref、task 和版本。
- 同一认证事件重复只返回已有答案；改内容、改绑定或换旧版本拒绝。
- 绑定、事件消费和撤销都有来源引用与时间审计。不存 token、密码、卡片更新凭据等秘密。

## 与知识存档/恢复同事务

桥接器保留原始答案 by，不把决策应用 open_id 改写成命令应用 open_id。经完整核验后，在同一共享 SQLite 写事务中调用内部答案消费方法，把事件证据、答案、知识版本、审计和恢复材料一起提交；任一步失败全部回滚。

有身份绑定的问题不能再通过原 PlanningAnswers 裸答案 API 或原恢复 API 绕过桥接器。`bridge.claim_resume(binding_id, version, context=...)` 再次检查当前绑定、原用户与决定版本；撤销后即使已存档答案也不能继续领取待恢复材料。撤销与恢复入口均核对绑定中完整 endpoint 与当前桥接器配置相等；另一个 hub、channel、tenant 或 app 的桥接器不能处理这条绑定。

撤销不追溯撤回已经交给执行器的材料，也不声称取消已执行操作。实际执行器仍须在行动时遵守授权和版本检查。这里没有启动执行器、模型或真实外部动作。

## 未完成的接线

- 三个生产验证器、可信通道实际投递关联、已认证回调持久证据与身份提供方。
- 真实 Lark 卡片/自由输入 UI、中台 worker 认证和线上消息链路。
- 绑定建立/撤销的管理界面、外部权限审批和旧数据迁移。

原中台裸 context.answers 不包含 channel/app/tenant/ref，因此不能在缺少上述额外来源证据时自动建立这套绑定。生产接线须保持关闭，不能用现有共享 token 填补缺口。数据库审计也不是抵抗恶意本机写入的安全日志。

验证使用合成数据：`python -m unittest tests.test_planning_identity -v`。包括来源与机器人不匹配、角色标签拒绝、版本/撤销/重放、裸API绕过拒绝、失败回滚、重启和并发去重。
