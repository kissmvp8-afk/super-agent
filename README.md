# Super Agent 开发工作台（框架原型）

本仓库是开发者自己使用的 Agent 开发与交付工作台的早期可运行骨架，不是交给客户使用的平台，也不是生产版。当前 Python 标准库实现不依赖外部网络或模型。

## 知识库与模型模块入口

六类是逻辑分类，不是六个新仓库或已部署数据库。新 Agent 的代码与交付文档放在 super-agent 之外的独立私有项目仓库。

- [六类知识库总说明](knowledge/README.md)：位置、权威来源、数据边界及规划/开发行动前三处必查。
- [模型模块总入口](docs/model-modules/README.md)：职责、架构导航、交接材料、8 hops 与 8 次审核的区别。
- [规划模块](docs/model-modules/planning/README.md)：需求澄清、三处检索、模块计划和验收条件。
- [开发模块：Opus5.5](docs/model-modules/development/README.md)：授权范围内实现、测试和修复。
- [独立审核模块：GPT-6.1 Sol](docs/model-modules/review/README.md)：核验固定版本和证据。
- [资源研究模块：Gemini](docs/model-modules/resource-research/README.md)：每周候选介绍，由用户决定收录，已移出界面检查职责。

这些是目标分工与文档入口，不代表真实模型、每周扫描、资源机器人或窗口启动加载已经接通。模型与推理强度由用户人工选择和核对。代码中保留的 visual 角色和示例路由属于较早的模拟设计，不是当前 Gemini 职责或已启用链路。

本页及架构文档说明仓库组件与验证边界，不是服务器实时状态面板。实际运行状态须以对应服务及版本的证据核验。

## 已实现

- 本地项目初始化流程：以模拟或显式注入的仓库提供者，将新需求、私有仓库绑定、模块化计划和开发任务登记串起来，跨步骤用固定标识恢复；显式启用后可建立隔离的本地空 Git 目录，不自动克隆、推送或运行开发。
- 本地 SQLite 任务与审核账本：固定代码哈希、原文报告、幂等回执、审核记录；8 次正式审核上限是暂定口径。第 8 次未通过仅限制该任务继续送审，标记等待用户，不暂停不相关任务。
- 本地持久交接队列：保留原始字节及摘要、绑定任务和版本、识别重复事件、串行领取；结果不明时不自动重发，需人工核实并记录恢复依据。角色标签不是身份认证。
- 本地二进制制品存储：保留原字节、摘要校验、拒绝部分路径和符号链接错误；非生产级文件隔离方案。
- 作用域知识与决策记录：来源、确认状态、版本历史和显式授权上下文；全局作用域仅限当前租户；可在明确作用域中做关键词搜索，默认返回当前确认记录。搜索结果仅供核验，不自动成为适用授权。调用方上下文需要可信认证层生成，目前并未实现认证或用户界面。
- GitHub 私有仓库创建接口与持久化登记：默认关闭，提供模拟测试与可选 REST 客户端；明确拒绝接管同名仓库、重复创建和不确定结果下盲目重试；尚未在真实账户中联调，也未自动初始化、克隆工作区或提供认证配置。
- 模块化计划与成熟模块目录：可先登记无代码版本的候选模块，完成后附固定版本和证据再登记为已验证；可以按明确授权范围搜索和独立审批推广元数据。证据、依赖版本目前是调用方的声明，未自动核实。
- 本地工作目录初始化：已验证仓库绑定后可在受保护根目录建立离线 Git 目录，拒绝部分路径重定向和不匹配已有目录；目前仅 Linux `/proc` 环境测试，不 clone/push，不能视为沙箱或身份认证。
- 本地因果链账本：持久化事件父子与 0–8 跳，阻断第 9 跳；仅可信调用方负责校验真实因果与证据，尚未接入上游 dispatch，不是身份或权限系统。
- 默认禁用的持久事件派发桥接器：将因果链账本与上游 HTTP 客户端接口连接，由持久父事件生成 hops、核验固定事件摘要、发送前领取并阻止重复发送；超时或无效回执隔离，不把入队视为执行完成。仅注入模拟传输测试，未启用真实派发或调度器。
- 本地 Git 版本检查：观察完整 commit、HEAD 与已跟踪文件状态，但不提供原子快照或真实审核隔离。
- 规则匹配：精确事件类型到开发、审核或视觉角色的预设配置引用；缺失或重复匹配拒绝派发，不启动模型。
- agent-autoloop 接口：默认关闭的本地模拟边界，以及对照官方 POST /v1/events 协议编写的回环 HTTP 客户端；令牌由调用方仅在内存提供。已在隔离临时目录与固定版本上游真实中台验证事件 HTTP、模拟任务领取与回执；未连接真实 Agent、飞书或客户账号，跨进程跳数和去重需另行实现。
- 开发、审核和视觉执行器接口：仅支持显式注入的模拟执行器，不启动真实模型。提供本地模拟全流程示例。
- Python CLI 可登记任务、提交版本、记录人工/模拟审核报告和查询状态；并不运行 Claude、Codex 或 Gemini，也不会实际检查代码 SHA 是否存在。

## 运行和测试

需要 Python 3.10+。在仓库目录执行：

    python3 -m unittest discover -s tests -v
    python3 -m super_agent --help
    python3 -c "import tempfile; from super_agent.demo import run_demo; d=tempfile.mkdtemp(); print(run_demo(d))"

CLI 示例（模拟哈希，不代表实际 Git 提交或真实审核）：

    python3 -m super_agent --db /tmp/super-agent-demo.sqlite3 create demo '示例任务'
    python3 -m super_agent --db /tmp/super-agent-demo.sqlite3 submit demo aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
    python3 -m super_agent --db /tmp/super-agent-demo.sqlite3 status demo

避免在仓库内存储数据库、客户资料、密钥和审核私有报告。报告可能含敏感信息，SQLite 文件和制品目录需自行保护。作用域控制仅是库级检查，不提供登录认证、进程隔离或多租户安全保证。

## 尚未实现

任务账本与交接队列跨数据库事务/恢复整合、真实 GitHub 建仓联调、自动认证克隆/推送、模块目录与实际模型工作流联动、真实 Agent 和端到端 agent-autoloop 联调、持久化跨进程跳数追踪、规则与 8 跳兼容性、真实 Claude/Codex/Gemini 会话、审阅身份认证、只读沙箱、Feishu、客户隔离的端到端访问控制、客户服务器部署与恢复、真实模型预设配置与用量记录、Windows/macOS 验证。未经这些工作，不得用于生产或处理客户真实资料。模拟报告可以标记 review_passed，它仅是账本状态，不是独立审核、产品验收或部署许可。

8 轮的定义目前按“一个固定版本一次正式审核”实现，是尚待用户确认的设计假设；并非已确认的业务口径。8 次审核不等于 agent-autoloop 事件链的 8 hops，本项目的 adapter hop 是本地模拟协议而不是对上游行为的证明。

## 架构

详见 [docs/architecture.md](docs/architecture.md) 、[docs/upstream-validation.md](docs/upstream-validation.md) 和 [docs/feishu-validation.md](docs/feishu-validation.md)。原项目与借鉴：
- [agent-autoloop](https://github.com/KKKKhazix/agent-autoloop)，MIT。实际对接待验证，本仓库未复制源码。
- [DeepSeek dsh-superagent-prototype](https://github.com/deepseek-ai/dsh-superagent-prototype)，MIT，研究原型。仅参考任务、授权、执行分离；未作为运行依赖。

用户选择保留上游原生 8 hops，不通过重置事件链或隐藏循环绕过；不另设模型调用次数上限，按预设配置选择模型与强度。8 次审核是最高上限且不保证达到，精确口径仍待确认。当前不自动执行任何真实模型。

手机确认的原插件复用适配：见 [docs/phone-approval-adapter.md](docs/phone-approval-adapter.md)。当前完成离线 ask/answer 与任务版本绑定测试，未接通真实 worker 或上线飞书通道。
