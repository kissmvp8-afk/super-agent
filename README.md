# Super Agent

Super Agent 是一个**桌面端 AI 多智能体工作台**（Electron + 本地 Python 后端）：用「楼层」组织需求，由总管拆分任务，调度 Claude / Codex / Gemini 等助手协作，并自动积累经验。公开安装包见本仓库的 [Releases](https://github.com/kissmvp8-afk/super-agent/releases)（2.0 起；更早的 0.4、0.5 在 [super-agent-releases](https://github.com/kissmvp8-afk/super-agent-releases)），桌面端自带版本检查与 SHA-256 校验下载。

## 快速开始（桌面端）

    cd desktop && npm ci && npm start       # 需要 Node 24+、Python 3.10+、git
    cd desktop && npm test                  # 桌面端测试（在 desktop 目录里跑）
    python3 -m unittest discover -s tests -v

安装与打包（Windows / macOS）见 [docs/desktop-installer.md](docs/desktop-installer.md)，开发约定见 [CLAUDE.md](CLAUDE.md) 与 [desktop/README.md](desktop/README.md)。

演进施工基线见 [docs/evolution-baseline.md](docs/evolution-baseline.md)，逐 PR 验收标准（DoD）与 `Yu-Gong` 跨仓契约见 [docs/evolution-dod.md](docs/evolution-dod.md)。

## 代码地图

从你要改变的用户行为选一行。每个链接都打开该模块的 `agent.md`，里面按功能单元列出源码、可搜索的函数或动作名，以及验证该行为的测试。

**划分依据**是“谁负责作决定、谁保存结果”。例如，调研层核对论文出处，研究层记录实验，写作层决定这些证据能支撑哪一句话。同一功能跨 Electron、Python 和页面时按一条调用链来读。遇到桌面和手机都显示错的数字，先查负责这个数字的模块；只有一端显示错，再看对应的客户端。

例如，“没给 DOI 就停了”从「调研与文献」里找“没给 DOI 或检索词”；“实验做完了，论文却引用错数字”从「写作、论文证据与导出」里找“文献和实验数据从哪里来”。

### 产品功能

| 要找的功能 | 这个模块负责什么 |
| --- | --- |
| [小区、项目与总管](docs/modules/district/agent.md) | 首页提想法、灵感箱、补充或新建需求、项目简报、公告栏和待办 |
| [楼层、交接与例行运营](docs/modules/floors/agent.md) | 建层、楼层对话、执行员、跨层递单、交接包、重开和定期任务 |
| [聊天室记录与迁移](docs/modules/room-log/agent.md) | 总管与层的统一消息、固定递单事件、历史翻页、旧数据备份与降级 |
| [设计稿存档与版本墙](docs/modules/design/agent.md) | 位图版本、并列方案、图钉、聊天互跳和对比选择 |
| [作品](docs/modules/works/agent.md) | 各项目交付的网页、论文、曲线、设计稿摆在一页，点开就用，公开成链接或存成一个文件 |
| [开发、验收与交付](docs/modules/build/agent.md) | 接手代码、大纲、按模块做和审、工作副本、预览、交付与 GitHub PR |
| [调研与文献](docs/modules/survey/agent.md) | 生成检索词、寻找论文和数据集、读取公开资料、评估来源与调研结论 |
| [研究实验与训练](docs/modules/research/agent.md) | 一键建课题、方向办公室、实验协议、训练机槽位、轮次指标、回头调研与模型取回 |
| [写作、论文证据与导出](docs/modules/writing/agent.md) | 逐章写审、核对主张与实验数字、处理证据不足、生成 Markdown、LaTeX 和 PDF |
| [AI 派活、预算与授权](docs/modules/dispatch/agent.md) | 哪家 AI 规划、执行或点评，如何按难度选模型、续接会话、核算用量与处理授权 |
| [专家、记忆与公共库](docs/modules/knowledge/agent.md) | 专家标准和口味、Obsidian 笔记、经验复用、保安巡查、清理归档与对外分享 |

### 客户端与工程工具

| 要找的功能 | 这个模块负责什么 |
| --- | --- |
| [桌面界面与交互](docs/modules/desktop-ui/agent.md) | 窗口页面、楼和办公室、浏览器小窗、终端、样式与动效 |
| [手机端与远程连接](docs/modules/mobile/agent.md) | 手机页面、配对和动作、手机通知、Android 壳及 Tailscale 通道 |
| [桌面启动与本地运行环境](docs/modules/desktop-runtime/agent.md) | 单主实例、页面到主进程的 IPC、Python 后台、私有设置、日志与诊断 |
| [测试、安装与版本更新](docs/modules/release/agent.md) | 选测试入口、打包、检查已安装应用、应用内检查版本和下载 |
| [部署与运维工具](docs/modules/operations/agent.md) | 服务端健康检查、清点部署内容、查日志、备份和恢复 |

### 早期服务器原型（HOLD）

| 要找的功能 | 这个模块负责什么 |
| --- | --- |
| [指令、规划与飞书审批](docs/modules/server-planning/agent.md) | Hermes 收指令、Athena 规划、Hub 交接、卡片身份与审批门禁 |
| [资源收集、审核与入库](docs/modules/server-resources/agent.md) | 搜集候选、去重、审查队列与发布资源索引 |
| [任务账本、制品与附件](docs/modules/server-workflow/agent.md) | 离线开发流程、交付件、Heracles 附件隔离、事件路由和派发 |

桌面端通过标准输入输出调用的 Python 账本在「开发、验收与交付」。服务器原型也使用 `super_agent/` 下的代码，有独立的运行入口和测试。下文保留该原型的实现记录。

## 早期服务器原型（搁置）

本仓库是开发者自己使用的 Agent 开发与交付工作台的早期可运行骨架，不是交给客户使用的平台，也不是生产版。当前 Python 标准库实现不依赖外部网络或模型。

### 已实现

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

### 运行和测试

需要 Python 3.10+。在仓库目录执行：

资源审核的隔离演练及完整测试还需要 Linux `/proc/self/fd`、动态链接 SQLite 3.31+ 的 Python、Node 24+ 和 git。
静态内置且未导出 SQLite VFS 的 Python 会明确拒绝演练；可用系统 Python 建立独立虚拟环境。
这项能力检查只用于演练，生产普通数据库连接保持原接口。详见 [隔离演练说明](docs/server-reconciliation-20261110.md#六隔离演练)。

    python3 -m unittest discover -s tests -v
    python3 -m super_agent --help
    python3 -c "import tempfile; from super_agent.demo import run_demo; d=tempfile.mkdtemp(); print(run_demo(d))"

CLI 示例（模拟哈希，不代表实际 Git 提交或真实审核）：

    python3 -m super_agent --db /tmp/super-agent-demo.sqlite3 create demo '示例任务'
    python3 -m super_agent --db /tmp/super-agent-demo.sqlite3 submit demo aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
    python3 -m super_agent --db /tmp/super-agent-demo.sqlite3 status demo

避免在仓库内存储数据库、客户资料、密钥和审核私有报告。报告可能含敏感信息，SQLite 文件和制品目录需自行保护。作用域控制仅是库级检查，不提供登录认证、进程隔离或多租户安全保证。

### 尚未实现

任务账本与交接队列跨数据库事务/恢复整合、真实 GitHub 建仓联调、自动认证克隆/推送、模块目录与实际模型工作流联动、真实 Agent 和端到端 agent-autoloop 联调、持久化跨进程跳数追踪、规则与 8 跳兼容性、真实 Claude/Codex/Gemini 会话、审阅身份认证、只读沙箱、Feishu、客户隔离的端到端访问控制、客户服务器部署与恢复、真实模型预设配置与用量记录、Windows/macOS 验证。未经这些工作，不得用于生产或处理客户真实资料。模拟报告可以标记 review_passed，它仅是账本状态，不是独立审核、产品验收或部署许可。

8 轮的定义目前按“一个固定版本一次正式审核”实现，是尚待用户确认的设计假设；并非已确认的业务口径。8 次审核不等于 agent-autoloop 事件链的 8 hops，本项目的 adapter hop 是本地模拟协议而不是对上游行为的证明。

### 架构

通用 Athena 入口按任务精确取卡的接口、回归与部署边界，见 [docs/exact-task-card-selection.md](docs/exact-task-card-selection.md)。
完整受保护证据读取与规则门禁接线，见 [docs/protected-runtime-installation.md](docs/protected-runtime-installation.md)。

详见 [docs/architecture.md](docs/architecture.md) 、[docs/upstream-validation.md](docs/upstream-validation.md) 和 [docs/feishu-validation.md](docs/feishu-validation.md)。原项目与借鉴：
- [agent-autoloop](https://github.com/KKKKhazix/agent-autoloop)，MIT。实际对接待验证，本仓库未复制源码。
- [DeepSeek dsh-superagent-prototype](https://github.com/deepseek-ai/dsh-superagent-prototype)，MIT，研究原型。仅参考任务、授权、执行分离；未作为运行依赖。

用户选择保留上游原生 8 hops，不通过重置事件链或隐藏循环绕过；不另设模型调用次数上限，按预设配置选择模型与强度。8 次审核是最高上限且不保证达到，精确口径仍待确认。当前不自动执行任何真实模型。

手机确认的原插件复用适配：见 [docs/phone-approval-adapter.md](docs/phone-approval-adapter.md)。当前完成离线 ask/answer 与任务版本绑定测试，未接通真实 worker 或上线飞书通道。

服务器现状核实、源码对账和资源审核队列的恢复逻辑见 [docs/handoff-verification-20261110.md](docs/handoff-verification-20261110.md) 与 [docs/server-reconciliation-20261110.md](docs/server-reconciliation-20261110.md)。这些是仓库内的代码与本地测试记录，不是部署或真实验收记录。
