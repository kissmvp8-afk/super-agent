# 项目放在 GitHub 上 (desktop)

The owner's wish (2026-11-26): like Codex, Claude Code and Antigravity, a project can live in a GitHub repository, and the whole loop
runs by itself. The person only says yes twice: once to make the repository, and once per change to merge it.

## C1 试点状态（执行边界）

* **下文是目标流程，不是 C1 试点当前可用的 GitHub 发布功能。** 试点中所有 GitHub 写入和 publication 均不可用，
  包括 share 路径、自动开 PR、「合并」的 squash-merge、分支删除，以及本地仓库变更这样的发布中间步骤。
* Outline approval、点击按钮和 native dialog 确认本身都不是 execution grant，不会单独赋予执行权限。
  可信边界交换必须是：backend 发出绑定 action 的 single-use challenge → native dialog → 通过 private session 签发 grant。
* 电脑 dialog 和手机 confirm card 是这次交换的 UI 表面，不是交换的替代品；手机不能直接签发 execution grant。
  点击或 native confirmation 只参与可信边界交换，不能凭自身授权。
* `github.js` 的 public mutation entries `createRepo/publish/deliver/merge/sync` 和低层 `api`/`git` 写入路径
  都受无条件 mutation clamp 限制；share 或低层替代路径不能绕过它，native confirmation 或 execution grant 也不是例外。
* 执行结果不确定时不自动重试：durable intent 之后发生 crash 或 disconnect，无法确定的结果保持 `uncertain`。
  不自动重新启动，也不在同一 authority 上创建第二个进程；新尝试必须重新经过完整的 action/confirmation/authority 生命周期。
* Rollback 关闭 execution policy 和 code gate，但保留 mutation clamps 及 ledger/evidence reads，
  保留已有记录和未决结果；绝不恢复不受执行边界约束的旧执行路径。

## OPEN QUESTIONS

* OPEN：未来何时重新开放 publication？需要 C2/C3 明确的开放范围、gate 条件和授权决定；本次文档修改不开放任何写入。
* OPEN：用户看到的准确拒绝文案是什么？需要 `github.js` clamp 实现中的实际拒绝返回及 UI 展示约定；此处不指定错误码或文案。
* 本节不声明任何 G-gate 已通过，也不声明端到端 JS/Python interoperability 已可用。

## The flow

1. **Making a project.** The first page's seed card asks one question: 「在 GitHub 上建个私有仓库放代码」. It starts ticked once the person
   is signed in to GitHub (it remembers the last answer), with the English short name the idea assistant suggested (`seed.repo`, editable).
   「建成项目」 then makes the folder under 文稿/Super Agent 项目, a first version (README, a .gitignore), a **private** repository of the
   person, and pushes it. A repository that cannot be made does not stop the project; the reply says why, and the project page's
   「放到 GitHub 上」 tries again.
2. **Each request.** It is planned, built and checked in the app's own work copy as before (`workspace.js`). Before the work copy is made,
   the project folder is brought up to date from GitHub (a fast-forward only; the person's own changes are never touched). The work copy
   records the project's git version it was made from (`base.json` `projectHead`).
3. **Done.** When every module is accepted, the change goes on its own branch (`super-agent/<id>`) as one commit on top of that version
   and a pull request opens, by itself. The default branch and the project folder do not change. A later 「说一句话就能改」 of the same
   request adds a commit to the same pull request while it is open; after a merge it opens a new one with only what is new.
4. **合并.** The request's page (and the phone) says 「已在 GitHub 上开好合并请求 #n」 with 「在 GitHub 上看改动」, the sandbox trial and
   「合并」. 「合并」 is always confirmed (the computer's dialog lists the files; the phone has its own confirm card, like the start
   approval). It squash-merges on GitHub, deletes the branch, and brings the project folder up to date. A pull request merged on GitHub's
   own page is noticed (read again at most every 30 s while a request is open) and finished the same way. **C1 试点：此处的合并、发布及分支删除不可用；这是目标流程。**

Other ways in: the project page's 「放到 GitHub 上」 (an existing project: `git init` when needed, a .gitignore when there is none, one
version, a private repository); the first page's 「接手 GitHub 上已有的仓库」 (the person's repositories, newest first; the one picked is
cloned into 文稿/Super Agent 项目 and opened). A folder that is already a clone with a GitHub `origin` is linked as it is.

## Red lines

* C1 试点禁止所有 GitHub 写入和发布，包括 share 及低层替代路径；此 clamp 无条件生效，native confirmation 或 execution grant 不能解除它。
* The app pushes; an AI never does. The AIs work in the app's work copy, which has no `.git` and no remote.
* Nothing is ever force-pushed; the default branch changes only by the person's 「合并」.
* Before anything is pushed, files that look like keys or passwords (`.env*`, `*.pem`, `id_rsa*`, a private key or an access token
  in the content) stay on the computer, and so do files the project's .gitignore leaves out. The page says which were left.
* Git in the project runs with no hooks, no signing and the person's GitHub login as the author (`<id>+<login>@users.noreply.github.com`).
  Credentials come from `gh auth git-credential` for that one command; no global git setting is changed.

## Signing in

GitHub's own program `gh`: the computer's own when it has one, else a pinned copy (`github.js` `GH`, sha256 from the release's
checksums file) downloaded from github.com/cli/cli releases into the app's data folder and checked before use. 「登录 GitHub」 runs
`gh auth login --web` in the app's terminal (GitHub's device-code page opens in the browser).

## Files

* `desktop/src/github.js`: gh, repositories, pull requests, 合并; `github.json` in the app's data keeps the linked projects and each
  request's pull request.
* `desktop/src/workspace.js`: `projectHead`, `deliverable()`, `markDelivered()`.
* `desktop/src/main.js`: `deliverToGitHub`, `mergeWith`, `afterMerge`, the `github:*` actions; `phone.js`: `merge`, the pull request in
  the phone's work view.
* Tests: `test/github.test.js` (a fake `gh`, `test/fake-gh.js`, keeps "GitHub" in bare repositories), `test/github-e2e.js` (the real
  window: a request becomes a pull request by itself, 合并, the seed card, taking over a repository), `test/phone-e2e.js` (合并 on the phone).
