# 服务端通用工作流、制品与附件接收

[返回代码地图](../../../README.md#代码地图)

本页覆盖 Python 服务端的任务与交接原型，以及 Heracles 的飞书附件接收器。桌面上“开工、验收、更改项目文件”的实际入口在[开发层](../build/agent.md)。

| 功能单元 | 从哪里进 | 改动时跟到哪里 |
| --- | --- | --- |
| 开项目、绑定仓库、准备工作目录 | [ProjectBootstrap.start / resume](../../../archive/server-prototypes/super_agent/bootstrap.py) | [RepositoryRegistry.provision / reconcile](../../../archive/server-prototypes/super_agent/repositories.py) 持久化创建状态；[WorkspaceManager.prepare](../../../archive/server-prototypes/super_agent/workspaces.py) 建本地工作区；[ModuleCatalog](../../../archive/server-prototypes/super_agent/modules.py) 登记有序计划 |
| 开工前找可复用模块、规则及资源 | [ActionPreflight.check / claim](../../../archive/server-prototypes/super_agent/action_preflight.py)；[任务绑定](../../../archive/server-prototypes/super_agent/preflight_bindings.py) | [KnowledgeStore](../../../archive/server-prototypes/super_agent/knowledge.py) 按作用域查资料；[六类知识的表与枚举](../../../knowledge/README.md)；开源资源的筛选有[独立审核流程](../server-resources/agent.md) |
| 登记任务、提交版本、记录审核结论 | [命令行](../../../archive/server-prototypes/super_agent/__main__.py) 的 `main` 调 [Workflow](../../../archive/server-prototypes/super_agent/workflow.py) 的 `create`、`submit_revision`、`review` | [verify_revision](../../../archive/server-prototypes/super_agent/revisions.py) 可另查本地 Git；[离线执行队列](../../../archive/server-prototypes/super_agent/offline_execution_queue.py) 的 `simulate` 和[执行适配器](../../../archive/server-prototypes/super_agent/executors.py) 供离线演练 |
| 按事件派给谁，重复事件是否已送达 | [Router.resolve](../../../archive/server-prototypes/super_agent/routing.py) 匹配[配置样例](../../../config/routes.example.json)；[DurableEventDispatcher](../../../archive/server-prototypes/super_agent/dispatch.py) 的 `prepare / submit` | [LineageLedger](../../../archive/server-prototypes/super_agent/lineage.py) 记父子事件与发送结果；[EventsHTTPTransport.submit_event](../../../archive/server-prototypes/super_agent/autoloop_http.py) 对接上游。业务审核次数和事件链跳数分别计数 |
| 存原始报告、交给下一岗位 | [ArtifactStore](../../../archive/server-prototypes/super_agent/artifacts.py) 的 `put / verify / transfer` 保存字节与摘要；[HandoffQueue](../../../archive/server-prototypes/super_agent/handoffs.py) 的 `claim / acknowledge / reconcile` 管交接 | 工作流账本和交接队列独立提交；交接结果未知时先核对固定任务和版本，避免盲重试 |
| 飞书附件没有收进来 | [Heracles 服务](../../../archive/server-prototypes/runtimes/heracles/service.py) → [入口筛选](../../../archive/server-prototypes/runtimes/heracles/receipt_ingress.py) → [TaskReceiver.receive_authenticated_sdk](../../../archive/server-prototypes/runtimes/heracles/task_receiver.py) | [PlanningAssets](../../../archive/server-prototypes/runtimes/heracles/planning_assets.py) 将附件提议绑定具体任务；[bounded_response](../../../archive/server-prototypes/runtimes/heracles/resource_stream.py) 限制下载；[AssetQuarantine.receive](../../../super_agent/asset_quarantine.py) 保存隔离件 |
| 附件已收到，何时可用 | [AssetAssessment.assess / release / recover_release](../../../archive/server-prototypes/super_agent/asset_assessment.py) 管扫描、批准和恢复 | 隔离接收与放行为两个阶段。改接收器时保持“已选任务 → 受校验事件 → 隔离收据”的约束；改放行时核对内容与人工决定 |

**定位示例**。用户看到了附件回执，却找不到可用资料，先跟接收器的 `request_status` 到隔离记录，再看 `release_state`。排查“模拟审核通过但交接没完成”从 `Workflow.task` 查任务版本，再从 `HandoffQueue.get` 查该版本的交接记录。

**验证**（仓库根目录）

```sh
python3 -m unittest tests.test_member_upload tests.test_command_inbox
# 工作流 / Heracles 原型测试已归档到 archive/server-prototypes/tests/。
```

[Python 模块索引与开关](../../../super_agent/README.md#modules) · [Heracles 部署入口与测试](../../../archive/server-prototypes/runtimes/heracles/README.md) · [附件隔离、扫描与放行](../../quarantine-scan-release.md)
