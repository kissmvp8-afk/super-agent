# Super Agent 开发工作台（框架原型）

本仓库是开发者自己使用的 Agent 开发与交付工作台的早期可运行骨架，不是交给客户使用的平台，也不是生产版。当前 Python 标准库实现不依赖外部网络或模型。

## 已实现

- 本地 SQLite 任务与审核账本：固定代码哈希、原文报告、幂等回执、审核记录；8 次正式审核上限是暂定口径。第 8 次未通过仅限制该任务继续送审，标记等待用户，不暂停不相关任务。
- 本地二进制制品存储：保留原字节、摘要校验、拒绝部分路径和符号链接错误；非生产级文件隔离方案。
- 作用域知识与决策记录：来源、确认状态、版本历史和显式授权上下文；全局作用域仅限当前租户。调用方上下文需要可信认证层生成，目前并未实现认证或用户界面。
- 规则匹配：精确事件类型到开发、审核或视觉角色的预设配置引用；缺失或重复匹配拒绝派发，不启动模型。
- agent-autoloop 接口：默认关闭的本地模拟边界，以及对照官方 POST /v1/events 协议编写的回环 HTTP 客户端；令牌由调用方仅在内存提供。仅完成模拟测试，未连接真实中台；跨进程跳数和去重需另行实现。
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

实际 agent-autoloop 联调与上游协议兼容验证、持久化跨进程跳数追踪、规则与 8 跳兼容性、真实 Claude/Codex/Gemini 会话、审阅身份认证、只读沙箱、Feishu、客户隔离的端到端访问控制、客户服务器部署与恢复、成本预算、Windows/macOS 验证。未经这些工作，不得用于生产或处理客户真实资料。模拟报告可以标记 review_passed，它仅是账本状态，不是独立审核、产品验收或部署许可。

8 轮的定义目前按“一个固定版本一次正式审核”实现，是尚待用户确认的设计假设；并非已确认的业务口径。8 次审核不等于 agent-autoloop 事件链的 8 hops，本项目的 adapter hop 是本地模拟协议而不是对上游行为的证明。

## 架构

详见 [docs/architecture.md](docs/architecture.md)。原项目与借鉴：
- [agent-autoloop](https://github.com/KKKKhazix/agent-autoloop)，MIT。实际对接待验证，本仓库未复制源码。
- [DeepSeek dsh-superagent-prototype](https://github.com/deepseek-ai/dsh-superagent-prototype)，MIT，研究原型。仅参考任务、授权、执行分离；未作为运行依赖。
