# 服务端开源资源收集、审核与入库

[返回代码地图](../../../README.md#代码地图)

飞书里一张张选择“入库 / 拒绝 / 稍后看”的 GitHub 资源由本模块维护。课题里的论文检索走[调研层](../survey/agent.md)，用户上传的附件走 [Heracles 隔离接收](../server-workflow/agent.md)。

| 功能单元 | 首个入口 | 后续实现与状态 |
| --- | --- | --- |
| 每周发现项目、采集达标候选 | [周任务](../../../archive/server-prototypes/tools/resource_weekly.py) 的 `main`；[发现规则](../../../archive/server-prototypes/super_agent/resource_discovery.py) 的 `discover` | [公开元数据](../../../archive/server-prototypes/super_agent/resource_metadata.py) 获取固定版本；[ResourceCollector.ingest](../../../archive/server-prototypes/super_agent/resource_collector.py) 提交候选。外部采集批次另走 [ResourceIntake.submit](../../../archive/server-prototypes/super_agent/resource_intake.py) |
| 重复仓库、版本更新、分析失败 | [ResourceCatalog](../../../archive/server-prototypes/super_agent/resource_catalog.py) 的 `normalize_repository`、`propose` 和 `duplicate_repositories` | [resource_analysis](../../../archive/server-prototypes/super_agent/resource_analysis.py) 的 `select_for_analysis`、`analyze` 管尝试次数和租约。分析写结果，人工审核决定入库 |
| 没出卡、一直同一张卡 | [队列监督](../../../archive/server-prototypes/runtimes/resource_review/resource_review_supervisor.py) 的 `next_action`；[候选选择](../../../archive/server-prototypes/runtimes/resource_review/resource_review_queue.py) 的 `pending_reviews` | [单候选驱动](../../../archive/server-prototypes/runtimes/resource_review/resource_queue_card_review.py) 的 `main` 接领取、发卡和监听；[卡片文案](../../../archive/server-prototypes/super_agent/resource_card_presentation.py) 的 `concise_resource_text` |
| 点了入库却没生效，进程中断要恢复 | [决定验证](../../../archive/server-prototypes/runtimes/resource_review/resource_decision_bridge.py) 的 `ResourceDecisionVerifier`；[提交与恢复](../../../archive/server-prototypes/runtimes/resource_review/resource_review_commit.py) 的 `commit_decision`、`recover_commit` | [ResourceCatalog.decide](../../../archive/server-prototypes/super_agent/resource_catalog.py) 记决定；[retire](../../../archive/server-prototypes/runtimes/resource_review/resource_review_retire.py) 供操作员结束一个确定的尝试 |
| 在规划时查已入库资源、导出公共索引 | [ResourceLibrarySource.search](../../../archive/server-prototypes/super_agent/action_preflight.py) 查询已选资源；[approved_index](../../../archive/server-prototypes/super_agent/resource_export.py) 生成本地导出内容 | [命令入口](../../../archive/server-prototypes/tools/export_resource_index.py)；资源状态枚举与持久化见 [知识结构](../../../knowledge/open-source-resources/README.md) |

**排查“已点入库但还在待审”**。按候选 ID 核对该次卡片及回答、审核提交标记，再读目录库的 `resource_candidates.state`。目录的四态为 `pending`、`selected`、`rejected`、`deferred`。隔离演练与生产路径由 [Runtime](../../../archive/server-prototypes/runtimes/resource_review/resource_review_runtime.py) 选择；演练使用独立目录和受限 SQLite。修改恢复路径时要覆盖已送达、已提交但完成标记未落盘的情况。

**验证**（仓库根目录）

```sh
# 资源审核原型及其测试已归档到 archive/server-prototypes/；现役 CI 不再运行这些套件。
python3 tools/run_ci_tests.py
```

第二条运行完整审核队列演练，需 Linux、Node 24+ 和支持仓库受限 VFS 的 SQLite；若当前 Python 静态链接 SQLite，选择动态链接 SQLite 3.31+ 的系统 Python 来跑这条命令；测试会报告跳过原因。[运行时维护手册](../../../archive/server-prototypes/runtimes/resource_review/README.md) · [采集与迁移工具](../../../tools/README.md) · [状态与去重规则](../../resource-review-status.md)
