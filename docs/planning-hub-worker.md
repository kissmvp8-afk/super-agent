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
- 领取恢复成功但 result ACK 丢失可能已经产生本地 handoff，不能重跑。当前没有自动恢复或回执重放；可通过下述显式受信终态对账入口记录独立查证结论。
- 原 `outcome=done` 仅结束当前接线轮，不表示软件已开发、批准执行或部署。
- client 必须真实认证固定 hub；HubJobAnswers 内存引用本身不是身份认证。不得暴露 `_stage` 给模型或外部回调，不得以任意字典作生产客户端。
- 仍沿用既有本人 actor 与 identity guard，不绕过跨应用 open_id 不一致或撤销。
- 不记录 token，不传播可能含凭据的传输异常。数据库正文可能有用户问题，应使用受保护的本地文件。

## 已验证与未验证

26 项注入假 client 的本地协议测试通过：双阶段 ask→answer→恢复、默认禁用、idle、新 claim 防重放、错 rule/task、无匹配多答案拒绝、超时、重开守卫和未认证引用拒绝，并覆盖多任务/多问题乱序、source/type 假冒及非法 claim 参数。另覆盖合法双答案整批恢复、第 2 条非法导致全回滚、重复问题/card、恢复第 2 条失败回滚、整批提交超时不重发、受信引用读取失败及新旧答案混批回滚。新增合法字面 batch 标签不碰撞、旧批次账本兼容和旧单答案防重放。
命令：`python3 -m unittest discover -s tests -p test_planning_hub_worker.py -v`。

这不是运行原 hub/plugin 的全链验证，更不是实际 Lark 验证。本轮仅只读核对固定上游源码与协议，没有运行第三方原件。原源码运行缺少本次逐次批准，因此未执行，不影响上述自有代码开发测试。

后续真实原件离线验证的前置：获得运行固定 `22312e16419fc9f542a58044cfbb76f4aec80623` 上游代码的本次许可；获取并校验固定源码；隔离临时 HOME 和合成凭据，只监听 loopback；不启动模型和真实 CLI，用假 lark-cli；通过原 hub HTTP 验证 worker 领取、提交、原插件送卡、模拟回调、可信 context 和本地恢复。已有默认禁用的 loopback HTTP worker client，但只有自有合成协议测试，未验证真实生产接线；同格式 JSON 不等于已认证 hub。验证完成后再判定上线适用性。

无筛选 claim 的不确定性处理：只要先前 lease 处于 claiming/working/submitting/uncertain，不能靠新 claim 再领任务；先对账。正常 acknowledged/idle 不阻碍领取下一任务。公开 step 已删除 command_id/key/phase 参数，调用方不能预选上游下一份任务。同一 task 的多答案批次已支持，不会任意挑一个执行。单答案保留 resume/decision_key；批次返回完整 resumes/decision_keys，单项字段为 None，避免调用方误用第一个结果。批次仍不是开发执行许可。


## 单 lane 隔离评估

本轮没有简单删除全局不确定 lease 守卫。现有 work 接口不能指定或排除 task lane，且 claim 在取得/验证 task 前就可能超时；此时甚至不知道哪条 lane 被领取。已知 run 也不等于仍有效的 lease，不能把结果不明的 run 冒充正在执行并靠 running 心跳续租。仅改本地判断不能证明上游不会再次给出同一 lane，或处理取消/过期状态。

要只隔离出错 lane，须先有经过验证的上游领取/取消/租约对账语义，或安装层提供真正互不共享队列的独立 worker 边界；不能以未验证的客户端参数代替。当前原型保留同一 bridge 的保守守卫，不扩大到其它独立工作台/开发任务，也未主动暂停用户开发。真实上游验证和单 lane 恢复仍待完成。


账本编码兼容：新答案轮使用 `answer_v2` phase，并将单项和批次的完整 key 集合统一排序、编码成无额外空白的 JSON 数组。合法 key 即使自身等于旧式 `batch:[…]` 也不会与批次撞键。旧 `answer` 行保持原样，不猜测它是单项还是批次；旧不确定 lease 继续触发守卫，旧已领取答案由逐问题 resume 状态防止重放。没有清除旧行或自动重置恢复状态。


## 显式终态对账（默认无核验器）

`reconcile(claim_id=..., reference=...)` 处理新格式中已有 run、已验证 task 路由、rule/source 绑定的 uncertain 行，以及经过排他锁证明当前无活跃 worker 的中断行。安装方须注入 `reconciliation_verifier`，它独立认证固定 hub 和操作者/证据来源，再返回 `VerifiedHubTerminal`。类型、字典、`verified=True`、模型文字或用户提供的 JSON 都不是认证；默认不配置 verifier；新增可选本人只读验证器见 [hub-owner-evidence.md](hub-owner-evidence.md)。它仅本地合成验证，未接真实 owner/hub，不自动取得 owner key，也不更改远端。

- 逐项核对 claim、run、command、rule、source。只接受不可再次领取的终态 `done` 或 `cancelled`，不能以 `cancel_at` 取消申请代替取消完成。
- `done` 还必须证明精确本地持久结果已被接受，且没有任何拒绝项。比较的是完整解析后结果，不把本地 JSON 哈希冒充上游 JavaScript `last_result` 哈希。
- 核验前后重新比较账本快照；审计记录与改为 `reconciled_done` / `reconciled_cancelled` 在同一事务完成。失败保持隔离，传输/核验异常不透出原文。
- bridge 对账自身不发送/续租/重领/重发，不返回恢复 handoff，不重置问题/答案状态；可注入的 owner verifier 会执行明确只读的 HTTP 查询，默认未启用，尚未真实联调。终态不表示开发已完成或获准执行。
- step/reconcile 在整个操作期间持有数据库对应持久文件的 POSIX 排他 flock。活跃进程持锁时，另一 step 或 reconcile 立即拒绝，不读取终态核验证据；进程退出由 OS 释放锁，不以 PID、超时或心跳推测死亡。取得锁后，带 operation_lock=1 标记的 claiming/working/submitting 中断行可以凭独立终态证明归档，不重发。
- 未知 run、缺少已验证 task 路由或 rule/source 绑定的行、锁协议引入前的活动行、仍 claimed/queued/unknown 的远端状态、无持久结果的 done 继续隔离。旧行不猜测绑定、不自动迁移为可信，也不凭空认为旧进程已退出。
- 合法 run 在 token/route/event 校验前保存；已验证 task 映射在后续 event type 校验前保存。后续拒绝仍保留已知身份，支持严格终态归档，但不会拿未路由任务冒充本地 task。
- 只要还有任一隔离 lease，依然不调用 work。全部已确认终态后，才恢复普通领取；原 claim 和逐问题消费记录仍不能重放。没有声称实现按 lane 过滤，或允许绕过另一个未解决 lease。

对账与中断覆盖：26 项自有测试，包括正确 done/cancelled、未知 run、旧行、缺少 verifier、原始字典拒绝、来源异常脱敏、绑定/结果/状态伪证据、核验期间变化、审计失败回滚、活动状态保护、重开、其它 lease 持续阻挡，以及终态证明后独立任务继续。与 worker 共 52 项通过。新增真实自有 Python 子进程在 result 内 os._exit 的崩溃恢复、活跃进程拒绝对账、后续路由拒绝仍保留 run、未路由已知 run 保持隔离、非法 run 参数及锁协议引入前的活动行保护。

## 固定上游只读研究

核对固定 `22312e16419fc9f542a58044cfbb76f4aec80623` 的 `kernel/http.ts`、`kernel/decide.ts`、`kernel/query.ts`，SHA-256 与随附 SOURCE.json 一致。本轮仅读取源码，未运行原件。

- `http.ts:142–160`：GET `/v1/work` 会 heartbeat 并 claimNext，不能当只读对账；没有按 lane/task 排除的参数。
- `http.ts:198–210,238–244`：`/v1/state`、`/v1/stream`、`/v1/runs/{id}/why` 需要 owner key，而不是 worker key。这里只确认路由与权限，未凭空保证 state/why 响应包含足够的完整历史或终态证明。
- `decide.ts:256–279`：相同 claim 可重新颁发 held run 的 token；若 held 不存在则可领取其它 queued run。因此重发 claim 不是可靠只读查询。
- `decide.ts:390–419`：结果接受会存 last_result/last_answer；原 token 的相同结果可返回 duplicate，但本接线不保存 token，也不自动重放。终态证明须核实接受结果，不能把摘要或状态单独当作成功。
- `decide.ts:571–577`：cancel 对 claimed run 只是写 cancel_at，不是终态；不能用取消请求回复解除隔离。

后续已按固定 why 实现补上可选只读核验器，详见 [hub-owner-evidence.md](hub-owner-evidence.md)；目前仍只有本地合成验证，缺乏可证证据时拒绝，不编造查询参数或网络确定性。


文件锁使用边界：当前只在提供 fcntl/O_NOFOLLOW 的 POSIX 环境验证，不支持时整个 worker 的 step 和 reconcile 都安全拒绝操作（不是仅恢复不可用）；Windows 当前不可用。所有本地 worker 都须通过同一数据库路径和本入口操作；数据库及锁文件目录须受保护，运行期间不得移动、替换或删除锁文件。锁文件保持存在，不能用删锁文件来解封。它是本地合作进程互斥，不是对恶意文件系统修改的沙箱，也不证明远端结果；释放锁之后仍必须提供独立终态证据。


文件身份防护：bridge 初始化及操作关键节点均要求数据库是固定 inode 的普通文件且 st_nlink=1；拒绝 hardlink alias 数据库，而不是尝试按 inode 共用 sidecar，因为不同 SQLite journal 名称本身也有风险。锁文件同样须是普通文件、单链接、与数据库不同 inode；持有的 fd 与命名路径身份必须一致，关键节点检查后才写账本、调用 work/result 或采纳证据。自有回归覆盖锁硬链数据库、锁多硬链、work 中锁替换/数据库新增硬链、核验证据时新增硬链，以及真实第二进程使用 DB hardlink alias 无法绕过活跃进程锁。检查不能消除有目录写权限者在检查间隙替换文件的竞态；受保护且稳定的本地目录仍是必要前提，不宣称防御恶意目录所有者。
