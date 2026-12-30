# 部署样例、运维与故障核对

[返回代码地图](../../../README.md#代码地图)

本块供维护服务端或检查发布材料时使用。桌面用户点「导出诊断」走[桌面诊断](../desktop-runtime/agent.md)，桌面上的「保安巡查」走[小区维护](../knowledge/agent.md)。

| 功能单元 | 入口与输出 |
| --- | --- |
| 某个服务是否在运行，应该用哪份配置 | [check_services.py](../../../tools/check_services.py) 的 `check` 综合 systemd 状态、回环探测、状态文件与锁。[deploy/systemd](../../../deploy/systemd) 存服务样例，资源审核另有 [athena-resource-review.service](../../../deploy/athena-resource-review.service) 和[部署说明](../../../deploy/README.md)。实际启用状态要在目标主机核实。 |
| 对账部署的代码与仓库提交 | [server_inventory.py](../../../tools/server_inventory.py) 的 `collect_root` 收集受限目录清单，[compare_inventory.py](../../../tools/compare_inventory.py) 的 `compare` 用已有清单和 Git 引用比较。收到的是发布包中的摘要时，用[发布溯源](../release/agent.md)。 |
| 查服务异常、找一次操作的前后记录 | 归档中的 [structured_log.py](../../../archive/server-prototypes/super_agent/structured_log.py) 定义结构化事件，[log_query.py](../../../archive/server-prototypes/tools/log_query.py) 的 `query` 可按组件、事件、关联编号过滤。已有命令示例在[日志说明](../../ops-log-centralization.md)。 |
| 备份能否读回，恢复写到哪里 | [backup_restore.py](../../../tools/backup_restore.py) 的 `backup / verify / restore` 分开处理生成备份、检验和恢复到新目录。[backup.example.json](../../../deploy/backup.example.json) 描述数据来源；改动需要覆盖校验失败和已有目标目录的情况。 |
| 历史交接、上游补丁、服务是否可开工 | [Hermes 归档](../../../archive/hermes-20261112/README.md) 说明待接收材料；[上游补丁](../../../patches) 与[服务规划地图](../server-planning/agent.md) 对照审批路径。[hold-proof.md](../../hold-proof.md) 记录哪些领取入口受门禁约束。 |

**定位例子**　用户问“机器上的代码是不是这次发布的”，先看已有清单来自部署目录还是发布包，再分别找 `compare_inventory.compare` 或 `release_provenance.compare`。仓库里的 unit 样例不能证明服务正在运行。

以下测试使用本地夹具，从仓库根目录运行：

```sh
python3 -m unittest tests.test_ops_services tests.test_server_inventory tests.test_backup_restore
```

[工具逐文件索引与参数](../../../tools/README.md) · [备份与恢复手册](../../ops-backup-restore.md)
