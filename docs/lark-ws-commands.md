# Lark command WebSocket bridge

This is a command-ingress component, not a deployed service. Based on main
063b9d0fd0ff482e5b196ede48a0ca74a87c4321. It does not connect, configure secrets,
send replies, dispatch to first_module, or change the hub's eight-hop workflow.

`LarkWSCommandBridge` takes a persistent SQLite path, trusted app/tenant/bot
identities and an exact `Source(tenant, app, chat, human)` allowlist. Empty or
mismatched allowlists fail closed. `build_handler()` registers only the official
SDK `im.message.receive_v1` callback. Import and construction have no network
side effects. It uses the repository-compatible `lark-oapi==1.7.5`.

Authentication MUST come from the official SDK authenticated WebSocket session.
`receive_sdk_event` is an internal callback seam for simulation, NOT a public
JSON API and NOT a replacement for the signed HTTP verifier. Event fields or
allowlist membership alone do not authenticate a network request. Do not expose
this method through an HTTP listener, queue producer, or generic event endpoint.

Only local-tenant human p2p text is accepted. The bridge checks app, tenant,
event type, sender type, bot exclusion, chat type, message type and source
allowlist. Decoded text is stored unchanged. Existing CommandInbox persists
message identity deduplication across redelivery, reconnect and process restart;
changed source/text under a reused identity is rejected. Every callback opens
and closes its own database connection so SDK callback threads do not share a
SQLite connection. Accepted items remain pending; delivery to first_module is a
separate explicitly enabled integration. No plan approval is inferred from text.

Deployment remaining: authenticated SDK client wiring, secure App Secret
provisioning with per-action approval, trusted tenant/bot/user/chat identity
bootstrap, durable database storage/access protection, operational supervision,
event subscription, app publication, and real-user p2p verification. Lark
international clients MUST specify `lark.LARK_DOMAIN`; the SDK defaults to
Feishu China. Keep payloads and secrets out of logs. Do not deploy with a wildcard
allowlist. No historical timestamp cutoff is imposed here: SDK-delivered retries
are deduplicated by message identity, not silently discarded by local clock age.

## Offline validation (2026-11-06)

13 bridge tests cover exact text preservation, first-module routing, persistent
redelivery deduplication, changed-content conflicts, scope/sender/allowlist
rejection, malformed JSON, revoked users, thread changes, concurrent delivery,
no-side-effect construction and official SDK dispatch of synthetic bytes.
With the official SDK installed in an isolated test directory, 77 focused tests
and 537 repository Python tests passed; compileall passed. The two upstream
provenance fixture suites were excluded because this materialized workspace does
not include their third-party fixture trees. No live connection/authentication,
server process, real event delivery or app publication was tested.

## Opt-in runtime wiring

`python -m super_agent.lark_ws_runtime` is disabled unless
`SUPER_AGENT_LARK_WS_ENABLED` is exactly `1`. Do not enable it until live
connection and credential provisioning are authorized. The standalone runtime
reads these environment variables, never writes a credential file, and never
accepts secrets on command-line arguments:

- `LARK_APP_ID`, `LARK_APP_SECRET`, `LARK_TENANT_KEY`, `LARK_BOT_OPEN_ID`
- `LARK_COMMAND_INBOX_PATH`: absolute path with an existing parent directory
- `LARK_COMMAND_ALLOWED_SOURCES`: strict JSON object with a nonempty `sources`
  array of objects containing exactly `chat_id` and `user_open_id`. No wildcards.

The runtime constructs the official SDK client with `lark.LARK_DOMAIN`, registers
only the command receive handler, and starts the blocking SDK connection with
reconnect enabled. Simulation tests mock start; no real connection was made.
Use a dedicated process, not a shared SDK host. SDK logs are suppressed during
client lifetime because exception messages can contain connection URLs; CLI
failure output is generic. Configuration objects hide all fields from repr.
This is deliberate data minimization, not operational monitoring. Supervisor,
health reporting and shutdown/restart validation remain deployment work.

Environment provision and process inspection can expose secrets to privileged
operators. Secure service credentials and storage permissions require separate
approved deployment work. No `.env` loader, credential persistence, automatic
publishing, reply sender or first-module execution is added.

Runtime follow-up: 10 additional configuration/startup tests passed, including
an official SDK client constructor with start and network calls mocked. The full
available Python suite now passes 547 tests, with the same two unavailable
third-party provenance fixture suites excluded. compileall passed. These results
do not certify live authentication, delivery, publication or service health.
