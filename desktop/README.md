# desktop (the Super Agent desktop app)

## Responsibility

A plain, minimal desktop app for people who are not developers:

* choose a project folder;
* say what you want in everyday words;
* tell it which AI services you have (Claude, ChatGPT/Codex, Google Antigravity (agy, which replaced Gemini CLI for personal accounts), Kimi, Grok, DeepSeek, GLM), connect them (sign in to the vendor's
  own program in a terminal inside the app, or paste an API key that goes to the system keychain), and choose who writes code, who
  checks it and who looks at the screens, with a recommendation for each, and which model each one uses for "普通" and "难" modules;
* plan a request into an outline, approve it, and let the AIs build it module by module in the app's own work copy, checking and
  accepting each module against the outline (a tree shows progress: done green, not done yellow); put the result into the project
  folder at the end, after a second confirmation.

It replaces Lark as the way the owner talks to Super Agent (`docs/desktop.md`). It does not change any existing module. Requests go
into the existing command inbox through the new local channel (`super_agent/local_channel.py`); the server side stays on HOLD and
nothing is taken from that inbox. The app's own work is governed by its own start approval (2 hours, one request, bound to the
approved outline: `super_agent/local_work.py`, `docs/desktop-local-approval-design.md`), given only through a native dialog.

## Files

| File | What it does |
| --- | --- |
| `src/main.js` | the main process: the window (sandboxed, no Node, no navigation, no new windows, no permissions), the list of actions the page may call (each checked), wiring |
| `src/preload.js` | the only API the page gets (`window.superAgent`) |
| `src/providers.js` | the 7 AI services (5 sign in to their own program, DeepSeek and GLM use an API key through OpenCode), the 3 jobs, the recommendation rule (`docs/desktop-model-recommendations.md`), detection and launches |
| `src/planner.js` | runs an AI's own program non-interactively, to plan (a new empty temporary folder), write (the work copy) or check (a throwaway copy of one version): constant command lines plus a checked model name, the prompt only through stdin or a task file, only that provider's key, bounded output, time limit, cancel (with everything it started) |
| `src/workspace.js` | the work copy of a project per request: copied without .git, dependencies or links; git's records kept outside it; versions; snapshots for checking; applying to the project with conflict check and backups |
| `src/worker.js` | works through an approved outline: asks the backend's work ledger before every step, runs the write or check, records the result; stop and kill |
| `src/counterexample.js` | 1C adversarial acceptance: after the existing preflight, hunt boundary/state counterexamples on a clean isolated copy (skips `.git`, `node_modules`, venvs and bulky weights) via injected `playTrials`; never `require`s project `page.js`; probes only persist-save clicks or declared required fields; shrink to the shortest replayable steps, archive only stable failures, and keep 0C blind review when the switch is off |
| `src/secrets.js` | API keys, encrypted with Electron safeStorage (system keychain); refused where no real keychain exists; never returned to the page |
| `src/terminals.js` | the in-app terminals (node-pty): fixed launches only, bounded input, at most 6, all closed on exit |
| `src/backend.js` | the Python backend (`python -m super_agent.local_backend`) over stdio pipes: no port; a broken pipe fails requests instead of crashing the app |
| `src/settings.js` | the app's own settings: the project folder, the chosen services, sign-in marks and who plans; never a credential |
| `src/library.js` | the module library: yours (this computer, every accepted module) and the public one (the owner's GitHub repository, read only, every file checked against its sha256); packages from the work copy |
| `src/library-shelf.js` | the whole library (your modules + the public Yu-Gong modules, roles and lessons) laid read-only into the planning AI's temporary folder as `library/`; the AI picks what it needs itself (no pre-picking, no weights), the backend only checks the ids; public roles it suggests wait for the user's 采用; the lessons it picks go in full to that module's writer and checker |
| `src/library-texts.js` | the full texts of the library kept on this computer (downloaded in the background, checked by `library.js`), and the read-only copy every working or checking AI step finds in its folder and is told to search first |
| `src/model-info.js` | what model each AI really uses and how hard it thinks, in words ("Opus · 思考强度 高"): Claude's is set by the app (`--model`, `--effort`); Codex's default is read from its own settings or its last session on this computer |
| `src/usage.js` | what the app used of each AI (counts and times per provider, model and purpose; never content), and where each vendor's own quota can be read |
| `src/ask-across.js` | Asking another project from inside a project's conversation: works out which project is meant (an @, or the 总管's own reading; several that fit become a choice card), has that project's 总管 answer from its records, and brings the answer back. Read-only on the other side |
| `src/project-shelf.js` | Taking a project off the list and putting it back (the row's 「⋯」, a right click, or a sentence to the 小区总管): only the list in `settings.json` changes, files, chats and the GitHub repository stay; one at work is asked about once, then stopped |
| `src/project-export.js` | 导出项目归档 (the row's 「⋯」): one project's decisions, evidence, works and memory as a zip that is read offline (Markdown, JSON with a schema, checksums), as it is or redacted; read through `project-records.js`, `works.js` and `redaction.js`, checked once more before it is written |
| `src/share-offers.js` | 分享到愚公 with one click: when a project is delivered (once per project), when the person says so, or from one item's own button, everything is desensitized, described and checked in the background, then one card (`chat-ask.js`, `renderer/share-card.js`, also on the phone) sends what is ticked; anything an AI is unsure about is held back |
| `src/skill-eval.js` | 2B holdout Skill eval: hard-splits an improvement set from a frozen holdout, scores original / candidate / no-prompt with a deterministic scorer, versions a project's Skill and rolls it back, stops auto-proposal after three flat batches or any miss/privilege regression, and keeps distilled lessons private until the three Yu-Gong gates and a share-offers card |
| `src/server-tools.js` | 各层自己用你的服务器: the tools an AI gets for the person's own SSH servers (look, run, upload, download, background tasks, hand over to DeepSeek), each call checked here: only machines the person added, a project asked about once per machine, dangerous commands and rented machines every time; a step is put down while something long runs and the same AI is called back with the result |
| `src/server-guard.js` | which shell commands are asked about every time (only what is written in the command itself; a script's inside is not read), and the key files nothing may read |
| `src/server-bridge.js`, `src/server-mcp.js` | how one run of Claude, Codex or OpenCode (DeepSeek, 智谱) reaches those tools: a loopback endpoint with a token per run, and the tiny MCP server the program starts |
| `src/ssh-setup.js`, `src/server-actions.js` | 设置 → 服务器: the hosts in `~/.ssh/config`, the fingerprint of a new server, the password used once to put the app's own key there and never stored |
| `src/share.js` | sharing a module or a role: desensitize (automatic, the checking AI, automatic again), preview, upload as a pull request with GitHub's own program `gh` |
| `src/github.js` | 项目放在 GitHub 上 (`docs/desktop-github.md`): a private repository made when a project is made (asked once on the seed card), or an existing one taken over; each finished request goes on its own branch as a pull request by itself; 「合并」 (always confirmed) merges it and brings the project folder up to date; the app pushes, never an AI, nothing is force-pushed, key-like files never leave the computer |
| `src/custom-roles.js` | the user's own roles (docs/desktop-roles.md): requirements for planning, writing or checking, optionally a fixed AI; kept on this computer; import and export as a small `.md` file |
| (backend) messages between modules & living contracts | a writer may tell other modules something ("the API changed"), and the user can also send mid-flight steering messages to one module or all unfinished modules (`work.message`); the work ledger checks and keeps each message, hands it to the recipient's next write and checker review, and automatically shares completed modules' actual outputs/parts/files as living contracts with downstream writers and checkers (`docs/desktop-module-messages.md`) |
| `src/habits.js` | the team's rules grown from what the user keeps asking for (docs/desktop-roles.md): notes the reasons for 不通过, revision notes and adopted suggestions; a wish seen on two occasions is offered once as a rule that every new outline carries |
| `src/launch.js` | 做完能直接用: what a delivered project is (a web page, an npm project with a dev/start script, a Python app) and how it opens; writes 「打开<项目>」(.command/.bat/.sh) into the project folder to double-click next time; the delivery card's 「打开」 starts it and opens its local address |
| `src/memory.js` | 项目记忆: what the user likes (colours, look, platform, technology), learned from requests, outline answers and delivered projects; shown under the request box, one click forgets; the planning AI reads it as a default |
| `src/works.js` | 作品: what every project delivered, on one page; `works-site.js` decides which files of a project a page may read and serves them on this computer, `works-share.js` puts one work on the user's own GitHub Pages after their tap |
| `src/memory-page.js` | the Memory page (left panel, above 设置): gathers what memory.js, habits.js, model-choices.js, decision-log.js, permits.js and the experts' tastes keep about the user, forgets any one of them, and says a newly learned look or auto-allow once in the top capsule, where it can be taken back; drawn by `src/renderer/memory-page.js` |
| `src/card-actions.js` | one tap on a card of the first page or the capsule: starting work, putting it in, merging, paying, a reason to send back, answering the 总管's question, done in the project the card belongs to after a real tap; what has to be confirmed still asks through `chat-ask.js`, on the desktop capsule too |
| `src/desk-isle.js` | the capsule at the top of the desktop while the person is in another program: its own small clear window that never takes the keyboard, shown only when something is going on or waits, off in the settings; it draws what the app's page tells it and hands every tap back to that page. `src/isle-live.js` gives each running piece of work the few numbers its figure needs (drawn by `src/renderer/isle-figure.js`) |
| `src/pushward.js` | the iPhone Dynamic Island through the free PushWard app (off by default): when a piece of work moves to another big stage (`src/live-phase.js`: plan → build → accept → done, with research and writing stages of their own), starts or stops waiting for the person, or finishes, one Live Activity update is sent to PushWard's API; the small figure the computer's island draws comes along (the research curve as a timeline, module cells and chapters as a gauge, stages otherwise), its numbers at most every half hour per task and paced over the month. The key stays in the keychain; only the project name, the first 40 characters of the task and one line about the stage leave the computer. The free plan's 5 live at once and 250 updates a month are kept here, and a failed push never touches the work (`docs/desktop-pushward.md`) |
| `src/notify.js` | calm OS notifications when the window is in the background (outline ready, auto-polished outline ready, waiting for acceptance, blocked, finished), with quiet-mode noise suppression, cooldown deduplication, and click-to-focus routing |
| (backend) rescue, failover, handoff and hands-free mode | 出错先自救 & 自动接管: after 3 failed check rounds another AI rescues with a different approach, and after repeated provider/program failures another healthy AI automatically fails over for writer or reviewer steps without interrupting the user; explicit cross-AI `handoff` on retry (`work.retry`), batch acceptance (`work.decide_all`), and hands-free deferred acceptance (`defer_person` / `work.defer_person`) where AI reviewers verify all criteria end-to-end so the user inspects everything once at delivery; 说一句话就能改 & 花了多少 (`super_agent/local_work.py`) |
| `src/quit-work.js` | Closing the app: asks when work is in hand, ends every AI program and the trainings on this computer before the app does, and goes on by itself at the next start |
| `src/stop-work.js`, `src/stop-words.js`, `src/held-work.js` | 「停下」 and 「继续」 said in the chat: ends what is running, says so only once it has ended, and remembers what is held until the person goes on |
| `src/stop-reasons.js` | Why stopped work stopped and what it lacks, collected from each floor's own ledger for the 总管, the floor's AI and the AI that mends errors |
| `src/machine-reach.js` | Whether a training machine answers right now: one short ssh, remembered for two minutes, asked while an answer about a stopped experiment is written |
| `src/source-ledger.js` | What a survey's earlier drafts cited and its floor has read, for the AI that rewrites the comparison and the one that reviews it |
| `src/trouble-desk.js` | what went wrong and may mend itself: tries again after 1, 5 and 15 minutes, waits for the quota to come back, remembers the appointment across restarts |
| `src/halt-notes.js` | one line in the chat for a step that stopped: says why and whether you need to do anything, follows it in place until it goes on |
| `src/mender.js` | what retrying cannot cure: an AI reads the error, log and the bad answer, says how to put it right, and the step is done again (three ways at most, another AI from the second) |
| `src/answer-repair.js` | an AI's answer that cannot be read goes back to the same AI once, with the one thing that is wrong named; it may not invent what is missing or turn a refusal into a pass. How long an answer is, is the AI's to decide: nothing is cut for it |
| `src/trouble-actions.js` | connects the research floor, papers, modules and outlines to the trouble desk; every retry goes through the floor's own way |
| `src/renderer/trouble-figure.js` | the picture of who is connected to whom and where it broke, one sentence and one button; shared by desktop and phone |
| `src/renderer/friendly.js` | plain words for newcomers: what went wrong in one sentence and what "帮我解决" does about it (sign in again, install, wait for the quota or let another AI plan, try again); after the work is put into the project, what changed per module and how to try it |
| `src/renderer/activity.js` | plain-Chinese live activity summary and elapsed time formatting for running and recently finished module steps |
| `src/phone.js` | the phone link (docs/mobile.md): a small local-network server for the phone's page; one-time QR pairing, a fixed list of actions, slim views |
| `src/mobile/` | the phone's page, laid out like a project thread in the Claude app |
| `src/tailnet.js`, `tailnet/` | 在外面也能用: the app's own Tailscale program (Go, tsnet) giving the phone link a fixed public https address (Funnel); built by `build/build-tailnet.js` |
| `src/attachments.js`, `src/attachment-types.js`, `src/renderer/chat-attachments.js` | Chat file/photo references: shared format limits, private storage and isolated AI staging, drag/drop/paste/pick and separate drafts for each conversation. See [attachment flow](../docs/desktop-chat-attachments.md). |
| `src/renderer/` | the page: welcome (three-step first-use guide), conversation, outline whiteboard, "AI 助手" drawer, left projects panel (a search box appears once there are more than 6 projects), cross-project attention popover ("待你处理"), one-click "省心托管" hands-free toggle (auto-plan, critique by the seated 点评席 or the one usual second opinion, revise, refine, default answers, zero mid-flight acceptance stops, silent quota throttle, planner quota failover; the finished work is never put into the project folder by itself: the user looks once and puts it in with one click), `Cmd/Ctrl+K` quick switcher (keyboard only) & shortcuts, right progress tree, live activity summary & elapsed timer, mid-flight steering message bar, cross-AI handoff selector, batch acceptance/question actions, and multi-file code/diff viewer with copy; light/dark follows the system |

## Entry points

    cd desktop
    npm ci            # Node 24; installs Electron, xterm, node-pty (its install script is allowed by name and version in package.json)
    npm start         # needs Python 3.10+ on PATH (or SUPER_AGENT_PYTHON)

## Windows installer

The app icon (one pen stroke that crosses over itself, dark on paper, chosen by the owner 2026-12-28) is in `build/resources/`:
`icon.svg` is the source, and `icon-small.svg` is its own drawing for 32 px and below. `npm run icons` makes `icon.png` (1024),
`icon.ico` (Windows, 16 to 256) and `icon.icns` (macOS) from them, which electron-builder picks up, and from `icon-mark.svg` (the
symbol alone) the phone page's PNG icons in `src/mobile/` and `icon-mark.png` for the Android app.

    npm run dist:win     # on Windows: fetch the pinned runtimes (build/runtimes.json), then build dist/SuperAgent-Setup-<version>.exe

The installer carries its own Python, Node.js (with npm) and Git (docs/desktop-installer.md); the installed app uses only those.
Letting an AI assistant install it from the repository: `docs/install-for-agents.md`. Flow charts of how it runs: `docs/desktop-flow.md`.
`test/installed.js "<path to Super Agent.exe>"` checks an installed app (CI job `desktop-installer`).

## Switches

* `SUPER_AGENT_PYTHON`: the Python to run the backend with (default: `python3`/`python`; `py -3` on Windows).
* `SUPER_AGENT_USER_DATA`: a different folder for the app's data and settings (tests, portable use).
* `SUPER_AGENT_OFFLINE=1`: never download the public module library; use only what is cached (tests).

Network: the app itself only downloads the public module library's index and modules (GET, raw.githubusercontent.com, at most once
an hour, every module checked against its sha256). Everything else that talks to the network is a program the user signed in to: the
AIs' own programs, and `gh` when the user shares a module or keeps a project on GitHub. When the computer has no `gh`, the app downloads
GitHub's pinned release once and checks its sha256 before using it.

There is no switch that starts work: only the native dialogs do (see the local approval design). Work needs Git on the computer.

## Tests

    npm test                       # main-process modules, real terminals, work copies, the real Python backend (Linux, macOS, Windows)
    xvfb-run -a node test/e2e.js   # the real window, driven by Playwright, with fake assistant programs (Linux; plain `node` on macOS)
    python -m unittest tests.test_local_backend tests.test_outline_plans tests.test_local_work   # the Python side (repository root)
