# super-agent 独立代码审核 — 2026-11-10 UTC

> 审核对象是 Claude 分支的固定提交 `c5c8234ec25fa4367bb188731a5ab94ac2631b68`。
> 本 PR 基于 main `4b08870211ebeec2a8897d4c00aa476b71c23689`，仅新增本目录的审核材料。
> 结论为“修复后复审”；下面的 7 个反例在被审版本上应失败，尚未表示已修复。

结论：修复后复审。当前不建议合并本次整合分支；不能作为上线或端到端验收通过的依据。
发现 4 项 P1、3 项 P2。仓库原有回归通过，但 7 个独立合成反例均复现了缺陷。
原代码审核阶段只在本地独立检出与临时目录内读取代码、测试；没有修改业务代码、main、远程分支、服务器或生产数据，没有发送真实飞书消息、运行真实任务或调用模型。唯一的“执行反例”是测试自建 Git 仓库的合成 fsmonitor，它只在临时目录创建标记文件。没有读取真实密钥、数据库、用户回执或素材。

## 一、核实后的版本与范围

截至审核结束再次通过 GitHub connector 核实：

- main：4b08870211ebeec2a8897d4c00aa476b71c23689
  https://github.com/kissmvp8-afk/super-agent/commit/4b08870211ebeec2a8897d4c00aa476b71c23689
- Claude 分支：claude/kind-mayer-3ruiks
- 实际审核 HEAD：c5c8234ec25fa4367bb188731a5ab94ac2631b68，提交时间 2026-11-10T03:02:32Z。
  https://github.com/kissmvp8-afk/super-agent/commit/c5c8234ec25fa4367bb188731a5ab94ac2631b68
- 旧 b74f166 的完整 SHA 为 b74f1661e9508a377eb60748d43c307178b81f01。其后 2a09e7c4d5e6e0de252b361406eaed20952e6f80 合入 protected-runtime 分支 08db44edd4f8d70b68d5dc53dbf26705e74b8262，再有本次 HEAD 的源码整合及队列恢复改动。
- 交接分支仍为 cb427ef5f375fd8a9b7f025ce115118517ff5b8e。
  https://github.com/kissmvp8-afk/super-agent/blob/cb427ef5f375fd8a9b7f025ce115118517ff5b8e/handoff/server-20261110/README.md
- 相对 main 的完整差异：113 个文件，11101 行新增、41 行删除。范围含规划入口/规则门禁/身份及精确取卡、资源库 v2、Heracles v4 接收器、资源队列和恢复工具、盘点与比对工具、测试与文档。
  https://github.com/kissmvp8-afk/super-agent/compare/4b08870211ebeec2a8897d4c00aa476b71c23689...c5c8234ec25fa4367bb188731a5ab94ac2631b68

已阅读 README、docs/architecture.md、交接 README 与 READ_ONLY_INVENTORY.md、整合记录、protected-runtime/exact-task-card/rules 文档及相关代码约束。约束包括：原生 8 hops 不重置；审核轮数不等于 hops；真实认证不能由 JSON 字段或角色标签代替；旧已决定测试卡不重发；未知外部发送结果不自动重试；附件签名不是安全扫描。

## 二、按严重程度排序的问题

### F1 — P1：所谓只读盘点会执行仓库配置的 fsmonitor 命令


**位置**：tools/server_inventory.py:158、162（_git_state -> git status）。
https://github.com/kissmvp8-afk/super-agent/blob/c5c8234ec25fa4367bb188731a5ab94ac2631b68/tools/server_inventory.py#L158

**触发**：命名 root 是 Git 工作区，.git/config 设置了命令型 core.fsmonitor。

**实际复现**：在测试临时 Git 仓库设置一个只 touch 临时标记的 fsmonitor，再调用 collect_root，标记出现。--no-optional-locks 不会禁用该命令。

**影响**：盘点以操作者权限执行目录内配置的命令，违反只读、无任务执行的契约；若配置被篡改或本身带副作用，可能写文件、联网或读取盘点范围以外的数据。此处没有证明远程提交本身能够设置受害服务器 .git/config，风险条件是已有本地 Git 配置。

**建议**：首选去掉自动 Git 工作区探测，改为显式可选且信任边界独立的步骤；若保留，至少显式禁用 fsmonitor 与其他可执行扩展，审查 Git status 的过滤器/配置副作用，使用固定 Git 程序与受控环境，并加入命令型 fsmonitor 的无执行回归。

**复现测试**：InventoryProbes.test_inventory_does_not_execute_git_fsmonitor。

### F2 — P1：敏感命令行参数值只要形似绝对路径仍原样输出


**位置**：tools/server_inventory.py:105–110。
https://github.com/kissmvp8-afk/super-agent/blob/c5c8234ec25fa4367bb188731a5ab94ac2631b68/tools/server_inventory.py#L105

**触发**：ExecStart 包含 --token /FAKEabc123 这类路径形凭据；斜线可出现在真实 base64/密码值中。类似地，形似选项的值也会被当作选项保留。

**实际复现**：redact_arguments(['/usr/bin/worker','--token','/FAKEabc123']) 返回原值 /FAKEabc123。

**影响**：向审核者外发 inventory 时会直接带出该参数值。普通短位置参数已经遮蔽，不代表所有短 token 都已遮蔽；这里是假数据复现，没有读取任何真实命令行。

**建议**：按已批准启动命令的具体参数语义做白名单；敏感选项后一个参数无论长短、是否路径都遮蔽。只对明确允许的 --control-dir 等路径参数保留路径，未知参数值默认遮蔽，不能凭外形放行。

**复现测试**：InventoryProbes.test_sensitive_option_value_is_redacted_even_if_path_shaped。

### F3 — P1：资源审核驱动与固定上游 /v1/state 契约不兼容，首张卡无法发送


**位置**：runtimes/resource_review/resource_queue_card_review.py:136–143，尤其 141。
https://github.com/kissmvp8-afk/super-agent/blob/c5c8234ec25fa4367bb188731a5ab94ac2631b68/runtimes/resource_review/resource_queue_card_review.py#L136

**上游证据**：tests/fixtures/agent_autoloop_22312e1/kernel/query.ts:48 的 cardView 不返回 about；stateOf 使用该视图。
https://github.com/kissmvp8-afk/super-agent/blob/c5c8234ec25fa4367bb188731a5ab94ac2631b68/tests/fixtures/agent_autoloop_22312e1/kernel/query.ts#L48

**触发**：驱动对接仓库固定的正常上游 canonical card。它要求 c.get('about') == ask['about']，因此匹配列表为空。

**实际复现**：使用 Node 执行真实固定上游 reducer/store/cardView 产生卡片；仅提取并运行被审驱动的 exact_card 原函数，断言失败。没有启动 SDK、真实 hub 或完整驱动。

**影响**：活动阶段停在 card_claim_attempted，候选已占用 lifetime 目录，监督器后续判 blocked；功能被首项堵住。若服务器 hub-only.mjs 另有字段补丁，则需提供源码证据，不能假定它修正了契约。

**建议**：复用已存在的 ExactTaskCardReader/ProtectedHubCardReads，核对 run、task lane、source、版本及全部 deliveries 后，从可信 raw projection 补 about。不要仅删掉 about 判断而丢失任务绑定和历史投递证明。为实际队列驱动加入固定上游的隔离合约测试。

**复现测试**：DriverContractProbe.test_queue_selector_accepts_actual_upstream_canonical_card。

### F4 — P1：人工 retire 未与运行中的发送者互斥，可能跳过仍在发送的卡


**位置**：runtimes/resource_review/resource_review_retire.py:39–47；resource_review_supervisor.py:79–80、62–65。
https://github.com/kissmvp8-afk/super-agent/blob/c5c8234ec25fa4367bb188731a5ab94ac2631b68/runtimes/resource_review/resource_review_retire.py#L39

**触发**：驱动已写 send_attempted / attempted，SDK 调用仍在途；此时 classify 也返回 blocked。另一个操作者进程调用 retire，函数既不取 supervisor.lock，也不取现有 state/listener.lock。

**实际复现**：合成账本置于上述阶段，持有两把对应锁时 retire 仍成功写 retired.json。测试使用临时目录和假证据，不发送消息。

**影响**：在途发送随后可能成功，但监督器优先相信 retired 标记，将该目录视为已解决，原驱动退出后可发送下一张卡；前一张仍可能待答却不再恢复监听，破坏“最多一张待决定卡”的保证。操作者文本是本地断言，不是原子地证明发送已经停止。

**建议**：要求先停止并确认无子发送者，retire 在同一互斥协议下获取监督器与监听锁后重新检查账本，再发布标记；驱动也须拒绝已 retire 的目录。加跨进程、在途调用返回与 retire 竞争测试；不能只以一次 classify 判定活跃性。

**复现测试**：RetireRaceProbe.test_retire_refuses_while_supervisor_and_sender_hold_locks。

### F5 — P2：敏感文件过滤只看 basename，敏感父目录里的普通源码仍被读取并哈希


**位置**：tools/server_inventory.py:195–198、230。
https://github.com/kissmvp8-afk/super-agent/blob/c5c8234ec25fa4367bb188731a5ab94ac2631b68/tools/server_inventory.py#L195

**触发**：授权 root 下有 credentials/session.py、secrets/local.py、config/runtime.py 等目录结构；目录名不在固定跳过集合，文件名本身不命中敏感词。

**实际复现**：临时 credentials/session.py 被读出 SHA-256。输出不含原文，但违反敏感文件不读的限制，低熵内容的摘要也可被猜测比对。

**建议**：在遍历目录时过滤敏感目录，且对整个相对路径的每一组件执行敏感检查；对硬链接、root 本身及路径重定向也明确策略。保留正常 auth 相关源码仅列元数据的保守行为。

**复现测试**：InventoryProbes.test_sensitive_parent_directory_is_not_hashed。

### F6 — P2：pending 队列只查前 100 条，可能把可审核候选永久当作 idle


**位置**：runtimes/resource_review/resource_review_queue.py:46–55；resource_review_supervisor.py:107–110。
https://github.com/kissmvp8-afk/super-agent/blob/c5c8234ec25fa4367bb188731a5ab94ac2631b68/runtimes/resource_review/resource_review_queue.py#L46

**触发**：按 id 排序的前 100 条 pending 均未完成分析、已有终止目录或被其他过滤条件排除，第 101 条已准备好。前 100 条可能永远保持 pending。

**实际复现**：真实临时目录库插入 101 个候选，仅给排序最后一项完成合成分析；next_action 返回 ('idle', None)，未返回可发送的候选。

**影响**：停止推进且无 blocked 提示，不是受控的完整队列遍历。已决定集合达 100 时明确 blocked 是另一项已写明的容量限制，不与本问题混淆。

**建议**：采用有界游标分页，或在数据库中筛选真正 eligible 的候选；无法覆盖完整 pending 集合时显式 blocked/incomplete，不能宣称 idle。补充前页全不可用、后页可用的回归。

**复现测试**：PaginationProbe.test_ready_candidate_beyond_first_page_is_not_lost。

### F7 — P2：宣称“仅账本、不读密钥”的 --recover-commit 仍先读取所有 hub role credentials


**位置**：runtimes/resource_review/resource_queue_card_review.py:61–66、75–78；模块顶层还强制 SDK 安装并导入。
https://github.com/kissmvp8-afk/super-agent/blob/c5c8234ec25fa4367bb188731a5ab94ac2631b68/runtimes/resource_review/resource_queue_card_review.py#L61

**触发**：从 CLI 使用 --recover-commit。即使恢复函数本身只读 planning 账本，也会先 protected(...role-credentials.json, contents=True)。

**实际复现**：用假的 load_config/pairing 和记录访问的 protected 运行 CLI main；角色凭据访问发生在 recover_commit 之前；模拟拒绝此访问时恢复根本未被调用。本审核未打开真实凭据文件。

**影响**：违反恢复模式的数据最小化承诺；没有 hub 访问权限或 SDK 环境的离线恢复也无法进行。没有发现该路径实际建立 SDK 客户端或发送消息，因此不扩大为“恢复会联网”的断言。

**建议**：尽早分流恢复模式，仅加载恢复验证必需的受保护身份绑定；角色凭据、应用密钥及 SDK 导入移入发送/监听分支，并在 CLI 级测试断言恢复模式零凭据访问、零 SDK 构造、零网络。

**复现测试**：DriverContractProbe.test_ledger_recovery_does_not_read_role_credentials。

## 三、用户目标与现状

1. Hermes 接收原话：仓库 CommandInbox/WS bridge 与 HermesPlanningHandoff 保留原文和消息身份，存在重放冲突及并发去重测试。回调接口必须只接官方认证 SDK，不能公开为 JSON API。当前服务器 Hermes 未在交接检查内，本轮也没有查其进程/凭据，不能认证它现在实际接收了任务。
2. Athena 规划与选项卡：受保护入口检查精确任务/版本/用户绑定；已有代码避免用角色标签认证，也不把选项点击当开发执行授权。服务器 planning-v4 和 hub-only.mjs 缺失，HOLD 仅是交接/历史证据，不是本轮实时复核。资源队列的独立驱动仍有 F3 的契约错误，不能用通用入口的测试通过来替代。
3. Heracles 接收并隔离素材：实际交接版本是 receiver-v4-receipts。可信任务请求、跨 app 映射、选项批准和接收原字节/摘要均有代码；请求取消/过期、重复消息、损坏、超限、下载结果不明受测试覆盖。素材仍保持 quarantined，不提供释放或执行路径。文件魔数检查仅是格式提示；没有恶意软件扫描，malware_scanned=False、available_for_execution=False 的回执表述是正确的。
4. 资源卡：新 ResourceLarkSender 的用户正文恰为“能干什么”和“优点”两行，三个逐项按钮；完整候选/分析摘要在后台合同中绑定。仅 selected 进入批准导出，pending/rejected/deferred 分开，选择不等于可执行或许可证认证。当前公开批准索引重读后仍只有 google-gemini/gemini-cli，固定 revision 62bab5b232c15b925d31e655ce844ab939c882b7，Apache-2.0；未把其他候选算作已批准。索引文件 blob 为 8b29bb9f1dc8e5aa42c5588d5aaddc629009febf。
   https://github.com/kissmvp8-afk/open-source-resource-library/blob/main/catalog/approved.json
5. 任务→规划→开发→测试→审核→交付：尚未打通。仓库实际执行器是模拟接口，scope/context 属可信调用方配置，未实现完整多租户/模型执行隔离。资源分析 CLI 的 plan 模式与提示语不能单独证明 OS 沙箱；本次没运行模型或验证它的工具访问范围。ActionPreflight 查询 KnowledgeStore 的 resource 元数据；与资源批准库的实际持续同步也不是本轮验证成果。

## 四、快照、依赖、启动和数据兼容性

自行通过 Git 对象重算 133 个交接源码/测试的 SHA-256，全部符合 source_sha256.json，sources/ 无清单外文件。另有 11 个队列候选文件，仍属未部署候选。
按映射与审核 HEAD 独立比对：

| 交接 release | 文件总数 | 相同 | 不同 | 未带入 |
| --- | ---: | ---: | ---: | ---: |
| preflight | 46 | 45 | 1 | 0 |
| review release | 50 | 37 | 8 | 5 |
| Heracles | 19 | 17 | 2 | 0 |
| catalog | 18 | 17 | 1 | 0 |

与 Claude 的 provenance 清单一致。Heracles 平铺运行模块未改动；两处不同是 vendor 包的映射副本。review 的 5 个未带入项是历史一次性驱动，未执行它们。

这仅证明“交接 Git 字节与清单一致”和“本分支相对快照的差异”，不证明服务器当前状态或内存加载字节。服务器 SHA 观察来自交接方，本轮没有登录服务器重新测量。

启动契约：交接注明 planning 以 python -m super_agent.athena_planning_entry --control-dir ... --serve 启动，Heracles 以独立 service.py 平铺模块启动，hub 依赖独立 Node 24 toolchain；队列代码硬编码服务器 ROOT/CATALOG 和固定 app 身份，不能直接当通用入口运行。未添加队列 systemd 单元。依赖使用隔离 venv 安装 lark-oapi==1.7.5；本地 Python 3.12.14、Node v24.22.1、Git 2.52.0。传递依赖见 dependencies.txt；没有凭据或服务器依赖清单，不能保证服务器安装环境相同。

持久化与恢复：planning sender 在外部发送前记 attempted；回执/发送未知不自动重发，卡片事件和一次消费有持久去重。completed→catalog→completion 的新增恢复函数会重新验身份/绑定，catalog 以事件去重，marker 用 fsync 和硬链接原子发布且不覆盖；已有离线测试通过。多个数据库和文件之间没有全局事务，未知 outcome 仍需人工核对。主循环只对失败 commit 在本进程内阻止再次尝试，并非跨重启的失败记忆。

迁移：新增表/不可变触发器主要是增量创建，未见清空旧表的迁移；本次没有真实数据库内容和 schema 可供验证，未做生产迁移或回滚演练。老版代码能否理解新 rule/resource 行、触发器和未完成激活，不能靠换回源码目录保证。后续需保留原始账本及一致备份，用合成或脱敏 schema 测升级/中断/降级。停止队列不会撤回已发卡或已落库决定，禁止删除目录、重发旧卡来“回滚”。F4 也说明人工关闭必须纳入同一互斥协议。

盘点旧问题核实：普通短位置参数已遮蔽；敏感 basename 不再被源码后缀豁免；默认普通 .log/.json 不再读摘要；全机进程/crontab 和数据库模式已删除；units 改为点名。剩余 F1/F2/F5 仍阻止将它作为安全只读采集器使用。--timers 与 --listeners 虽改为显式开关，启用后仍采集全机定时器/监听端口，不能称为按 named unit 限定的范围，本审核没有运行这些系统采集。

泄密检查：对受版本管理的代码/文档做了窄范围高置信格式位置检查，唯一命中是 tests/test_knowledge.py:81 的拒绝私钥标记测试字面量，未发现该模式下的真实凭据。只输出位置，不输出疑似值。这不是完整 secret scanner 或历史全库扫描结论，也不是恶意软件扫描；不得据此宣称无秘密。真实环境配置、日志、账本与用户素材均未读取。

## 五、实际验证、Claude 声明和未验证项

本轮实跑：
A. README 标准命令：python -m unittest discover -s tests -q
   Ran 834 tests，OK，skipped=2。日志 standard-suite.log。
B. 去重入口：python tools/run_preflight_regressions.py --all
   Ran 828 unique tests，0 failures / 0 errors，skipped=2。日志 full-suite-loopback.log。
   两组计数差异来自 runner 对历史重复导入用例去重，不是缺失 6 个功能。两者包含 runtime 子进程套件包装，不将 63/61 再叠加为 unique 总数。
C. runtime 单独复跑：resource_review 63、Heracles 61，均通过，无跳过。
D. 独立反例：`python audit_probes.py --repository <被审代码的隔离检出目录>`
   7 项均失败于本报告期待的安全/可用性不变量，分别对应 F1–F7，详见 audit-probes.log。失败是被审代码的可复现问题，不是宣称通过的测试。
E. 交接字节核验及清单比较：snapshot-verification.json，133 项匹配，0 mismatch。

跳过两项：cryptography 独立解密向量检查、jsonschema 合约检查，原因是本地 venv 未安装这两个可选包；已定向复跑确认 skip 原因，见 skipped-tests.log。官方 Lark SDK 请求构造及互操作用例已执行，但所有消息/用户/SDK 外部结果均属合成或 mock。

环境失败单列：首次最小 sandbox 禁止本地 socket，去重测试报 29 errors / 2 failures / 3 skips（full-suite.log）。随后仅为隔离回环 HTTP 合约启用测试网络能力，完整重跑得到 B 的结果。前轮不算代码失败，也没有因此访问服务器。Node 固定上游合约实际执行，本地回环不等于真实 Lark。

Claude 自述：提交称 834 pass、5 skipped；文档称 runtime 63、Heracles 61、catalog 32、preflight 89 及变异测试十处。本轮只认 A–E 的独立证据；未重跑其变异测试，也未单独重跑交接分支上四组旧环境基线。Claude 对完整驱动/监督器主循环“未执行”的限制成立，现有恢复测试构造最小账本，不覆盖 F3/F4/F6 的完整组合。

未验证：真实 WebSocket 鉴权、真实飞书投递/本人点击、SDK 重连和多进程实际调度、服务器 daemon/权限/备份/持久存储、缺失 planning-v4/hub-only/Hermes、真实生产 schema 升降级、模型工具沙箱、附件恶意软件扫描、真实开发测试审核交付。没有把本地通过当作部署或业务验收通过。原审核阶段未提交 GitHub review/comment 或推送报告。本审核 PR 根据用户随后明确要求，仅提交报告与合成复现证据；不包含 Claude 的业务变更，也不代表批准合并 Claude 分支。

## 六、交给 Claude 的修复清单与复审门槛

1. 修 F1/F2/F5：去除盘点 Git 配置执行副作用；按参数语义脱敏；对敏感目录和完整路径过滤。补本报告三个反例，默认不得采集无关系统范围。
2. 修 F3：队列实际驱动复用受保护精确取卡；用真实固定上游 schema 的隔离 hub 贯穿默认发送模式，验证历史投递、错任务/源/run/版本都拒绝。不要通过放松绑定绕过问题。
3. 修 F4：retire 与 supervisor/listener 统一跨进程互斥；在 SDK 在途、中断、回调与 catalog/marker 提交交错时验证最多一个未了结审核，未知结果不重试。
4. 修 F6：pending 分页或显式 incomplete；不可因前页无 eligible 项就返回 idle。
5. 修 F7：recover CLI 彻底分离凭据与 SDK；mock 配置读取和网络，证明恢复能在无 SDK/无角色 key 的离线进程执行。
6. 在新的固定完整 SHA 上保留原有回归，加入上述驱动/主循环的实际行为测试（可以在临时目录、合成配置、SDK fake、固定上游隔离 hub 中完成），提供失败注入与恢复证据。不要用字符串断言或语法编译替代。
7. 重提分支、main 和准确差异。复审先核最新 HEAD，再确认 7 个反例已转为通过且认证/幂等/不重发边界仍成立。本轮不授权服务器操作、部署、扩大权限或真实消息测试；必要部署证据在后续明确范围后另行提供。


## 七、在隔离检出目录复现

审核 PR 与被审代码分开检出。`REVIEW_ROOT` 指向本审核 PR，`SOURCE_ROOT` 指向被审代码；不要把路径指向服务器运行目录。

```bash
REVIEW_ROOT=/path/to/audit-pr-checkout
SOURCE_ROOT=/path/to/isolated-source-checkout
AUDIT_DIR="$REVIEW_ROOT/docs/reviews/2026-11-10-c5c8234"

# 在独立代码检出中准备固定提交与交接 Git 对象；不修改远程分支。
git -C "$SOURCE_ROOT" fetch origin main claude/kind-mayer-3ruiks handoff/server-sources-20261110
git -C "$SOURCE_ROOT" checkout --detach c5c8234ec25fa4367bb188731a5ab94ac2631b68

# 需要 Python 3.10+、Git、Node 24+ 和官方 SDK 1.7.5。
# 只在用户自己的隔离目录安装测试依赖；不使用生产凭据或真实数据。
python3 -m venv /tmp/super-agent-review-venv
/tmp/super-agent-review-venv/bin/pip install lark-oapi==1.7.5

PYTHONDONTWRITEBYTECODE=1 /tmp/super-agent-review-venv/bin/python \
  "$AUDIT_DIR/audit_probes.py" --repository "$SOURCE_ROOT"

PYTHONDONTWRITEBYTECODE=1 /tmp/super-agent-review-venv/bin/python \
  "$AUDIT_DIR/verify_snapshot.py" --repository "$SOURCE_ROOT"
```

固定被审版本的预期：第一条审核命令运行 7 个用例，`failures=7`、`errors=0`，退出码 1；这是缺陷复现结果。快照命令预期 `manifest_total=133`、`missing_or_extra=[]`、`mismatches=[]`。审核脚本放在 docs 下，不会加入 main 的常规测试发现路径。

F3 调用固定上游真实 reducer/store/cardView 并提取执行驱动原函数，不启动完整 SDK 驱动。F4 用临时账本及持有的锁验证关闭操作不检查互斥，未发送两张真实卡。F7 使用假的配置读取器记录访问，不读取角色密钥。其他反例只使用临时目录与假数据。不要将这些反例范围扩大为真实投递或完整主循环测试。

## 八、证据索引

| 文件 | 内容 |
| --- | --- |
| [audit_probes.py](audit_probes.py) | 7 个独立合成反例，可用 `--repository` 指定隔离代码检出。 |
| [verify_snapshot.py](verify_snapshot.py) | 133 个快照文件与本次整合映射的只读核验。 |
| [audit-probes.log](evidence/audit-probes.log) | 打包后脚本在固定被审 SHA 上的复跑；预期 7 次断言失败。 |
| [standard-suite.log](evidence/standard-suite.log) | 原审核标准入口：834 项、0 失败、2 跳过。 |
| [full-suite-loopback.log](evidence/full-suite-loopback.log) | 原审核去重入口：828 项、0 失败、2 跳过。 |
| [resource-review-suite.log](evidence/resource-review-suite.log) | 原审核队列 63 项通过。 |
| [heracles-suite.log](evidence/heracles-suite.log) | 原审核接收器 61 项通过。 |
| [skipped-tests.log](evidence/skipped-tests.log) | 两个可选检查的跳过原因。 |
| [snapshot-verification.json](evidence/snapshot-verification.json) | 原审核及打包复核均得到相同的快照核验结果。 |
| [dependencies.txt](evidence/dependencies.txt) | 原审核隔离 venv 的实际版本。 |
| [scope-files.txt](evidence/scope-files.txt) | 被审版本相对固定 main 的 113 文件差异。 |
| [validation.json](evidence/validation.json) | 基线、审核对象、结果、未验证范围及文件摘要。 |

日志中的绝对路径是本地隔离工作区路径，不是服务器路径。原最小 sandbox 的 socket 限制失败记录留在本地，本 PR 保留其结果说明而不上传整份重复堆栈。标准回归日志为原审核时保存的结果，没有宣称提交审核 PR 时又重跑了全部业务测试。
