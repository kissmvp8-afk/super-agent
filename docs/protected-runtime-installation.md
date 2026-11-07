# 规则与精确取卡的受保护运行入口

## 版本与用途

本集成保留最新 main `4b08870211ebeec2a8897d4c00aa476b71c23689` 的 WebSocket 接入，以及规则/精确取卡提交 `66100f4c4851094b77d1c5fae764920f21a57d40`。
不修改或自动合并 main，不配置模型，不启动 SDK，不扫描历史任务，不重试旧激活。

安装器使用 `ProductionActiveRuntime.from_protected_hub(...)`，显式传入：

- 专用规划数据库 path，不能与 hub_db、inbox_path 或 intake_path 同路径、软链接目标或文件身份。
- 已核验的中台数据库 hub_db，以及现有已认证 HTTP 状态读取回调 read_authenticated_state。
- 精确任务 policy、既有 pairing/roles/api 和原有收件账本路径。
- 已绑定同一数据库、用户及项目的 observed ReuseCheckBinding。
- 原有 enabled、allow_send、connection_ready 等显式开关。

构造器不会发现、保存、复制或生成凭据，也不会自动读取角色文件。现有 authenticated state callback 必须由获授权的安装器供给。
该入口禁止额外传入另一个 exact_card_reader，防止两个证据来源混用。

## 完整证据适配器

ProtectedHubCardReads 只读已受保护的 SQLite 文件。验证文件身份、facts 与 projection_meta 序号一致，并完整读取 cards 和全部通道 deliveries。
它比较 HTTP 状态中的全部 open asks 与数据库中的全部 open asks，拒绝遗漏、重复、显示字段差异、超出读取上限或异常格式。
HTTP 读取前后，以及随后取得单卡 provenance 时，事实序号必须保持一致；变化即拒绝，而非自动重试。
每次状态读取只对应一次 proof 读取，失败会清除待用证据。单卡最终选择仍验证 run、task lane、source、rule、问题与初始版本。

固定上游 `stateOf` 的 cards 是全部 open cards，不是 runs 的分页列表；recentCards 与 runs 分页不会被当作可发送问题。
当前 cards/deliveries 各最多 10,000 行，超限明确拒绝，不能截断后继续。

## 安装与实际使用边界

先安装独立版本目录，校验完整文件清单，再用既有解释器跑回归和隔离 HTTP 合约。保留旧目录和当前运行账本。
不得将新源码覆盖到旧版本目录，不得为适配器更改 owner/worker/channel 权限或生成新的访问凭据。

同一 hub 的身份确认和唯一发送者/监听器锁仍由现有安装流程保证。适配器不承诺跨进程原子领取；读取完成后到发送之间仍必须排除其他发送者。
若必须新增持续凭据或扩大访问范围，应先取得明确授权，不能借本次代码接线自动实施。

现有 HOLD supervisor 不消费任务、发卡或建立 SDK 连接。仅将其工作目录切到新版本不等于真实业务流程已启用。
实际调用仍须使用一个已授权、精确选定的新任务，不复活历史卡片、不延长旧附件请求、不新增无关用户测试步骤。

## 验证方法与实证范围

    PYTHONDONTWRITEBYTECODE=1 python3 tools/run_preflight_regressions.py --all
    PYTHONPATH=.:tests PYTHONDONTWRITEBYTECODE=1 python3 -m unittest tests.test_protected_runtime_http tests.test_hub_card_evidence -v

2026-11-07 最终整合代码本地回归：768 个唯一测试通过，默认门禁与入口组 134 项通过，均为 0 失败、0 错误、0 跳过。
122 个 Python 文件 AST 解析及新增 JavaScript 语法检查通过。远程 CI 状态须独立核对。

合约使用固定上游真实 HTTP handler、reducer、SQLite、stateOf 和 SQL schema，以及本分支生产构造入口、规则门禁与发送状态机。
新增上游文件的 Git blob 与 SHA-256 记录在 fixture SOURCE.json 中，复用原 MIT 许可证。
测试覆盖问题发布、精确取卡、SDK 请求构造、答复写入、规划恢复、重复点击不重发，且全局 `/next` 调用为 0。
文件保护/替换、状态与 proof 间变化、HTTP 期间变化、跨通道历史投递、缺失分页及源/目标别名均有拒绝测试。

GitHub 搜索、Lark SDK 网络结果、用户点击与身份均为明确合成边界。此合约不发送真实消息、不连接模型，不证明服务器已部署或真实附件已收到。
服务器安装状态、真实文件联调与具体激活需另行核对并记录，不能用本地测试数字代替。
