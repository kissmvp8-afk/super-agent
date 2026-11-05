# 本地规划 worker 协议接线

`super_agent/planning_hub_worker.py` 将 LocalPlanningWorkbench 接到注入 client 的原中台 `work`/`result` 协议，默认关闭。不是新消息通道，不 fork CLI，不处理原始 Lark 回调。

## 现有接线

1. 原来源把任务编号作为 subject 发给专用规划规则；这一步仍复用已有 event transport，当前 bridge 不另发来源事件。
2. `step(claim_id=...)` 不预选 command/key，先持久记 claim，再调用 `client.work(claim,wait=0,running=[],capacity=True)`。
3. 领取真实 job 后核对 run、固定 rule、安装配置 source/type 白名单和 task subject，再按 task_id 找本地任务。无答案轮按本地策略挑选第一个未问的需求；有答案轮按 about 精确找到问题，不依赖队列顺序。一旦映射完成才一次性准备原协议 ask，通过 `client.result(run,token,body)` 提交。原插件负责卡片和按钮，原 hub 负责 answerers/ref。
4. 回答接续轮由 context.answers 判断；允许同一任务的多个不同问题答案，经进程内受信引用交给 LocalPlanningWorkbench，在一个 SQLite 事务内整批记决策与领取恢复。任一答案或恢复失败，整批回滚。随后向 hub 提交本轮结束回执。自由文字仍为草稿，不是批准。

每轮仅接受一个固定规则下的单个 task lane；多个本地任务可乱序领取，多问题可乱序回答。安装规则必须按 task subject 分 lane（配置 parallel），并为该桥接提供专用 worker 队列；专用队列不保证任务顺序，因此绝不在 work 调用前选任务；若领取到未在本地登记的 task 或不匹配的 rule/source/type，代码拒绝处理并要求对账，不擅自交回成功或重派。原 hub 字段不兼容时应修改受审适配或配置，不能取消身份/任务核验。

## 失败及权限边界

- 非 idle 的单问题 command/key/phase 或整批键集合只允许一次；答案恢复领取也逐问题防重，不能靠改变批次组合绕过。结果正文持久保存以便对账，run token 仅在内存。
- 先记账再调用；timeout、格式错误、拒绝项、局部数据库失败均保守保留 uncertain，不自动重试。
- 领取恢复成功但 result ACK 丢失可能已经产生本地 handoff，不能重跑。当前没有自动恢复或回执重放；需要独立查证 hub 与本地账本。
- 原 `outcome=done` 仅结束当前接线轮，不表示软件已开发、批准执行或部署。
- client 必须真实认证固定 hub；HubJobAnswers 内存引用本身不是身份认证。不得暴露 `_stage` 给模型或外部回调，不得以任意字典作生产客户端。
- 仍沿用既有本人 actor 与 identity guard，不绕过跨应用 open_id 不一致或撤销。
- 不记录 token，不传播可能含凭据的传输异常。数据库正文可能有用户问题，应使用受保护的本地文件。

## 已验证与未验证

26 项注入假 client 的本地协议测试通过：双阶段 ask→answer→恢复、默认禁用、idle、新 claim 防重放、错 rule/task、无匹配多答案拒绝、超时、重开守卫和未认证引用拒绝，并覆盖多任务/多问题乱序、source/type 假冒及非法 claim 参数。另覆盖合法双答案整批恢复、第 2 条非法导致全回滚、重复问题/card、恢复第 2 条失败回滚、整批提交超时不重发、受信引用读取失败及新旧答案混批回滚。新增合法字面 batch 标签不碰撞、旧批次账本兼容和旧单答案防重放。
命令：`python3 -m unittest discover -s tests -p test_planning_hub_worker.py -v`。

这不是运行原 hub/plugin 的全链验证，更不是实际 Lark 验证。本轮仅只读核对固定上游源码与协议，没有运行第三方原件。原源码运行缺少本次逐次批准，因此未执行，不影响上述自有代码开发测试。

后续真实原件离线验证的前置：获得运行固定 `22312e16419fc9f542a58044cfbb76f4aec80623` 上游代码的本次许可；获取并校验固定源码；隔离临时 HOME 和合成凭据，只监听 loopback；不启动模型和真实 CLI，用假 lark-cli；通过原 hub HTTP 验证 worker 领取、提交、原插件送卡、模拟回调、可信 context 和本地恢复。当前尚未提供生产 HTTP worker client，也没有把同格式 JSON 当作已认证 hub。验证完成后再判定上线适用性。

无筛选 claim 的不确定性处理：只要先前 lease 处于 claiming/working/submitting/uncertain，不能靠新 claim 再领任务；先对账。正常 acknowledged/idle 不阻碍领取下一任务。公开 step 已删除 command_id/key/phase 参数，调用方不能预选上游下一份任务。同一 task 的多答案批次已支持，不会任意挑一个执行。单答案保留 resume/decision_key；批次返回完整 resumes/decision_keys，单项字段为 None，避免调用方误用第一个结果。批次仍不是开发执行许可。


## 单 lane 隔离评估

本轮没有简单删除全局不确定 lease 守卫。现有 work 接口不能指定或排除 task lane，且 claim 在取得/验证 task 前就可能超时；此时甚至不知道哪条 lane 被领取。已知 run 也不等于仍有效的 lease，不能把结果不明的 run 冒充正在执行并靠 running 心跳续租。仅改本地判断不能证明上游不会再次给出同一 lane，或处理取消/过期状态。

要只隔离出错 lane，须先有经过验证的上游领取/取消/租约对账语义，或安装层提供真正互不共享队列的独立 worker 边界；不能以未验证的客户端参数代替。当前原型保留同一 bridge 的保守守卫，不扩大到其它独立工作台/开发任务，也未主动暂停用户开发。真实上游验证和单 lane 恢复仍待完成。


账本编码兼容：新答案轮使用 `answer_v2` phase，并将单项和批次的完整 key 集合统一排序、编码成无额外空白的 JSON 数组。合法 key 即使自身等于旧式 `batch:[…]` 也不会与批次撞键。旧 `answer` 行保持原样，不猜测它是单项还是批次；旧不确定 lease 继续触发守卫，旧已领取答案由逐问题 resume 状态防止重放。没有清除旧行或自动重置恢复状态。
