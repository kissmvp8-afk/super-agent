# 服务端规划、飞书命令与审批

[返回代码地图](../../../README.md#代码地图)

从飞书发给 Hermes 的命令、Athena 提的问题卡、用户点过的按钮，都从本页定位。桌面窗口里的项目大纲有自己的 [开发层入口](../build/agent.md)。

| 用户遇到什么 | 先看哪个单元 | 跟到哪里 |
| --- | --- | --- |
| 命令没有进来，或收了两次 | [Hermes 服务](../../../archive/server-prototypes/super_agent/hermes_service.py) 的 `main` 选择监听或投递；[长连接桥](../../../archive/server-prototypes/super_agent/lark_ws_commands.py) 的 `receive_sdk_event` 接 SDK 回调 | [CommandInbox](../../../super_agent/command_inbox.py) 的 `receive_batch` 记意向；重复投递、已经收过的命令也查这里 |
| 收到了命令，但没有交给规划 | [投递入口](../../../archive/server-prototypes/super_agent/command_delivery.py) 的 `deliver_pending`、`recover_pending`；[交接](../../../archive/server-prototypes/super_agent/hermes_planning_handoff.py) 的 `transfer_one` | [PlanningIntake](../../../archive/server-prototypes/super_agent/first_module.py) 的 `accept_intent` 登记、`claim_for_planning` 领取；查询尚未交接的命令用 [diagnose](../../../archive/server-prototypes/super_agent/delivery_diagnostics.py) |
| 规划进程在线，却不接活 | [生产规划入口](../../../archive/server-prototypes/super_agent/athena_planning_entry.py) 的 `run` 写 HOLD 健康状态；[控制协议](../../../super_agent/planning_hold.py) 分别校验领取、发卡、收回答的授权 | [控制锁](../../../archive/server-prototypes/super_agent/control_lock.py) 协调控制文件变更与消费；实际单任务的准备、发布、发送、恢复在 [ScopedActiveTask](../../../archive/server-prototypes/super_agent/athena_active_task.py) |
| 问错了任务，或卡片没有送达 | [决策门](../../../archive/server-prototypes/super_agent/planning_decisions.py) 的 `claim_hub_ask`；[精确选卡](../../../archive/server-prototypes/super_agent/planning_exact_card.py) 的 `select` | [准备送达记录](../../../archive/server-prototypes/super_agent/planning_card_delivery.py) → [send_one](../../../archive/server-prototypes/super_agent/planning_card_sender.py)；核对待发内容用 [只读卡片预览](../../../archive/server-prototypes/super_agent/planning_card_preview.py) |
| 点了卡片却没有恢复 | [回调](../../../archive/server-prototypes/super_agent/lark_choice_consumer.py) 的 `receive_sdk_callback` → [身份与卡片绑定](../../../archive/server-prototypes/super_agent/planning_identity.py) 的 `accept` → [回答与恢复领取](../../../archive/server-prototypes/super_agent/planning_answers.py) | [Hub worker](../../../archive/server-prototypes/super_agent/planning_hub_worker.py) 的 `step`、`reconcile` 处理工作与对账；[AthenaInbox](../../../archive/server-prototypes/super_agent/athena_service.py) 单独监听时只记录选项证据 |
| 要改飞书卡片的按钮、文字表单或上游证据 | [飞书插件](../../../integrations/feishu/channel.ts) 的 `parseClick`、`submitClick`；[上游补丁](../../../patches/) | [插件维护说明](../../../integrations/feishu/README.md) 有上游版本和原生 Hub 行为；[PhoneApprovals](../../../archive/server-prototypes/super_agent/phone_approvals.py) 管按钮授权 |

**排查“点了却没继续”**。带着同一条命令、同一张卡查是否已送达，再查回调身份和回答是否获准，最后查恢复领取。命令收件箱记录投递状态，Hub 持有卡片决定，规划账本消费获准的回答。飞书自由文字可补充需求；执行授权需要精确的选项和身份绑定。生产入口默认 HOLD，调试使用离线夹具。

**验证**（仓库根目录，飞书插件使用 Node 24+）

```sh
python3 -m unittest tests.test_command_inbox tests.test_control_dir_pinning tests.test_control_strict_parsing
node --test integrations/feishu/channel.test.ts
# 归档前的服务器规划测试在 archive/server-prototypes/tests/，不再纳入现役 CI。
```

[服务启动参数与开关](../../../super_agent/README.md#entry-points) · [规划保持暂停的验证](../../hold-proof.md) · [资源入库卡](../server-resources/agent.md)
