# 桌面软件：AI 服务与“推荐”分工的依据

软件里“③ 分工”标的“推荐”只是建议，由用户自己决定。推荐规则写在 `desktop/src/providers.js` 的 `RANKING`，依据是下面这些
2026 年 9–11 月的公开排名。排名变化很快，建议每季度复查一次，并更新本文和 `RANKING`。

## 支持的 7 家服务，以及怎么接

| 服务 | 用户需要 | 接法 | 用到的程序（安装命令由软件执行，过程可见） |
| --- | --- | --- | --- |
| Claude | Claude 订阅或 Anthropic 账号 | 在它自己的程序里登录 | Claude Code：`npm install -g --allow-scripts=@anthropic-ai/claude-code @anthropic-ai/claude-code` |
| ChatGPT（Codex） | ChatGPT 订阅或 OpenAI 账号 | 在它自己的程序里登录 | Codex：`npm install -g @openai/codex` |
| Gemini | Google 账号 | 在它自己的程序里登录 | Gemini CLI：`npm install -g @google/gemini-cli` |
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

| 分工 | 推荐顺序 | 依据 |
| --- | --- | --- |
| 做规划 | Claude → ChatGPT（Codex）→ Gemini → DeepSeek → 智谱 GLM → Kimi → Grok | 规划要理解需求、拆分模块、写清验收标准，看重推理和写代码能力；依据同写代码一栏 |
| 写代码 | Claude → ChatGPT（Codex）→ DeepSeek → Grok → 智谱 GLM → Kimi → Gemini | SWE-bench Verified（vals.ai，2026-09-01）：Claude Opus 5 97.0%、DeepSeek V4 Pro 96.4%、GPT-5.6 Sol 96.2%、Grok 4.6 95.6%、GLM 5.3 95.4%、Kimi K3 93.4%。WebDev Arena（2026-11-08）：Claude Opus 5.5 第一，Gemini 4 Carbon、GPT-6 Astra 紧随其后。注意：头部差距只有一两个百分点，有研究认为这个榜已经分不出高下 |
| 检查代码 | ChatGPT（Codex）→ Claude → Gemini → Grok → DeepSeek → 智谱 GLM → Kimi；**优先选和写代码不同的那家** | 多个评测都说没有一个模型能发现所有问题，不同模型发现的错误类型不同。例如有文章报告 Claude 更擅长发现逻辑错误、GPT/Codex 更擅长发现安全问题。所以用不同的模型检查更有价值 |
| 看界面效果 | Gemini → Claude → ChatGPT（Codex）→ Kimi → Grok；DeepSeek 和智谱 GLM 不推荐 | 看图理解（MMMU / MMMU-Pro）：Gemini 系列在多个榜单里排前，Claude、GPT、Kimi K3 也很高。DeepSeek 和智谱的编程接口能不能看截图，这次没有核实，所以只有用户自己选时才用 |

只有一家时，它会包办三项，界面上会写明“它会检查自己写的代码”。

## 让 AI 写大纲时怎么调用（各程序自己的 `--help` 核实，2026-11-22）

| 服务 | 非交互方式 | 要求怎么送进去 | 只读 / 其他 |
| --- | --- | --- | --- |
| Claude | `claude -p` | 标准输入 | `--permission-mode plan` |
| Codex | `codex exec -` | 标准输入 | `-s read-only`、`--skip-git-repo-check` |
| Gemini | `gemini -p <固定说明>` | 标准输入（-p 的内容接在后面） | `--approval-mode plan` |
| Kimi | `kimi -p <固定说明：读 request.md>` | request.md | — |
| Grok | `grok --prompt-file request.md` | request.md | `--permission-mode plan` |
| DeepSeek | `opencode run -m deepseek/deepseek-v4-pro -f request.md <固定说明>` | 附件 request.md | `DEEPSEEK_API_KEY` |
| 智谱 GLM | `opencode run -m zhipuai/glm-5.3 -f request.md <固定说明>` | 附件 request.md | `ZHIPU_API_KEY` |

都在一个新建的空临时文件夹里运行（不是项目文件夹），用完删除；命令行是固定的，用户写的需求从不出现在命令行里。核实时的版本：
codex-cli 0.171.0、gemini 0.70.0、opencode 1.19.6、kimi 2.7.2、grok 1.0.92、Claude Code 2.1.330。

## 来源

* vals.ai SWE-bench Verified：https://www.vals.ai/benchmarks/swebench
* llm-stats SWE-bench Verified：https://llm-stats.com/benchmarks/swe-bench-verified
* Onyx, Best LLMs for Coding in 2026：https://onyx.app/insights/best-llms-for-coding-2026
* Coding Agents Have Converged（arXiv）：https://arxiv.org/pdf/2609.17394
* WebDev Arena：https://arena.ai/leaderboard/code/webdev?rankBy=labs
* Best AI for Code Review 2026：https://gitautoreview.com/blog/claude-vs-gemini-vs-chatgpt-code-review
* What's the Best LLM for Code Review?（Kodus）：https://kodus.io/en/best-llms-for-code-review/
* vals.ai MMMU-Pro：https://www.vals.ai/benchmarks/mmmu
* BenchLM MMMU-Pro：https://benchlm.ai/benchmarks/mmmu-pro
* DeepSeek：在 Claude Code 中使用（Anthropic API 兼容）：https://api-docs.deepseek.com/guides/anthropic_api
* MoonshotAI/kimi-code：https://github.com/MoonshotAI/kimi-code
* xAI Grok Build：https://x.ai/news/grok-build-cli
* OpenCode：https://opencode.ai/
