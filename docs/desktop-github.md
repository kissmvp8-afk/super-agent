# 项目放在 GitHub 上 (desktop)

The owner's wish (2026-11-26): like Codex, Claude Code and Antigravity, a project can live in a GitHub repository, and the whole loop
runs by itself. The person only says yes twice: once to make the repository, and once per change to merge it.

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
   own page is noticed (read again at most every 30 s while a request is open, every two minutes otherwise, and always before more is
   sent) and finished the same way: a later change never goes onto a pull request that was already merged.
5. **Other requests of the project** (`align.js`). What was merged is taken into their work copies; a pull request still open whose lines
   clash goes back to the module's AI to keep both sides and is then sent again, with the new default branch as a second parent.

Other ways in: the project page's 「放到 GitHub 上」 (an existing project: `git init` when needed, a .gitignore when there is none, one
version, a private repository); the first page's 「接手 GitHub 上已有的仓库」 (the person's repositories, newest first; the one picked is
cloned into 文稿/Super Agent 项目 and opened). A folder that is already a clone with a GitHub `origin` is linked as it is.

## Red lines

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
