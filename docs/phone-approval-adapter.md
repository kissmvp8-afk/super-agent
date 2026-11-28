# 复用原飞书插件：工作台适配准备

## 已实现与未实现

`super_agent/phone_approvals.py` 是工作台侧离线适配层，不是新飞书通道。
它为已独立审核通过的任务版本生成原协议 `Result.ask` 条目，再将原中台认证后的
`Job.context.answers` 条目记入工作台 SQLite。没有模型调用、真实发卡、凭据读取、
HTTP 服务、工作领取器或常驻监听器。此次测试使用本地假 worker 传输，不运行上游代码。

原插件继续负责发卡、更新卡片、通过官方 lark-cli 收按钮，原中台负责认证、
answerers 白名单、消息 ref 匹配及首个有效点击。不要把 CLI 原始回调交给此适配层。

固定核对版本：`22312e16419fc9f542a58044cfbb76f4aec80623`。

- [原飞书插件](https://github.com/KKKKhazix/agent-autoloop/blob/22312e16419fc9f542a58044cfbb76f4aec80623/plugins/feishu/channel.ts)
- [协议与身份边界](https://github.com/KKKKhazix/agent-autoloop/blob/22312e16419fc9f542a58044cfbb76f4aec80623/docs/protocol.md)
- [协议 Schema](https://github.com/KKKKhazix/agent-autoloop/blob/22312e16419fc9f542a58044cfbb76f4aec80623/protocol/schema.json)
- [HTTP 客户端](https://github.com/KKKKhazix/agent-autoloop/blob/22312e16419fc9f542a58044cfbb76f4aec80623/protocol/client.ts)
- [MIT 许可](https://github.com/KKKKhazix/agent-autoloop/blob/22312e16419fc9f542a58044cfbb76f4aec80623/LICENSE)，保留文本见 `licenses/agent-autoloop-MIT.txt`。此次未复制插件实现；后续随产品分发上游或其实质部分时必须携带版权和许可。lark-cli 是另行安装的工具，其许可、版本和运行依赖不由此 MIT 文件覆盖。

## 接线方式

1. 原工作领取器取得合法 run/token。工作台只对 `review_passed` 的当前 revision 调用 `prepare(task_id, purpose)`。
2. 将返回条目放进该轮 `Result.ask`，由原 worker 向 `/v1/runs/{run}/result` 交回执。这里的 `outcome=done` 仅表示提交问题的这一轮结束，绝不表示批准事项已执行。
3. 原 hub 建卡，由未修改的 `plugins/feishu/channel.ts` 推送。仅一个 listener 持有该应用的按钮事件。Lark/飞书地域配置由官方 CLI 管理，不在此另建域名或回调逻辑。
4. 用户点击后，原 hub 核验通道、回答人和消息 ref。后续合法 worker Job 的 `context.answers` 包含原 ask 的 `about`、选项和回答。
5. 可信 worker 逐条调用 `accept_answer`。它精确核对请求编号、标题、选项、回答人、任务当前版本和状态；原子写入决定及任务事件。
6. 后续执行器需要另行验证任务仍是该版本、决定的事项与执行一致、该操作在许可范围内，并沿用原事件链跳数限制。当前模块不执行任何获批操作，不创建新的 0 跳链，不重写原中台去重/投递逻辑。

`prepare` 的 `key` 和 `about` 来自持久请求 UUID，同任务、版本、事项重复调用返回相同条目。
它返回的是协议数据，不发送消息；worker 不应反复提交新 run，以免上游已关闭的相同 key 再创建卡片。
当前本地账本不能可靠判断上游发送结果；真实 worker 必须持久化 run/token 和回执字节，按原协议对账，不盲目重发。

## C1 试点：认证答复不是执行许可

认证答复、outline/work 许可、执行权能是三件不同的事，彼此都不相互蕴含：
原 hub 核验通道、回答人和消息 ref 并记录答案，只建立认证答复；HOLD/RUN、
`work_grants` 和大纲批准属于工作许可；执行许可必须另经可信本地原生确认交换签发，绑定精确操作且仅可使用一次。

- 既有 HOLD/RUN 与桌面 `work_grants` 仍是独立机制，也都与执行许可分离。本适配层不合并这些机制，工作许可绝不转换为执行许可。
- 适配层响应即使携带 `approved: true`、签发者身份、grant ID 或声称已验证的信封，也不能创建执行许可。
  有效 grant ID 只是标识符，不是持有即可使用的能力；序列化的“已验证信封”也不是执行权能。
- 真正用于启动的权能是 broker 的 `LaunchAuthority`：只存在于主进程本地内存，不可序列化，必须通过品牌校验且只能使用一次。
  它不能跨越 JSON、renderer IPC、手机消息或持久化边界；不能从上述响应字段重建。
- 不支持或有歧义的授权一律拒绝：答复、版本、范围或通道只要不能精确确定，就拒绝操作，不凭猜测执行。
  不自动重试，不采用后备批准；`accept_answer` 记账不替代可信本地原生确认交换，也不触发执行。本离线适配层不等同于手机遥控入口。

### OPEN QUESTIONS

- OPEN：已记录的飞书答复是否、以及如何到达可信本地确认交换，仍需集成决策和实际调用链来源；在此明确之前，不据此接通执行。
- OPEN：手机来源的执行许可尝试应返回何种精确拒绝文案，仍需手机路由与主进程实现中的拒绝分支及对外响应约定；本文不指定新错误码或响应字段。

## 状态和限制

- 确认记录：pending → approved / rejected。工作台任务仍保留 `review_passed`；不能把批准等同执行完成或部署成功。
- 确认只对显示的事项和精确 revision 生效，不构成永久授权，不扩大既有权限。
- 重复答案不重复记录；不同答案、不同卡片冒充同一次决定会拒绝。一张卡不能绑定两次请求。
- SQLite `BEGIN IMMEDIATE` 串行化决定写入，决定与任务事件共同提交。多线程各用独立 Workflow 连接。
- 当前适配仅覆盖审核后版本确认；需求澄清、阻塞解除、任意开发过程询问尚未实现，避免把所有小问题都卡在此流程。
- `context.answers` 来源认证由宿主负责。本地 Python 字典没有密码学来源证明，不能开放为无鉴权公网接口，不能将模型输出当作可信回答。
- 使用经过认证的原 worker 上下文是尚未连好的真实集成点。这里没有新造一个上游不存在的“创建 ask 卡”HTTP 接口。
- 默认保留原插件和原 hub，一起运行；仅复制 channel.ts 无法单独启动，它依赖 host/协议。当前 Python 工作台不声称已托管 TypeScript 插件。
- 线上手机按钮 ACK/提示异常未在本改动解决；需在授权的专用测试环境核验原插件、hub、worker 和手机全链路。

## 验证

`python3 -m unittest discover -s tests -p test_phone_approvals.py -v`

覆盖假传输、未确认不批准、批准不是执行、拒绝、同请求去重、重启重放、冲突回调、
白名单、错误卡/选项/请求、旧版本、双请求争用同卡、并发重复、任务隔离和数据库回滚。
全量命令仍为 `python3 -m unittest discover -s tests -v`。
