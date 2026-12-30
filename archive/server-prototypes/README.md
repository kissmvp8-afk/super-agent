# 搁置服务器原型归档（0E）

本目录保存从现役树移出的早期服务器原型。归档使用 `git mv`，可用 `git log --follow` 追溯每个文件的历史。这里的代码**不再参与桌面启动、打包或现役 CI 测试**。

## 来历

仓库早期同时放了两套 Python：

- 桌面端本地后台：Electron 通过 stdio 调用 `super_agent.local_backend`
- 搁置中的服务器原型：Hermes 收指令、Athena 规划、Heracles 附件、资源审核，以及配套 tools / runtimes / 测试

演进基线 0E（Part of #493）要求把**未进入桌面 `extraResources` 的 HOLD 原型**移出 `super_agent/`，同时原位保留桌面打包清单中的文件。

## 替代关系

| 原位置 | 现在 |
| --- | --- |
| 桌面在用的 15 个 `super_agent/*.py` 与 `templates/*.json` | 仍留在 `super_agent/`，并由 `desktop/package.json` 的 `extraResources` 打包 |
| 未打包的服务器原型模块（73 个 `.py`） | `archive/server-prototypes/super_agent/` |
| 只服务这些原型的旧测试 | `archive/server-prototypes/tests/` |
| 只服务这些原型的旧工具 | `archive/server-prototypes/tools/` |
| Heracles / 资源审核运行时 | `archive/server-prototypes/runtimes/` |

桌面继续使用并必须原位保留：

- `planning_hold.py`、`command_inbox.py`、`asset_quarantine.py`、`stable_lock.py`
- `__init__.py`、`local_backend.py`、`local_channel.py`、`local_planner.py`、`flow_stats.py`、`local_score.py`、`local_work.py`、`model_reply.py`、`outline_plans.py`、`professional.py`、`step_templates.py`
- `templates/*.json`

服务器原型文档地图仍从根 README 进入，链接已改到本归档目录。不要从归档路径启动桌面后台。

## 不要做的事

- 不要把本目录重新加回 `desktop/package.json` 的打包清单
- 不要把归档测试重新纳入 `tools/run_ci_tests.py` 的发现目录
- 不要把归档文件当作现役部署或生产入口
