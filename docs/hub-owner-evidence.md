# 本人只读终态证据验证器

`super_agent/hub_owner_evidence.py` 是默认关闭的本地协议实现，不是已连接真实 hub 的证明。本轮只通过 GitHub 连接器读取固定源码，运行自有 Python 和合成数据；没有执行第三方原件、接触真实 hub/账号或使用真实凭据。

## 上游实际提供什么

固定提交：`22312e16419fc9f542a58044cfbb76f4aec80623`。

- [kernel/state.ts](https://github.com/KKKKhazix/agent-autoloop/blob/22312e16419fc9f542a58044cfbb76f4aec80623/kernel/state.ts)：stateOf 每页 60 条（额外读取一条判断分页），首页还并入 active runs。展示 run 不含 claim、issued、last_result、last_answer，events 仅最近 20 条。状态页和分页缺席均不足以做严格终态对账。
- [host/runtime.ts](https://github.com/KKKKhazix/agent-autoloop/blob/22312e16419fc9f542a58044cfbb76f4aec80623/host/runtime.ts)：why(id) 按 projection_refs 取该 run 全部历史事实，再加入引用的规则版本、events/cards 事实，按 seq 升序返回完整数组；不存在时抛 NotFound。safeFact 仅删 keys 表变更，不删 run 的 claim/issued/last_result/last_answer。每个 change.row 是完整行，不是需要猜测的增量字段。
- [host/server.ts](https://github.com/KKKKhazix/agent-autoloop/blob/22312e16419fc9f542a58044cfbb76f4aec80623/host/server.ts)：stream 是持续 SSE，逐 fact 输出 id/event/data，并无“当前完整终态快照已结束”的边界。截断流或只看最后一条不能证明完整 why 历史，本实现不接 stream。
- 既有固定 http.ts 明确 state/stream/why 都 require owner；GET why 成功为事实数组，404 是不存在错误而非“未执行”证明，401/403/409/500 等非 200 都拒绝采信。
- 固定 decide.ts finish 在解析 result 前对 `JSON.stringify(given)` 做 SHA-256，持久化 last_result；最后将拒绝项 JSON 写入 last_answer，并保存原 issued 为 last_issued。done 状态不代表所有附属动作被接受，必须同时检查 last_answer。

此次新读三个文件的 Git blob 校验均与固定 tree 一致：

- kernel/state.ts：`1f1d9641edc3147776bad2aca19cbf53faa423e3`
- host/runtime.ts：`1250ec9fa3cdcd880cc4b8d2959beff3fd614c78`
- host/server.ts：`45e83f18a91501fce8bca851d37795c79e053fd0`

## 最简实现与限制

`HubOwnerHTTP` 仅允许代码内固定的 GET /healthz 和 GET /v1/runs/{正整数}/why，没有写入、领取、续租、取消或提交接口。只允许显式 loopback 地址；owner token 由调用方提供，仅在内存，不发现、不保存、不打印。禁用重定向及代理；限制读取大小、socket inactivity timeout、JSON 重复键/非有限数/深度，并拒绝任何非 200。urllib 的 timeout=10 仍仅是 socket inactivity 限制。因此 reader 另设覆盖 healthz+why 的统一调用方 deadline（默认 10 秒，最长 60 秒），把纯 HTTP 读取放在专用 daemon 线程，调用方等待到截止即拒绝证据并退出对账释放本地锁。该截止不等于远端 HTTP 已取消，也不是操作系统硬实时保证；底层慢速读取可能仍在进行。每个 reader 最多一个未完成读取，旧读取实际结束前拒绝下一次读，不自动重试。后台线程不接触 SQLite、不执行验证或对账，迟到结果只丢弃，不能改状态。禁止把整个 reconcile 放到超时后台线程，避免迟到写入。healthz 必须报告完整固定 commit；dev 或其它版本均拒绝。健康检查不是身份认证，本地 hub 进程和端点仍须安装方独立确认可信。

`OwnerTerminalVerifier` 的 reference 只能是已有本地 claim ID，不能是远端事实字典。它通过受信 reader 取得完整 why 响应，核对：

1. 事实版本、严格递增 seq 和完整行结构；取目标 run 最后的完整行，不能忽略后来的非终态。
2. 原 claim、run、task lane、规则和规则版本配置，配置中的 source/agent/worker，关联事件的 source/subject。缺配置、缺 claim、缺事件、跨任务混合都拒绝。
3. done 必须有本地持久 result、finish 事实、已失效的 issued、匹配的 last_issued，以及精确 last_result 和 last_answer='[]'。
4. cancelled 只支持保存相同 claim 绑定的已完成取消 receipt：finish、issued=null、last_issued、空 last_answer 与合法摘要都必须存在。它只证明当前 lease 终止，不宣称本地 result 已被接受，也不返回 handoff。清除 claim 的 stopRun/retry 分支不支持；仅 cancel_at 或非终态不能放行。

摘要计算严格限定在现有 HubWorkerHTTP 的排序键、纯字符串/list/dict 规划结果子集；先按实际 HTTP 传输键序复现紧凑 JSON.stringify，再计算 SHA-256，不是直接散列带空格的本地 JSON。不是通用 JavaScript 数值/整数键序列化器；不支持任意结果扩展或不同客户端编码，匹配不了即隔离，不猜测成功。

验证器只生成证据对象，不改本地状态。实际解封仍由 PlanningHubWorker.reconcile 持文件锁、复核快照并原子写审计；未知 run、活动进程、旧无绑定行和其它未解决 lease 守卫不变。审计只记 run/seq 引用，不保存 owner token 或整份上游事实。配置引用的 worker_name 必须来自可信安装信息，不能由模型任意提供。

这轮测试使用注入的合成 HTTP opener/reader，无真实网络连接，不代替固定原 hub 的运行联调，也没有证明真实 owner 权限已经配置。

验证命令：`python3 -m unittest discover -s tests -p test_hub_owner_evidence.py -q`。


20 项自有 owner 证据测试通过，另验证整次读取截止覆盖两次请求、超时对账锁可重新取得、未完成读取不再发第二批请求、迟到事实不解封且无审计写入。healthz 若在截止后才返回，不再启动后续 why 请求；读取虽然及时结束但调用方观察时已超 deadline，也拒绝采信。测试以合成阻塞 opener 实现，不运行第三方或连接真实服务器。永久卡住的底层读仍可能占用一个 daemon 线程和其 socket；不会占用对账锁或自动创建更多线程。该边界是有限资源隔离，不宣称强制取消网络 I/O。


2026-11-06：统一绝对截止时间同时传入只读线程，在 healthz 前与 why 前分别检查。不能仅依靠调用线程设置 abandoned：若调用线程暂未被调度，healthz 返回时可能已经超时但标志仍未设置。新增可控时钟测试复现旧版超时后仍发第二个请求，修复后只发 healthz；线程启动时已经到期则连 healthz 也不发。仍不声称能取消已进行的网络读取，也不改变对账授权或模型配置。
