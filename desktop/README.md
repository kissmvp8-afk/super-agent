# desktop (the Super Agent desktop app)

## Responsibility

A plain, minimal desktop app for people who are not developers:

* choose a project folder;
* say what you want in everyday words;
* connect the three AI assistants (Claude writes code, Codex checks code, Gemini looks at the screens) by signing in to their own
  command-line programs in a terminal inside the app.

It replaces Lark as the way the owner talks to Super Agent (`docs/desktop.md`). It does not change any existing module. Requests go
into the existing command inbox through the new local channel (`super_agent/local_channel.py`). They are only **recorded**: nothing is
claimed, planned, sent or executed until the local approval protocol is designed and accepted (`docs/desktop-local-approval-design.md`).

## Files

| File | What it does |
| --- | --- |
| `src/main.js` | the main process: the window (sandboxed, no Node, no navigation, no new windows, no permissions), the list of actions the page may call (each checked), wiring |
| `src/preload.js` | the only API the page gets (`window.superAgent`) |
| `src/assistants.js` | the three assistants, their install commands, and detection (installed? which version?) through the user's own login shell |
| `src/terminals.js` | the in-app terminals (node-pty): fixed launches only, bounded input, at most 6, all closed on exit |
| `src/backend.js` | the Python backend (`python -m super_agent.local_backend`) over stdio pipes: no port; a broken pipe fails requests instead of crashing the app |
| `src/settings.js` | the app's own settings: the project folder and which assistants the user said they signed in to; never a credential |
| `src/renderer/` | the page: welcome, conversation, the "AI 助手" drawer with its terminal |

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
