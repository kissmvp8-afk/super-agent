# 原中台 worker 的最小 HTTP 客户端

`HubWorkerHTTP` 对接原 work/result 协议，可直接作为 PlanningHubWorker 的注入 client。默认关闭，必须显式提供 base_url 和启用开关。复用现有 event transport 的目标限制，仅允许 http loopback；localhost 规范化为 127.0.0.1，不解析 DNS，不允许用户信息、额外 path/query/fragment。没有代理、重定向或自动重试。

worker key 由调用者提供，只用于 GET /v1/work；POST /v1/runs/{run}/result 使用调用者给定的 run token。凭据不读环境、不落盘、不记录、不放进错误文本。启用代码开关不代表用户批准真实外联。

work 支持 claim/wait/running/capacity。result 有意只支持本规划模块生成的 outcome、summary、ask 子集，不接收任意模型 events/resolve/later。请求体限 64 KiB、响应限 1 MiB，重复 JSON key、非有限数字、畸形响应拒绝。HTTP 4xx 是明确拒绝；5xx、重定向、timeout、缺失/畸形 ACK 都按结果未知处理，交由已有持久 worker ledger 对账。这里不替调用方决定何时重发。

loopback HTTP 不证明远端身份，也不能抵御同机恶意进程占用端口；部署需可信本机 hub/进程隔离。此客户端不支持远程 TLS 接线，不放宽为公网明文。原 hub 仍必须验证 channel answerers、已送达 card/ref 与 worker 身份；当前代码没有实现 Lark 身份认证。

验证：`python3 -m unittest discover -s tests -p test_hub_worker_http.py -v`，17 项本地自建假 HTTP 服务器测试通过，实际经过 urllib/socket，覆盖query编码、两种token区分、默认关闭、目标限制、302、403、500、超时、畸形/重复key/超长JSON、错误schema和输入拒绝。

未验证：固定原 hub 的真实互通、原插件和假 CLI 全链、真实 Lark、远程部署。没有执行上游第三方代码。固定原件隔离运行仍需要本次批准。

复核补强：任何非 200 且非 4xx 的 HTTP 状态（含 201/202/204/206）均视为未知；递归拒绝非有限数（含 1e999 溢出）、无效 Unicode 和超过 64 层嵌套。核验本接线实际消费的 event/answer 字段和 rejected 成员，覆盖完整示例 Job 的通过测试及 64 KiB 请求限制。尚不是整个上游 JSON Schema 的通用验证器，未逐字段验证未消费的 agent/timer/open 等元数据，不能据此声称全部 schema 已核验。

可选 opener 仅供受信测试/宿主依赖注入；恶意 opener 能自行联网并绕过标准 opener 的无代理/无重定向行为，不能把注入参数暴露给不可信输入。urllib timeout 是 socket 操作超时，不是整个请求绝对截止，慢速分段响应可能延长总耗时。客户端自身不做并发互斥或持久去重，必须由 PlanningHubWorker 账本或等效受审宿主管理。
