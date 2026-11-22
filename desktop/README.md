# desktop (the Super Agent desktop app)

## Responsibility

A plain, minimal desktop app for people who are not developers:

* choose a project folder;
* say what you want in everyday words;
* tell it which AI services you have (Claude, ChatGPT/Codex, Gemini, Kimi, Grok, DeepSeek, GLM), connect them (sign in to the vendor's
  own program in a terminal inside the app, or paste an API key that goes to the system keychain), and choose who writes code, who
  checks it and who looks at the screens, with a recommendation for each.

It replaces Lark as the way the owner talks to Super Agent (`docs/desktop.md`). It does not change any existing module. Requests go
into the existing command inbox through the new local channel (`super_agent/local_channel.py`). A request can be **planned**: the
planning AI runs in a new empty temporary folder (never the project) and writes an outline that you edit and approve
(`docs/desktop-planning-design.md`). Nothing is claimed, sent or executed, and no project file is changed, until the start approval is
implemented (`docs/desktop-local-approval-design.md`).

## Files

| File | What it does |
| --- | --- |
| `src/main.js` | the main process: the window (sandboxed, no Node, no navigation, no new windows, no permissions), the list of actions the page may call (each checked), wiring |
| `src/preload.js` | the only API the page gets (`window.superAgent`) |
| `src/providers.js` | the 7 AI services (5 sign in to their own program, DeepSeek and GLM use an API key through OpenCode), the 3 jobs, the recommendation rule (`docs/desktop-model-recommendations.md`), detection and launches |
| `src/planner.js` | runs the planning AI's own program non-interactively in a new empty temporary folder: constant command lines, the request only through stdin or request.md, only that provider's key, bounded output, time limit, cancel |
| `src/secrets.js` | API keys, encrypted with Electron safeStorage (system keychain); refused where no real keychain exists; never returned to the page |
| `src/terminals.js` | the in-app terminals (node-pty): fixed launches only, bounded input, at most 6, all closed on exit |
| `src/backend.js` | the Python backend (`python -m super_agent.local_backend`) over stdio pipes: no port; a broken pipe fails requests instead of crashing the app |
| `src/settings.js` | the app's own settings: the project folder, the chosen services, sign-in marks and who does which job; never a credential |
| `src/renderer/` | the page: welcome, conversation, the outline (plan, edit, revise, second opinion, approve), the "AI 助手" drawer with its terminal |

## Entry points

    cd desktop
    npm ci            # Node 24; installs Electron, xterm, node-pty (its install script is allowed by name and version in package.json)
    npm start         # needs Python 3.10+ on PATH (or SUPER_AGENT_PYTHON)

## Switches

* `SUPER_AGENT_PYTHON`: the Python to run the backend with (default: `python3`/`python`; `py -3` on Windows).
* `SUPER_AGENT_USER_DATA`: a different folder for the app's data and settings (tests, portable use).

There is no switch that starts work: see the local approval design.

## Tests

    npm test                       # main-process modules, real terminals, the real Python backend (Linux, macOS, Windows)
    xvfb-run -a node test/e2e.js   # the real window, driven by Playwright, with fake assistant programs (Linux; plain `node` on macOS)
    python -m unittest tests.test_local_backend   # the Python side (from the repository root)
