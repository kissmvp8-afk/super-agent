# 桌面软件：AI 服务与“推荐”分工的依据

软件里的“推荐”只是建议，由用户自己决定。每个模块由谁来做，由做规划的 AI 参考下面的排名和各家擅长的事来分配，写在大纲里，用户可以改。推荐顺序、各档型号和参考价格见[内置目录](../desktop/src/data/models-catalog.json)。下表描述默认配置，个人覆盖方式见[模型目录](modules/dispatch/agent.md#模型目录)。

依据的优先级（2026-12-19 用户定）：

1. 用户自己在软件里的实际结果（成绩单 `score-cells.js`：一次通过率、验收结果；以后加上规划、检查、看界面的成绩和用户打分），样本够了就以它为准。
2. 外部真实用户的使用评价（Hacker News、Reddit、X、知乎、掘金、Linux.do 等）。
3. 大型评测机构的公开排名，只作对照。

外部评价每季度复查一次；下次复查在 2027 年 3 月。

## 支持的 7 家服务，以及怎么接

| 服务 | 用户需要 | 接法 | 用到的程序（安装命令由软件执行，过程可见） |
| --- | --- | --- | --- |
| Claude | Claude 订阅或 Anthropic 账号 | 在它自己的程序里登录 | Claude Code：`npm install -g --allow-scripts=@anthropic-ai/claude-code @anthropic-ai/claude-code` |
| ChatGPT（Codex） | ChatGPT 订阅或 OpenAI 账号 | 在它自己的程序里登录 | Codex：`npm install -g @openai/codex` |
| Gemini（Antigravity） | Google 个人账号；Neon 需要付费的 Google 方案，Hydrogen 免费档就能用 | 在它自己的程序里登录 | Google Antigravity CLI（命令 `agy`），用官方安装脚本安装（macOS / Linux：`curl -fsSL https://antigravity.google/cli/install.sh \| bash`；Windows：PowerShell 运行 `install.ps1`），自己用 `agy update` 更新（`providers.js`）。原来的 Gemini CLI 从 2026-06-18 起不再支持个人账号 |
| Kimi | Kimi 账号或 Moonshot API Key（在程序里 `/login` 时二选一） | 在它自己的程序里登录 | Kimi Code：`npm install -g --allow-scripts=@moonshot-ai/kimi-code @moonshot-ai/kimi-code`（命令 `kimi`；Windows 需要先装 Git for Windows） |
| Grok | SuperGrok 订阅（Grok Build 目前是测试版） | 在它自己的程序里登录 | Grok Build：`npm install -g --allow-scripts=@xai-official/grok @xai-official/grok`（命令 `grok`） |
| DeepSeek | DeepSeek 开放平台 API Key | Key 存系统钥匙串，只交给 OpenCode | OpenCode：`npm install -g --allow-scripts=opencode-ai opencode-ai`，环境变量 `DEEPSEEK_API_KEY` |
| 智谱 GLM | 智谱开放平台 API Key（含 Coding Plan） | 同上 | OpenCode，环境变量 `ZHIPU_API_KEY` |

核实情况（2026-11-22）：
* **已核实**：
  * OpenCode 的包名 `opencode-ai`；
  * DeepSeek、智谱的环境变量名，来自 OpenCode 使用的 models.dev 官方提供商定义，DeepSeek 是 `DEEPSEEK_API_KEY`，智谱和 Z.AI 都是 `ZHIPU_API_KEY`；
  * Kimi Code 的包名、命令和登录方式，来自 MoonshotAI/kimi-code 仓库的 README。
* **未完全核实**：Grok Build 的 npm 包 `@xai-official/grok`（发布账号 `xai-security`，提供 macOS、Linux、Windows 的二进制）。包页面没有链接到 xAI 的代码仓库；搜索结果说官方安装方式是 x.ai 的安装脚本，但本次环境访问不到 x.ai，无法对照。发布前需要在能访问 x.ai 的环境里确认。
* 以后可以加：其他兼容 OpenAI 格式的服务（自填接口地址），以及“Kimi / Grok 只用 API Key”的接法。为了界面简单，这次没有做。

## 推荐规则

| 分工 | 推荐顺序 | 依据（外部用户评价为主，评测对照） |
| --- | --- | --- |
| 做规划 | Gemini（Neon High）→ Claude（Opus）→ ChatGPT（Codex）→ DeepSeek → 智谱 GLM → Kimi → Grok | 用户自己实际用下来 Neon 规划最好、能顾到很多方面（2026-12-19）。外部：Neon 表达清楚、乱编少（AA 乱编率 14%，Astra 64%），智能体任务 LiveBench 82.6% 接近 Fable 5.2。Claude 适合复杂、跨文件、难回退的规划（Anthropic 的 opusplan 做法）。Codex 被用户说计划偏保守、要人推着走。规划好不好最好仍让另一家给第二意见。项目总管的深度回合（`coordinator.js`）也按这个顺序挑，所以 Neon 排在 Claude 前面；Neon 被它的程序拒绝（例如没有付费方案）后，本次运行改用下一家 |
| 写代码 | Claude → ChatGPT（Codex）→ Gemini → DeepSeek → 智谱 GLM → Grok → Kimi | 用户口碑：Claude 最能长时间无人看管连续干活，小改动又快又省（同一修 bug 任务 Opus 50 秒 / 0.31 美元，Neon High 228 秒 / 0.61 美元）。Codex 公开排名第一（WebDev Arena 1949），但用户常反映安全相关代码拒绝修、偷懒、不能放着跑。Neon 写对的比例和 Opus 接近，但小任务慢，Antigravity 程序工具调用出错多。DeepSeek 最便宜，常一次通过。GLM 连接偶尔断。Grok 很费 token。Kimi 调用不稳、长会话贵。2026-11-25 用户曾定 Neon 写代码第一，2026-12-19 改为第三 |
| 检查代码 | ChatGPT（Codex）→ Claude → DeepSeek → Gemini → 智谱 GLM → Grok → Kimi；**优先选和写代码不同的那家** | Codex 误报最少、综合分最高。Claude 擅长发现逻辑错误。DeepSeek 找出的 bug 最多、最便宜，但误报多，适合当第二个检查的（Macroscope 审查评测，快照截至 2026-12-01）。有用户说 Astra 抓到了 Neon 漏掉的错。注意：Codex 遇到“对抗”“攻击”这类字眼容易拒绝审查 |
| 看界面效果 | Gemini（Neon）→ Claude → ChatGPT（Codex）→ Kimi → Grok；DeepSeek 和智谱 GLM 不推荐 | 盲评 5 项设计任务 Neon 总分第一（180，Opus 164，GPT-6.2 Astra 159，2026-11-25）。Neon 乱编最少，判断截图时不容易凭空说有问题或没问题。Astra 在 SWE-bench Multimodal 只有 43.1%，看图写代码弱。DeepSeek 和智谱的编程接口能不能看截图仍未核实 |
| 轻活（收集材料、一词判断） | 现行 `costs.js` 的 `pickQuickJob` 不变 | HN 有用户说 Hydrogen low 一个任务用完一周额度（Plus，约 2026-12），也有人说 Neon 额度很耐用。轮到 Hydrogen 时，以 `quota-value.js` 记下的每次实际用量为准再定 |
| 读长文、论文、整篇审稿 | Gemini（Neon）优先 | 10 万 token 文档检索答对，比 Opus 便宜约 42%，适合“读得多、答得少”（Flavio Copes，2026-11） |

只有一家时，它会包办所有分工，界面上会写明“它会检查自己写的代码”。

## 每家用哪几个模型：“轻”“普通”“难”

普通模块用“普通”档，难模块和做规划用“难”档，轻活用“轻”档（`providers.js` 的 `MODELS`）。确认大纲后，分配记录下来，之后不再改变。只用 `model-catalog.js` 在用户电脑上核实过的名字，找不到就换最接近的。

| 服务 | 轻 | 普通 | 难 | 说明 |
| --- | --- | --- | --- | --- |
| Claude | `haiku` | `sonnet` | `opus` | Claude Code 的别名，指向最新的 Haiku 5.5 / Sonnet 5.6 / Opus 5.6（5.6 于 2026-12-21 发布，价格与 5.5 相同；Claude Code 要 v2.1.354 或更新，别名才指向 5.6）。Fable 5.2（2026-11-09 发布）暂不进默认派活，等单独评估 |
| ChatGPT（Codex） | `gpt-6-luna` | `gpt-6.2-sol` | `gpt-6.3-astra` | 三档价格见 `costs.js` |
| Gemini（Antigravity） | `gemini-4-hydrogen-low` | `gemini-4-neon-high` | `gemini-4-neon-high` | 2026-12-14 用户同意难模块也用 High，卡住时才升到 Extra（`gemini-4-neon-xhigh`，最慢最贵）。思考强度是模型名的一部分（antigravity.google/docs/models，`agy models` 列出账号能用的） |
| DeepSeek | `deepseek/deepseek-flash` | 同左 | 同左 | 默认只允许 V4.1 Flash，难任务优先交给有强模型的供应商 |
| 智谱 GLM | `zhipuai/glm-5.3-flash` | `zhipuai/glm-5.3-flash` | `zhipuai/glm-5.4` | GLM-5.4 没有 Flash 版（2026-12-14 核实） |
| Kimi、Grok | 程序自己的默认模型 | 同左 | 同左 | — |

用订阅登录的服务（例如 Claude 订阅）：同一个账号下的模型都能用，不需要开多个窗口、也不需要多次登录；Opus 比 Sonnet 用额度更快。

## 写代码和检查时怎么调用（各程序自己的 `--help` 核实，2026-11-22；Gemini 一行照 `planner.js` 现行代码，2026-12-19）

| 服务 | 写代码（在工作副本里） | 检查（在一个版本的临时副本里） | 指定模型 |
| --- | --- | --- | --- |
| Claude | `claude -p --output-format stream-json --verbose --permission-mode acceptEdits` | `claude -p … --permission-mode plan` | `--model <名称>` |
| Codex | `codex exec --skip-git-repo-check -s workspace-write -` | `codex exec --skip-git-repo-check -s read-only -` | `exec -m <名称>` |
| Gemini（Antigravity） | `agy --mode accept-edits -p <固定说明：读任务文件>` | `agy --mode plan -p <固定说明：读任务文件，不运行命令>` | `--model <名称>`（思考强度在名称里） |
| Kimi | `kimi -y -p <固定说明：读任务文件>` | `kimi -p <固定说明>`（没有只读模式，所以只在临时副本里跑） | `-m <名称>` |
| Grok | `grok --prompt-file .super-agent-task.md --permission-mode acceptEdits` | `… --permission-mode plan` | `-m <名称>` |
| DeepSeek / 智谱 | `opencode run -m <模型> <固定说明> -f .super-agent-task.md`（说明必须在 `-f` 前面） | 同左，在临时副本里 | `-m` 的值 |

没有任何一家用“跳过全部权限检查”的模式（Claude 的 `--dangerously-skip-permissions`、原 Gemini CLI 的 `--yolo`、Codex 的
`--dangerously-bypass-approvals-and-sandbox`、OpenCode 的 `--auto`）。注意：Kimi 的 `-y`（它的长名字也叫 `--yolo`）在 Kimi 里是
“需要时再问”模式：常规的修改和命令自动执行，有风险的操作仍然要问，非交互运行时就不会做。

## 让 AI 写大纲时怎么调用（各程序自己的 `--help` 核实，2026-11-22；Gemini、DeepSeek 两行照 `planner.js` 现行代码，2026-12-19）

| 服务 | 非交互方式 | 要求怎么送进去 | 只读 / 其他 |
| --- | --- | --- | --- |
| Claude | `claude -p` | 标准输入 | `--permission-mode plan` |
| Codex | `codex exec -` | 标准输入 | `-s read-only`、`--skip-git-repo-check` |
| Gemini（Antigravity） | `agy --mode plan -p <固定说明：读 request.md，不运行命令>` | request.md | `--mode plan`、`--model <名称>` |
| Kimi | `kimi -p <固定说明：读 request.md>` | request.md | — |
| Grok | `grok --prompt-file request.md` | request.md | `--permission-mode plan` |
| DeepSeek | `opencode run -m deepseek/deepseek-flash <固定说明> -f request.md` | 附件 request.md | `DEEPSEEK_API_KEY` |
| 智谱 GLM | `opencode run -m zhipuai/glm-5.4 <固定说明> -f request.md` | 附件 request.md | `ZHIPU_API_KEY` |

都在一个新建的空临时文件夹里运行（不是项目文件夹），用完删除；命令行是固定的，用户写的需求从不出现在命令行里。核实时的版本：
codex-cli 0.171.0、gemini 0.70.0（已换成 agy）、opencode 1.19.6、kimi 2.7.2、grok 1.0.92、Claude Code 2.1.330。

## 来源（2026-11 到 2026-12，抓取于 2026-12-19）

外部用户评价：

* HN "Gemini 4 Neon"（约 2026-11-19）：https://news.ycombinator.com/item?id=50552424
* HN "Gemini 4 Neon is the new #1 on the Models Engineering Index"（约 2026-11-20）：https://news.ycombinator.com/item?id=50568130
* HN "Google Antigravity hits 5M weekly users and resets Gemini quotas"（约 2026-12）：https://news.ycombinator.com/item?id=50780801
* HN "GPT-6.3 Astra"（约 2026-12-11）：https://news.ycombinator.com/item?id=50857431
* HN "Claude Opus 5.5"：https://news.ycombinator.com/item?id=49803892
* HN "Is Opus 5.5 nerfed?"（2026-11）：https://news.ycombinator.com/item?id=50422069
* dsebastien，Opus 5.5 使用汇总（2026-10-14，2026-11-27 更新）：https://www.dsebastien.net/2026-10-04-claude-opus-5-5-give-it-the-whole-task-keep-your-hand-on-the-brake/
* enjoy.dev，Neon 与 Opus 5.5 用户评价汇总（2026-12）：https://enjoy.dev/blog/gemini-4-neon-reviews/
* littlemagic8，HN、Reddit 反馈与 Copes 实测（2026-11-19）：https://littlemagic8.github.io/2026/11/19/how-to-use-gemini-4-neon/
* 80aj，转 Linux.do 用户前端实测（2026-11-20）：https://www.80aj.com/2026/11/20/gemini-neon-vs-astra-opus/
* Flint，Same Model, Three Harnesses（2026-11-24）：https://flint.fountain.network/blog/2026-11-24-same-model-three-harnesses/
* moelueker，5 项设计任务盲评（2026-11-25）：https://moelueker.com/blog/gemini-4-neon-vs-opus-5-5-vs-gpt-6-2
* dev.to boluo，Kimi / GLM / DeepSeek 实测（2026-12-18）：https://dev.to/buluo/minimax-m4-kimi-k31-pro-glm-54-and-deepseek-v41-flash-december-2026-llm-benchmarks-and-api-2563
* 掘金，GLM-5.4 汇总（2026-11-26）：https://juejin.cn/post/7712027193627803658
* tabbit，Grok 4.7（含 r/cursor、HN 评价，2026-12）：https://go.tabbit.ai/blog/grok-4-7-review

评测对照：

* neurohive，GPT-6.3 Astra（WebDev Arena、Vals、AA 乱编率，2026-12）：https://neurohive.io/en/news/gpt-6-3-astra-benchmarks-reviews/
* Macroscope 代码审查评测（2026-12-01 更新）：https://macroscope.com/content/ai-code-review-benchmark-best-models
* bito，开源权重模型写代码（2026-11-11）：https://bito.ai/blog/best-open-weight-model-for-coding-kimi-k3-1-pro-glm-5-3-deepseek/
* OmniaKey，Claude Code 选哪个模型（2026-11-19）：https://omniakey.com/blog/best-model-for-claude-code
* claudelog，Claude Fable 5.2：https://claudelog.com/faqs/what-is-claude-fable-5-2/

接法核实（保留）：

* DeepSeek：在 Claude Code 中使用（Anthropic API 兼容）：https://api-docs.deepseek.com/guides/anthropic_api
* MoonshotAI/kimi-code：https://github.com/MoonshotAI/kimi-code
* xAI Grok Build：https://x.ai/news/grok-build-cli
* OpenCode：https://opencode.ai/

未核实：外部关于 Neon 规划的证据不多，排第 1 主要依据用户自己的使用；建议规划仍保留第二意见。Antigravity、Kimi、Grok 在规划模式下能不能读临时文件夹里的其他文件，要实测才知道。
