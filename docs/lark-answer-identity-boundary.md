# Lark 中台答案身份边界：源码调查与可行接线

本文件是公开源码研究和实现边界说明，不代表已完成身份认证、真实账号绑定或上线配置。没有读取真实凭据、修改通道权限或执行 Lark 请求。

## 已核实的三条路径

原中台固定版本：`agent-autoloop@22312e16419fc9f542a58044cfbb76f4aec80623`。

1. **飞书通道**：[`plugins/feishu/channel.ts`](https://github.com/KKKKhazix/agent-autoloop/blob/22312e16419fc9f542a58044cfbb76f4aec80623/plugins/feishu/channel.ts) 的 clicked 将 `event.operator_id` 传为 `by`，将 `event.message_id` 传为 `ref`。消息由 `lark-cli event consume card.action.trigger --as bot` 取得。
2. **owner API**：[`kernel/http.ts`](https://github.com/KKKKhazix/agent-autoloop/blob/22312e16419fc9f542a58044cfbb76f4aec80623/kernel/http.ts) 的 cardAction 在非 channel 的 answer 路径要求 owner key，并强制 `by: "本人"`。这是凭据角色标签，不是经认证的自然人用户 ID。
3. **卡片链接**：同文件 cardLink 路径把持有卡片链接者的回答标记为 `by: "链接"`。它证明的是链接持有者能访问该卡片，不证明是谁点击。不得映射成原开发意向用户。

官方 [`larksuite/cli@v1.0.99/events/im/card_action.go`](https://github.com/larksuite/cli/blob/v1.0.99/events/im/card_action.go) 明确 `OperatorID` 的说明为 Operator open_id，实际赋值为 `envelope.Event.Operator.OpenID`。同版本 [`message_receive.go`](https://github.com/larksuite/cli/blob/v1.0.99/events/im/message_receive.go) 的 SenderID 也来自 sender.sender_id.open_id。该核对是源码静态研究，不是实际平台回调验收。

## 原中台保存了什么，丢了什么

[`kernel/decide.ts`](https://github.com/KKKKhazix/agent-autoloop/blob/22312e16419fc9f542a58044cfbb76f4aec80623/kernel/decide.ts) 的 answer：

- 若 supplied channel 存在，检查该通道 `answerers`（配置存在时）以及已投递消息 ref。
- `answerers` 未配置时并没有该列表限制；生产接线必须要求明确非空允许名单。
- 保存到 card 的决定仅包含 choice、answer、by、decided_at 等，没有保存本次回答的 channel/ref/app/tenant。

[`protocol/job.ts`](https://github.com/KKKKhazix/agent-autoloop/blob/22312e16419fc9f542a58044cfbb76f4aec80623/protocol/job.ts) 的 context.answers 只有 card、title、options、choice、text、about、by、at。消费者不能仅凭它还原是哪条通道、哪个应用和租户提交的回答。

channel key 是受信通道程序的凭据。持有该 key 并知道 ref 的调用方可以提交 by 字段，Hub 不再独立向 Lark 核实这个人。因此 channel key、worker key 或 owner key 都不能等同于用户身份；受信通道程序本身必须正确验证事件来源，不能把用户提供的 JSON 当作平台事件。

## 可行方案：先保留来源证据，再做持久身份绑定

需要先新增本地受信桥接层，不应通过放宽 PlanningAnswers 的字符串比较来“解决”。建议最小契约：

1. **投递关联**：受信通道把 hub 实例、channel、Lark tenant/app、hub card ID、确切已投递 message ref 和随机 question about 关联到同一记录。不能仅凭用户传入 card 数字或正文中的任务编号建立关系。
2. **认证回调证据**：已验证的平台事件入口产生不可由外部 JSON 自证的内部记录，保留 event ID、tenant/app、operator open_id、message ref、card ID、问题 about、规范化选择/文字摘要及验证来源引用。严禁保存 auth token、卡片延迟更新 token 或链接 bearer secret。
3. **持久身份绑定**：受信管理调用方在验证“原命令用户”和“中台操作者”确为同一个已授权用户后，登记两个完整限定身份及证据引用。原命令侧至少含 tenant/app/open_id，中台侧至少含 hub/channel/tenant/app/open_id。同名、同一个 open_id 字符串、共享 token 或一句 `by=本人` 均不足以建立跨应用映射。跨应用映射需独立可信身份依据，不能根据猜测或昵称创建。
4. **版本与撤销**：绑定有固定 ID、版本、建立者及时间、证据引用、当前生效/撤销状态，变更保留历史。问题派发/答案消费引用明确绑定版本；撤销、租户或应用变化均拒绝继续消费。
5. **原子消费**：在同一共享数据库事务内核对问题版本、身份绑定版本、经过验证的回调证据、实际送达 ref、卡片和完整答案摘要，再写知识及恢复记录。回调证据的单次使用与答案账本一起提交；重放只返回已有结果，换内容拒绝。保留原 by，不把它改写成原命令用户以掩盖不同应用身份。

这个设计不需要立即申请新 token 或扩大权限，但实现前必须确定实际部署的受信事件入口、通道和证据来源。凭当前裸 context.answers 字段，无法安全补出上述来源链；必须对受信 channel bridge 补证据保留，或在明确允许范围内扩展上游协议。不能把伪造 `verified=true`、一个由请求方提供的 evidence 字符串或共享 token 视为完成验证。

## 当前实现如何保持关闭

现有 PlanningAnswers 保持精确用户比较，不新增“本人”“链接”“通道”别名自动映射，不允许显示名匹配。它仍只是可信 worker 的离线内部接口，不应直接接公网、owner API、卡片链接或不保留真实来源的任意通道输入。

正式接线在没有可信来源和绑定证据时必须拒绝，不能宣称真实身份认证已通过。跨应用映射与新的认证桥接层本次未实现；没有改变现有允许范围。
