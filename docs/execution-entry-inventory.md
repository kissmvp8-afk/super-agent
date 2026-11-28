# Execution entry inventory

Baseline: `c10a240`.

Source: the C1 dossier, including its inventory and mismatch list. This document does not claim a fresh repository scan or target-machine test.

**No G-gate has passed.** This is an inventory and disposition specification, not proof that the proposed guards are installed.

## 1. Reading this inventory

The repository already executes desktop CLIs and performs GitHub mutations. C1 adds an authorization boundary to those existing routes.

The desktop work ledger and server HOLD/RUN are separate mechanisms. Server `control.json` locks do not currently protect desktop starts.

Each entry records:

- Caller or route.
- Baseline enforcement.
- Capability evidence.
- Required pilot disposition.

Evidence labels:

- **Dossier-confirmed**: the dossier contains an inspected description or excerpt supporting the entry.
- **Partial**: the entry exists, but its complete call graph or implementation was not inspected.
- **Unverified**: the supplied material does not establish the implementation, exact caller, command, or coverage.

A confirmed call site is not a verified security capability. No target-machine Codex isolation evidence was supplied.

Disposition labels describe required future behavior:

- **Boundary**: must use the new action-bound broker and final launch checks.
- **Disabled**: must reject before any process/network mutation.
- **Fixed diagnostic only**: may eventually be considered as a separate, bounded, explicitly authorized fixed action; not a generic command facility.
- **Outside pilot**: must remain unreachable from enabled pilot execution routes.
- **Existing server mechanism**: retains its current HOLD/RUN rules; not desktop execution authority.

No proposed disposition in this document is asserted to be enforced by this docs-only change.

## 2. Desktop AI process entry points

| ID / entry | Caller or route | Baseline enforcement | Capability evidence | Required pilot disposition |
| --- | --- | --- | --- | --- |
| P01 `desktop/src/planner.js::run`, plan mode | Planner consumers; complete main-process call graph **unverified** | Fixed provider/mode argv; text through stdin/task files; output/time limits; temporary directory for plan/text. No unified enablement or authority parameter | Provider CLI flags are observable configuration, not proof of isolation | **Boundary or disabled**, even for planning |
| P02 `planner.run`, write mode | `Worker.perform` write branch; other direct callers **unverified** | Worker obtains a ledger step; `run` itself checks no execution grant | Workspace lane and fixed recipe observed; actual filesystem/network confinement **unverified** | **Boundary**; Codex only after verification, otherwise disabled |
| P03 `planner.run`, review mode | `Worker.perform` review branch; other direct callers **unverified** | REVIEW arguments and one-use workspace snapshot; no action-bound execution authority | CLI read-only flags and snapshot behavior are observational; OS enforcement **unverified** | **Boundary or disabled**; “review” is not an exemption |
| P04 `planner.run`, text mode | Exact callers **unverified** | Fixed recipe, temporary directory, output/time bounds; no authority parameter | No target-machine confinement evidence | **Boundary or disabled** |
| P05 `planner.js` common `spawn` sink | `run()` after `resolveProgram(providers.commandOf(id))` and `argsFor` | Resolved executable; provider environment; `shell: where.shell`; timeout/output handling and `killTree` | Path resolution, executable pinning, shell behavior by platform, and content identity are not verified as an authorization boundary | Require one-use broker authority and final profile/workspace checks at this sink |
| P06 `planner.js` imported `execFile` and possible diagnostic helpers | Exact call sites **unverified**; only the import is shown | Actual helper arguments and gating **unverified** | Import alone does not prove a call or safe diagnostic | Inspect and enumerate; any actual call is **disabled** unless an explicit fixed diagnostic |
| P07 `Worker.begin` / `Worker.loop` / `Worker.perform` | Main work startup; `work.next` returns merge/write/review actions | `begin` assumes caller approval; ledger checks a live work grant; Worker does not validate new execution authority | Scheduling and ledger association are not process authorization | **Boundary** for each launch; no inference from `work.start` |
| P08 Worker retry/review cycles | Work loop and work ledger; exact recovery paths **unverified** | Work ledger tracks rounds and steps; SingleFlight/claim behavior is not an execution fencing token | No proof that a second process cannot start after an ambiguous first result | Require a separately authorized action for a new launch; block automatic retry on uncertainty |

The common spawn sink must remain protected even when called directly without the normal UI. Guarding only `Worker.begin` is insufficient.

### 2.1 Provider coverage

The dossier identifies seven providers in fixed planner mode tables. It does not provide target-machine validation for any of them.

| Provider | Baseline evidence | Capability evidence | Pilot disposition |
| --- | --- | --- | --- |
| `codex` | A plan recipe includes `exec`, `--skip-git-repo-check`, `-s`, `read-only`, `-`; complete recipes **unverified** here | Actual binary/version and native filesystem/network restrictions **unverified** | Sole nominated real provider, **disabled until verified** |
| `claude` | Example fixed recipe includes `-p` and `--permission-mode plan` | Flags are observational; complete native enforcement **unverified** | **Disabled** |
| `antigravity` | Listed among seven planner providers | Full recipe and capabilities **unverified** | **Disabled** |
| `kimi` | Listed among seven planner providers | Full recipe and capabilities **unverified** | **Disabled** |
| `grok` | Listed among seven planner providers | Full recipe and capabilities **unverified** | **Disabled** |
| `deepseek` | Example task-file recipe is shown in the dossier | Recipe does not establish confinement; native capabilities **unverified** | **Disabled** |
| `glm` | Listed among seven planner providers | Full recipe and capabilities **unverified** | **Disabled** |

`desktop/src/providers.js` was not inspected in the dossier. Its reported `commandOf` and `childEnv` roles must be checked before integration. The reported restriction to a provider's own API key is not independently verified here and would not by itself prove network or filesystem isolation.

No disabled provider may be selected as an automatic fallback.

## 3. Auxiliary desktop subprocess entries

These entries are outside the principal planner execution route and must not be omitted.

| ID / entry | Caller or route | Baseline enforcement | Capability evidence | Required pilot disposition |
| --- | --- | --- | --- | --- |
| A01 `desktop/src/main.js::runAgy` | Main-process capture flow; exact IPC/action callers **unverified** | Dossier identifies a capture call to `agy`; argv, environment, and guard details **unverified** | No isolation or action-authority evidence supplied | **Disabled** for pilot; do not grandfather as capture |
| A02 `agy -p /usage` | Usage/quota reading; exact helper and all callers **unverified** | Fixed command intent identified; detailed subprocess policy **unverified** | Readout may still start a credentialed program or use network; actual behavior **unverified** | **Disabled** initially; reconsider only as a bounded **fixed diagnostic** |
| A03 Authentication probes | Exact functions, files, commands, and callers **unverified** | No complete inspected probe inventory | Could execute programs or contact services; no capability evidence | **Disabled** from pilot until separately enumerated and tested |
| A04 Version/availability probes and `resolveProgram` internals | Planner setup and provider discovery; exact subprocess behavior **unverified** | Program resolution is observed; whether resolution spawns anything is **unverified** | Resolution is not executable-content verification | No implicit spawn during admission; any probe must be an explicit **fixed diagnostic** |
| A05 Other capture helpers | Main/capture integration; functions beyond `runAgy` **unverified** | Complete implementation **unverified** | No evidence of confinement or safe output handling | **Disabled** until enumerated; no raw-output bypass |
| A06 Main-to-Python backend process startup | stdio backend transport is confirmed; exact main initializer and spawn code **unverified** | Baseline private execution session does not exist | Trusted startup role is distinct from a user task executor | Inspect actual initializer; use a fixed trusted backend and inherited private pipe; no renderer-selected command/path |
| A07 Research / machine-power / independent runtimes | Phone has a research/machine-power branch using `b.approve === true`; runtime call graph **unverified** | Branch and status distinction noted; runtime authority and subprocess sinks **unverified** | Approval-looking state is not capability evidence | **Outside pilot** and unreachable from pilot execution; do not reinterpret status as an execution grant |

A fixed diagnostic must have fixed executable identity, fixed arguments, bounded output/time, an explicit caller policy, and a tested disposition. “Read-only” is not permission to pass arbitrary arguments.

## 4. GitHub and Git process/network entries

`desktop/src/github.js` wraps `gh` and `git`. Blocking a top-level publish button does not cover these low-level sinks.

All mutations in this section remain disabled in the pilot.

| ID / entry | Caller or route | Baseline enforcement | Capability evidence | Required pilot disposition |
| --- | --- | --- | --- | --- |
| G01 `GitHub.api(args, {input})` | High-level GitHub methods and possibly other callers; complete call graph **unverified** | Wraps `gh api`; handles authentication errors; no new execution authority | HTTP method and arbitrary argument coverage **unverified** | Deny mutation and unknown forms at the low-level sink; no generic forwarding |
| G02 `GitHub.git(folder, args, ...)` | Publish/deliver/sync and other Git operations | Uses `git -C`, disabled hooks path, `commit.gpgsign=false`; no action-bound authorization | Hook/signing controls reduce some behavior but do not prove filesystem/network confinement | Deny mutation and unknown forms; any read-only form needs an explicit allowlist |
| G03 `GitHub.createRepo` | `publish` and/or main callers; complete direct caller list **unverified** | `POST user/repos`, with collision retries; no independent persisted execution grant | Remote repository creation is a mutation; actual account behavior not tested | **Disabled**, including retries |
| G04 `GitHub.publish` | Main `github:publish` IPC | Button action; Git init/add/commit and push to origin | Local writes and remote push are explicit; no action-bound grant | **Disabled** |
| G05 `GitHub.deliver` | Main `deliverToGitHub`; `github:deliver` | Main requires finished work; custom index, commit-tree, push, PR creation | Finished work is not publication authority | **Disabled** |
| G06 `GitHub.merge` | Main `mergeWith`; desktop or phone merge route | Per-operation desktop native confirmation or phone confirmation; merge PUT, branch DELETE, then sync | Confirmation is not a durable action-bound execution grant | **Disabled** |
| G07 `GitHub.sync` | Merge continuation; other direct callers **unverified** | Exact implementation/argv **unverified** | Local and possible network effects require inspection | **Disabled**, not assumed read-only |
| G08 `GitHub.refresh` | PR refresh/status callers; complete list **unverified** | Reads PR open/merged/closed state through `gh api` | Read-only API intent observed; actual credential/network scope **unverified** | No generic API exemption; disabled unless separately approved as fixed metadata |
| G09 `github:repos` | Main IPC | Exact handler and underlying commands **unverified** | Name alone does not prove read-only behavior | Inspect; disabled from pilot pending a fixed metadata disposition |
| G10 `github:take` | Main IPC | Exact handler and underlying commands **unverified** | May affect local state; cannot infer semantics from name | **Disabled** pending inspection |
| G11 `gh` authentication/account probes | Exact callers and commands **unverified** | Dossier confirms `gh` wrapper, not a complete authentication probe implementation | Credentials/network use **unverified** | **Disabled** unless separately enumerated fixed diagnostics |
| G12 `desktop/src/share.js` publication | Module sharing and Yu-Gong PR flow reported; callers and exports **unverified** | File was not read; publication redaction and write guards **unverified** | Separate GitHub-write route; no execution-authority evidence | **Disabled**, at high-level and low-level mutation paths |

Read-only metadata may be considered separately, but no raw `gh` or `git` argument interface is permitted as a diagnostic shortcut.

The existing desktop GitHub documentation describes application-managed pushes and no AI push/force-push. That policy is useful context, not proof that every underlying mutation requires a current execution grant.

## 5. Main-process and phone routes

These are authorization ingress or orchestration points, not necessarily distinct process sinks. They must still be tested because they can reach the sinks above.

| ID / route | Caller and baseline behavior | Baseline enforcement | Capability evidence | Required pilot disposition |
| --- | --- | --- | --- | --- |
| R01 Main fixed-action IPC handlers | Renderer to main; dossier reports 34 fixed actions | `fromOurPage` origin check | Trusted page origin is not action-bound authorization | Route affected actions to broker or deny; no generic privileged dispatch |
| R02 `approveWith` | Approves latest outline, then calls `begin` | Checks version, asks `decide`, calls `outline.approve`, then `work.start` / Worker | Outline and work grants are scheduling/history, not new execution authority | Separate outline approval from execution confirmation |
| R03 Main work start/begin | Local UI or phone `startWork`; exact function call graph **unverified** | Work/permit checks and `work.start` association | No current `ExecutionGrant` | Work may be prepared; launch requires broker |
| R04 `deliverToGitHub` | Main delivery action | Requires finished work | Completion is not publication authorization | **Disabled** |
| R05 `mergeWith` | Main merge action | Caller-provided confirmation callback | Callback result is not a persisted action grant | **Disabled** |
| R06 `phoneActions.mergePr` | Phone merge maps to `mergeWith(request, async () => true)` | Phone has already shown its confirmation card; no desktop prompt on this path | Phone confirmation is not local execution issuance | **Disabled**; remove effective unconditional-confirmation mutation path in wiring |
| R07 Phone `approve` | `PhoneLink` to `approveOutline`, with request/version/scope | Fixed action and scoped request validation | Phone approval does not establish executor capabilities | May record permitted outline state or request local confirmation; cannot issue execution grant |
| R08 Phone `start` | `PhoneLink` to `startWork` | Fixed action, scope, request ownership checks | Existing start state is not launch authority | No launch without local broker confirmation |
| R09 Phone `merge` | `PhoneLink` to `mergePr` | Phone confirmation and `allowStart` policy described | No independent action-bound grant | **Disabled** |
| R10 Phone `decide` / `retry` | Main action table and work ledger | Work/acceptance rules; exact retry route **unverified** | Acceptance is not process authorization; retry may cause another launch | Keep status/acceptance distinct; any resulting launch requires new valid authority |
| R11 Phone displayed `state.grant` | Phone UI/status | Display grant is not the same as `work_grants` | Display fields are not credentials | Data only |
| R12 Research/machine-power approval branch | Phone branch uses `b.approve === true` | Exact runtime route **unverified** | Must distinguish state from authority | **Outside pilot**; do not treat this boolean as a grant |

Phone requests may prepare work, show state, and request local confirmation. They cannot issue execution grants in v1.

The offline Python `PhoneApprovals.accept_answer` mechanism remains distinct: it checks an explicit button answer and precise task/card conditions and returns `execution_verified: False`.

## 6. Workspace and local mutation surfaces

C1's principal sink inventory concerns process launches and network writes. Local workspace mutations are included because their identities and outcomes affect action binding.

| ID / entry | Caller or route | Baseline enforcement | Capability evidence | Required pilot disposition |
| --- | --- | --- | --- | --- |
| W01 `desktop/src/workspace.js` lane/snapshot/commit behavior | Worker write/review and post-write processing | `lane`, `snapshot`, and `laneCommit` usage is described; full file was not inspected | Internal process calls, path protections, and exact Git use **unverified** | Inspect before wiring; bind workspace/baseline and guard any discovered process sink |
| W02 Worker merge step | Worker loop `step.action === 'merge'`; exact implementation **unverified** | Work ledger sequencing | This is not necessarily GitHub PR merge; mutation details **unverified** | Bind to authoritative work state; do not assume existing grant covers arbitrary local mutation |
| W03 `projectHead`, `deliverable`, `markDelivered` | Workspace/delivery integration | Existence reported, implementation **unverified** | Reported no-remote workspace model is not independently verified here | Inspect; publication stays disabled |
| W04 Planner task files and temporary directories | `planner.run` task material and plan/text scratch space | Task file or stdin; temporary-directory cleanup described | Safe cleanup and prompt transport do not establish confinement | Include task material in input digest; protect paths and retain classified evidence |
| W05 New execution evidence spool/import | Proposed capture/evidence modules, not baseline functionality | No baseline implementation | Protected storage and sanitization require new tests | Restricted bounded capture only; never a renderer-selected path |

Do not label local Git operations safe merely because a workspace is reported to have no remote. Hooks, filters, configuration, subprocesses, and path handling require inspection of the actual implementation.

## 7. Python and server-side boundaries

These entries must not be mistaken for desktop authorization or silently absorbed into the pilot.

| ID / entry | Caller or route | Baseline enforcement | Capability evidence | Required pilot disposition |
| --- | --- | --- | --- | --- |
| S01 `super_agent/github_provider.py::GitHubRepositoryProvider.create_private` | Optional experimental provider; full caller graph **unverified** | `enabled=False` by default; in-memory token; private repository POST, 201 required | No live integration evidence; separate REST mutation path | **Outside pilot**, remain disabled |
| S02 `GitHubRepositoryProvider.lookup` | Experimental provider callers **unverified** | Detailed lookup/enablement behavior **unverified** | Network read path; no desktop execution authority | **Outside pilot**; no automatic fallback |
| S03 Server planning consumption | Existing intake/command planning routes | `require_planning_consumption`, explicit RUN code gate and command/source constraints | Dossier-confirmed server authorization model | **Existing server mechanism**, unchanged |
| S04 Server question/card sending | Existing RUN v2 send paths; actual transport call sites **unverified** | `require_send_grant`, exact card/recipient constraints, send code gate | Authorization model confirmed; complete network sink inventory **unverified** | **Existing server mechanism**, not pilot CLI authority |
| S05 Server answer/listener path | Existing RUN v3 paths; exact external transport call sites **unverified** | `require_answer_grant`, exact operator/card constraints, listener code gate | Answer acceptance is not execution authorization | **Existing server mechanism**, unchanged |
| S06 `super_agent/local_backend.py::handle` | Desktop stdio requests | Dispatches outline/work/request operations; no baseline execution protocol | No privileged main/backend execution session exists at baseline | Add separate authenticated privileged dispatcher in later wiring; ordinary dispatch cannot issue grants |
| S07 `PhoneApprovals.prepare` / `accept_answer` | Offline ask/answer adapter | Explicit button, operator/card/revision checks; `execution_verified: False` | Authenticated answer, not process permission | Preserve semantics; never convert answer directly into execution grant |

`super_agent/local_planner.py` is confirmed to construct prompts and parse model-marked JSON rather than execute a program.

`WorkLedger`, `OutlineLedger`, `Workflow`, and the intake/command ledgers are state/rule components. Their local database writes are not evidence of a process launch. Their complete internals are not claimed as a repository-wide side-effect audit.

The dossier does not provide an exhaustive list of server HTTP client call sites. Rows S04 and S05 explicitly leave those transport details unverified rather than inventing functions or paths.

## 8. Capability evidence register

The following categories describe evidence quality, not asserted baseline capability identifiers.

| Capability category | Available evidence | Classification for pilot |
| --- | --- | --- |
| Fixed invocation recipe | Planner mode tables and example arguments are inspected | Observational; must be pinned in a profile |
| Prompt not used as shell syntax | Dossier reports fixed argv plus stdin/task-file transport | Observational; platform shell resolution still needs review |
| Filesystem read-only / write scope | CLI permission flags and workspace snapshots | Unsupported until actual native enforcement is verified |
| Network restriction | No target-machine enforcement evidence supplied | Unsupported |
| Environment restriction | `childEnv` behavior reported, underlying file not inspected | **Unverified**; not isolation proof |
| Executable identity/version | Resolution occurs; content/version binding does not exist at baseline | Unsupported until pinned and verified |
| Output/time bounds | Planner limits, timeouts, and stop logic described | Observational; not evidence that secrets cannot escape |
| Process-tree stop | `killTree` and AbortSignal described | Best effort; platform behavior **unverified** |
| Instantaneous revocation | No per-tool native enforcement evidence | Unsupported |
| Once-only launch | Work-step claims exist but no new intent/grant-use boundary | Unsupported until atomic claim and replay tests pass |
| Safe publication | Redaction machinery exists; full share path not inspected | **Unverified**; publication remains disabled |

For each enabled profile, record the exact binary/version, platform, evidence source, test date, expiration, and invalidation conditions.

A required capability classified unsupported or unverified causes denial. Do not relabel a prompt instruction as enforced capability evidence.

## 9. Coverage verification required before G1

A later repository scan must enumerate actual findings, including aliases and wrappers, rather than merely ban the word `spawn`.

Required coverage work:

1. Inspect `providers.js`, `permits.js`, `share.js`, workspace internals, and relevant main startup.
2. Enumerate every `spawn`, `execFile`, shell wrapper, process runner, direct HTTP mutation, and publication helper.
3. Trace direct and indirect callers, including phone and low-level adapters.
4. Resolve every unverified row or leave the route disabled and prove it unreachable from pilot entry points.
5. Add newly discovered entries to this inventory.
6. Pair static findings with injected process/network adapters.
7. Assert zero adapter calls on denied direct calls, not only denied UI actions.
8. Test every planner mode, provider fallback, retry path, and GitHub low-level mutation path.
9. Verify that default policy and code gate cause no real CLI launch or GitHub mutation.
10. Run existing HOLD/RUN regressions without changing their protocols.

Tests must use temporary state and synthetic credentials. No account, service enablement, real publication, or live provider call is required for the new-files portion.

## 10. Known limitations and unresolved items

- This inventory is exhaustive only with respect to the supplied dossier's discoveries, not a fresh repository-wide audit.
- Files marked unread in the dossier remain unverified here.
- An imported process API is a review lead, not proof of a call site.
- Complete GitHub metadata, auth-probe, backend-startup, capture, and independent-runtime call graphs are unavailable.
- The original desktop tests were listed but not inspected in the dossier.
- No new module implementation or test execution output accompanies this inventory.
- New contract schemas, envelope encoding, limits, and exported denial codes must be reconciled with the companion protocol and actual implementation.
- No live capability evidence or real-provider readiness is established.
- Adding standalone new modules cannot close existing bypasses until existing callers are wired or denied.
- No G-gate has passed.
