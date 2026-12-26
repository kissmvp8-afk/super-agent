# Yu-Gong 公共目录

收录 Super Agent 用户主动公开的模块、角色 / 专家和经验。**投稿前请先读 [提交规范 CONTRIBUTING.md](CONTRIBUTING.md)**：一个 PR 只交一类、最多 20 份，标题写成 `[经验] 主题` / `[经验×N] 主题`，经验正文固定四节。先由固定程序检查提交格式和密钥残留，再进入维护方审查；只有维护方合并后才进入 `index.json`，供所有用户读取。没有自动合并，也不在本仓库调用 AI。

| 类别 | 文件 | 内容 | 目录 |
| --- | --- | --- | --- |
| 模块 | `modules/m-<16 位内容哈希>.json` | 代码文件、说明、验收条件 | `index.modules` |
| 角色 / 专家 | `roles/r-<16 位内容哈希>.json` | 工作要求；专家五部分编码在角色提示中，不绑定模型 | `index.roles` |
| 经验 | `lessons/<20 位正文哈希>.md` | 用户选中并确认公开的经验正文 | `index.lessons` |

## 每次投稿都要有的三项

固定字段为 `submission.type`、`submission.problem`、`submission.reproduction`。类型分别是 `module`、`role`、`lesson`。三项必须非空；问题和复现步骤最多各 4000 字。格式齐全只表示可以送审，不代表技术效果经过验证。

经验还可以带可选的 `submission.tags`（最多 8 个，每个 1–20 字，不重复），方便规划 AI 搜到它；不带也照常收录。

## 目录里给规划 AI 看的字段

Super Agent 做规划时，AI 自己读整份目录挑要用的模块、角色和经验，软件只核对它挑的编号是否真在目录里。为此 `index.json` 除了原有字段，还给：

- 角色：`description`（投稿「解决了什么问题」的前 300 字）、`tags`（专家的触发词，最多 8 个）、`templates`（专家适用的层：build / research / survey / writing / ops）。不改角色的 `summary`，因为角色编号按 name / prompt / steps / summary 算。
- 经验：`when`（正文「## 触发场景」第一段，前 200 字）、`tags`（投稿时带的标签，没有就是空）。

这些字段都由 `build-index.mjs` 从已收录文件算出，旧文件不用改、编号不变。

模块、角色在 JSON 顶层增加 `submission`（不参与原内容 ID 的计算）。例如：

```json
"submission": {
  "type": "module",
  "problem": "重复点击提交会产生重复记录。",
  "reproduction": "使用相同输入连续提交两次，检查只保存一条记录；再改变输入，检查可以新增。"
}
```

经验 Markdown 的开头使用固定标记，然后是正文：

```md
<!-- super-agent-submission
{"type":"lesson","problem":"重复提交会产生重复记录。","reproduction":"使用同一个编号提交两次，核对只保存一条记录。"}
-->

实际经验正文。
```

PR 描述同时展示三项中文说明，并包含一个同名标记，其中是 `{"file":"文件路径","submission":{...三项...}}`。每个文件正好一份；文件与 PR 描述逐项一致。标记由客户端生成，用户不必填写 JSON。正文不在命令行上传递。

## 检查、反馈与维护方审查入口

- `submission.cjs`：客户端与公共库共用的格式（三项说明、PR 标题、一类与份数、经验四节）。固定程序报告缺少的具体字段，不用 AI 判定是否填写。
- `build-index.mjs`：校验三类文件、路径、大小、内容 ID 和密钥；生成带文件 SHA-256 的三类目录。提交说明也扫描密钥。
- `review-submission.mjs`：从 GitHub API 读取 PR 文件字节与描述，逐项校验。给 PR 的当前提交写 `public-submission` 状态和一条可更新的机器人评论。失败指出具体缺项；客户端据此让 AI 补齐，经用户确认后在原 PR 重提。
- 全部通过，且确有分享文件时，添加 `ready-for-maintainer-review` 标签。下一阶段的维护方 AI / 人工审查只从该标签接单；这次不实现审查。失败或不再有分享时撤下标签。
- 投稿只允许新增规定的文件；不能修改已收录内容。维护者在本仓库的代码 PR 可以更新程序和文档，但不会因此得到“待审投稿”标签。
- 投稿检查在 `submission.yml` 里用 `workflow_run`：`public-library` 对 PR 跑完（含 fork）后触发，只执行 **默认分支上的受信任程序**，不签出或执行投稿分支的代码；按该次运行的 head 提交找到对应的开放 PR，下载内容仅当作数据。普通 PR 测试只有只读令牌。所有 Actions 固定到 commit SHA。
- 不用 `pull_request_target`：GitHub 自 2026-12-02 起在公开仓库默认拦截这个事件，运行会直接 startup_failure。
- 合并到 main 后重建 `index.json`。建议分支保护将 `public-submission` 设为必需检查，维护方合并前核对当前提交的成功状态，不能只看标签。

## 官方首发包

维护者在本目录运行 `node scripts/generate-official-pack.mjs` 可生成 5 个工程角色、5 个零依赖 CommonJS 模块和 6 篇经验，并用 `build-index.mjs` 重建全量索引。模块的可读源码在 [official-modules.mjs](scripts/official-modules.mjs)。每个模块附带用法和验收条件。

脚本只补齐缺失的官方文件，遇到同路径不同内容会停止。修改正文会产生新编号，旧版本须由维护者单独审查。普通投稿仍按类别提交，合并后由工作流更新索引。

## 安装与同步

这是 `super-agent/module-library/` 的发布模板。同步到 Yu-Gong 时保留 `.gitattributes` 的 LF 规则，复制 `build-index.mjs`、`submission.cjs`、`review-submission.mjs`、`scripts/`、`test/` 和三个内容目录；将 `workflows/modules.yml`、`workflows/submission.yml` 放到 `.github/workflows/` 下同名文件。不从其他 PR 分支复制实现。

先合并 Yu-Gong 的程序变更，再发布对应客户端。新的受信任检查要在工作流进入主分支后才会处理后续投稿。客户端会失效没有 `lessons` 的旧目录缓存。

投稿检查工作流需要 `contents: read`、`pull-requests: write`、`issues: write`、`statuses: write`；索引任务单独使用 `contents: write`；PR 测试只读。若 Actions 被账号额度限制停用，自动反馈和打标签也会暂停，不能把本地验证视为远端检查已运行。

## 本地验证（Node 24，无依赖、无真实 AI / GitHub 请求）

```sh
node --test test/*.test.mjs
node build-index.mjs --check
node build-index.mjs
```

在 super-agent 模板目录中运行时，命令路径改为 `module-library/...`。测试覆盖三类收录、各字段缺失 / 空白、PR 描述不一致、密钥、路径与覆盖拒绝、标签添加与撤销、旧提交检查不覆盖新提交。客户端额外测试真实 `gh` 参数 / 文件协议的替身、拒绝后 AI 补齐、同一个 PR 重提、重启去重和拒绝覆盖手工修改。

公开内容采用 MIT 许可证。不要提交账号、密钥、私人项目路径和原始业务数据。
