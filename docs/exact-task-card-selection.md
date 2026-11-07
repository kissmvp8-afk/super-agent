# 通用入口按任务精确取卡

## 改动与兼容

本改动基于 `feat/rules-preflight-20261107` 的 `b9314a693fc716030e52e5b606e1a6665b33fa0b`。
`ProductionActiveRuntime` 不再通过全局 `/v1/cards/next` 取卡，避免领取历史卡片更新或其他任务的卡片。
它改用安装器显式注入的 `ExactTaskCardReader`。只读构造不发送请求。

- 新参数 `exact_card_reader=None` 保留已有关键字参数兼容性。
- `allow_send=False` 可继续构造；没有读证据配置时，即使后来打开发送开关也不会退回全局队列。
- `allow_send=True` 必须提供已启用的 `ExactTaskCardReader`，否则在创建传输和工作台之前拒绝。
- 不改凭据、模型配置、生产服务、已有激活状态或主线。此提交不是部署记录。

## 证据接口

可信安装代码构造 `ExactTaskCardReader(read_state=..., read_card_proof=..., enabled=True)`。
这两个回调不是用户 JSON 或模型可调用的授权入口，必须固定到同一个已认证中台。

1. `read_state()` 返回完整、未截断的 canonical 状态对象，其中 `cards` 为列表。
2. `read_card_proof(card_id)` 返回且仅返回 `card` 和 `deliveries` 两个键。
   `card` 是实际原始 cards projection；`deliveries` 是该卡片跨所有通道的全部投递 projection。
   缺失、不可访问、分页未读完或过滤后的证据必须抛错，不能用空列表代替。

选择器核对唯一当前 claimed 问题、已 acknowledged 的 question run、command、question key、rule、source、run ID 和 task lane。
显示标题、正文和选项必须一致，raw `about` 必须匹配本地问题。
canonical 若带 `about` 也必须一致；固定上游版本的 `cardView` 不带该字段时，只从已验证 raw projection 补入返回副本。
原始 card 没有 `ref` 字段，这是上游 schema，不应当补造投递证明。

仅接受初始整数版本 1。排除历史、已回答、重复匹配、已排除卡片、任何本地发送尝试、身份绑定、答案或未完成的发送准备。
只要发现任何 delivery projection，即便 `tries=0` 或 `ref=null`，也必须核查，不再发送。
因此 canonical `ref=null` 从不单独证明“未投递”。

## 发送与恢复边界

读取证据不修改中台、不领取全局队列、不伪造发送回执。SDK 发送前仍先写入持久发送尝试。
读取、发送或回执结果不明时保留已有隔离状态；不重置激活、不自动重试、不重放旧问题。
最终 sender 仍核对当前本地问题版本。

这不是跨进程原子领取。安装前必须确认既有唯一发送者和唯一监听锁继续有效，禁止独立全局 channel consumer 并行投递。
两次读取与实际发送之间仍有并发写入窗口；无法保证独占时，不能启用发送，须先接入中台原子任务领取/回执协议。
本分支不新增 owner 权限、不分发凭据，也不自动安装读取适配器。

## 验证

需要 Python 3.10+。完整兼容回归使用已安装的 `lark-oapi==1.7.5`，真实上游 schema 回归需要 Node 24+。

    PYTHONDONTWRITEBYTECODE=1 python3 tools/run_preflight_regressions.py --all
    PYTHONPATH=.:tests PYTHONDONTWRITEBYTECODE=1 python3 -m unittest tests.test_planning_exact_card -v

2026-11-07 最终代码回归：740 个唯一测试通过；取卡专题 31 项、默认门禁与入口组 116 项通过，均为 0 失败、0 错误、0 跳过。
Python AST 与新增 JavaScript 语法检查通过。远程 CI 状态须另行核对，不能将本地结果写成 GitHub 检查通过。

测试直接执行仓库已固定并有来源校验的上游 reducer、内存 SQLite 和 `cardView`，未手工仿造 raw card 字段。
它验证真实初始 projection 可进入 sender，且真实 `nextCard` 产生的 `ref=null` 投递尝试必须被拒绝。
其他测试覆盖构造前拒绝、无全局队列回退、证据不完整、历史卡片、歧义、来源错误、可变副本隔离、发送前持久化和禁止重试。
服务身份、SDK 发送结果和用户点击仍为合成边界；这些测试不等同真实飞书或真实 Agent 验收。

部署迁移须独立核对读取适配器完整性、同一中台绑定、独占发送与未完成激活，不重新开启用户测试窗口。
已有服务未切换，因此本提交不需要生产回滚；未来部署须保留原代码和账本，不能靠重发旧卡实现回滚。
