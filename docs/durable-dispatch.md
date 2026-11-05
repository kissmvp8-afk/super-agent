# 持久事件派发桥接器

`super_agent.dispatch.DurableEventDispatcher` 是默认关闭的库级接口，连接现有 `LineageLedger` 与 `EventsHTTPTransport.submit_event` 协议，不启动模型或自动运行任务。

## 调用顺序

1. 可信入口单独核验真正的新需求，再创建 root；桥接器不创建 root。
2. 可信调度器确定真实父事件，调用 `prepare(parent_event_id=..., event=...)`。事件不得带 hops；桥接器从持久父事件生成 hops，持久记录固定内容，返回待发事件。
3. 保存返回的原事件。显式启用后调用 `submit(event)`，先校验事件 ID、摘要、目标、跳数，再提交领取事务，最后调用传输。
4. 成功回执只代表 accepted 或 duplicate，不是执行成功。后续执行证据必须由可信集成独立核实，才能 reconcile 为 completed 并继续因果链。

第 9 跳拒绝，重启不清零。prepare 重复身份拒绝，不会重新创建。pending 可在重启后提交；claimed、uncertain 和已接受事件不会由本桥接器重新发送。超时、无效回执、传输异常一律保守记为 uncertain，异常原文不入库；进程中断可能保留 claimed。不得用清库、换 ID 或新 root 消除不确定状态。

## 边界

- 本地事务不能与远程接收原子提交；远端已接受而本地尚未记录的故障窗口仍存在，采取隔离而非自动重试。
- 调度器必须校验真实因果父节点。传入任意旧 root 仍可能伪造较浅深度，此桥接器不是认证/授权边界。
- transport 是显式注入的可信对象。默认禁用仅阻止发送，不阻止 prepare 本地登记。使用实际 HTTP 客户端时，客户端自身也需要显式启用和凭据。
- 不核验外部执行证据，不实现消息消费者、模型会话、自动调度、权限系统或生产部署。
- 本轮只验证假传输与本地 SQLite；未运行真实中台、模型、GitHub、Lark 或客户服务器链路。

测试：`python3 -m unittest tests.test_dispatch -v`，全量：`python3 -m unittest discover -s tests -v`。
