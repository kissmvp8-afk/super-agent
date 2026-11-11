# 4505 修复候选：固定提交的独立复审

最终被审提交：`df4e178f58794f968d8e52ff75108e6a85f48aae`。比较基线：`4505c27b6063c63297380e60135e061e587c9c8c`。本轮依次复审了 `af80f3396f359030803b2dc225a0504eccfb623a`、`c009924a1c13ff17c370f85be6ffd98828722313`，以及最终补丁 df4e。

审查代理自行从 Git 对象导出独立 `/tmp` 快照，读取实现并运行测试和补充反例，没有修改被审源码，没有连接服务器、真实飞书、模型或生产 hub，没有发送真实消息。本报告不能替代部署验收、长期无人值守运行验收或完整开发交付闭环验收。

## 结论

在下述受支持运行环境及可信私有目录边界内，原 R1–R6、F1–F7 的阻塞/应修项已完成修复。审查又发现两处人工关闭残留，分别在 c009 与 df4e 中修复并独立验证。最终版本未发现本轮范围内仍需阻塞交付的代码问题。

这不是面向同 UID 恶意进程的沙箱认证。VFS 的符号链接和目录替换隔离是在动态 CPython 3.13.5 / SQLite 3.46.1 上实际验证；旧的静态内置 `_sqlite3` 解释器必须拒绝演练，不能退回普通路径。服务器是否满足能力要求、本地检查之外的线上行为仍未验证。

## R1–R6 逐项复核

行号均指最终 df4e 提交。

| 发现 | 结论 | 实现位置与独立证据 |
| --- | --- | --- |
| R1：缺 `/proc` 后回退普通路径 | 已修复 | `resource_review_runtime.py:134` 的 pinned 不再回退，231 的入口校验在工作前检查 `/proc` 与 VFS。分别运行 driver、supervisor、retire 的真实 CLI，令 `/proc/self/fd` 能力检测失败，均拒绝；没有创建 attempt/fake-sdk。旧静态解释器也因不可注册同库 VFS 而明确拒绝。 |
| R2：SQLite 主库/sidecar 链接越界 | 已修复，限定威胁模型 | `super_agent/confined_sqlite.py:59` 保留目录 FD 路径，79/100 在生成 URI 及每次连接时拒绝静态链接/非常规/多链接文件。独立验证主库叶子替换后的新连接拒绝；journal、WAL、SHM 在 connect 之后插入符号链接仍由 SQLite 拒绝，无外部文件；主库及三个 sidecar 的静态硬链接全部拒绝。真实回调期间替换 attempt 为外部符号链接，回调仍使用原账本，后续提交安全停止、退出1，外部目录为空。 |
| R3：恢复提交的祖先目录替换 | 已修复 | `resource_review_commit.py:187` 至220复用打开的 attempt FD，演练规划库及 catalog 父目录也固定；driver144传入 handle。独立在 catalog 已决定、写 completion 前替换 resource-reviews 父目录，最终 selected 且 completion 只写原目录，外部副本没有标记。 |
| R4：伪造/断号/非常规重试记录及重启预算 | 已修复 | `resource_review_supervisor.py:68` 校验连续且完整的记录，107 预留并独占发布，driver132–137 在持有 listener.lock 后先预留再恢复。假 JSON、断号、目录、FIFO、硬链接、错候选、错权限及 bool 编号均 blocked，不能取得新额度，FIFO 不阻塞。三个独立进程各预留一次、未提供子结果，第四次仍拒绝；真实监督器遇 FIFO 后两次重启均 blocked、零发送。 |
| R5：直接驱动留下第二张待答卡 | 已修复 | driver114持监听锁，124–130检查其他候选的持久状态；未通过时不会创建新 attempt。两个真实 CLI 顺序执行，第一张发送后超时，第二张拒绝，发送总数1、第二个目录不存在。 |
| R6：权限夹具/导入顺序导致完整测试失败 | 已修复 | `test_resource_review_runtime.py:112` 显式 fchmod；driver92仅在 main 设置 umask。完整发现测试通过，未放宽生产配置的权限要求。 |

表中未写完整前缀的 runtime 文件均位于 `runtimes/resource_review/`。

静态目录链接矩阵另行实测了 root、resource-reviews、state、hub、fake-sdk、attempt 六种位置，分别调用三个入口，共18组。全部外部目录为空、没有启动监听/发送；attempt 链接情况下监督器返回0但明确处于 blocked，其余拒绝退出。这不能表述为所有安全拒绝都会退出非0。

## F1–F7 逐项复核

| 发现 | 结论 | 实现位置与独立证据 |
| --- | --- | --- |
| F1：盘点执行 fsmonitor | 已修复 | `tools/server_inventory.py:170` 明确 `core.fsmonitor=false`，仅查询引用及远程；合成 fsmonitor 命令钩子的标记没有创建。 |
| F2：敏感参数值含等号泄露前缀 | 已修复 | inventory110先处理敏感前项，再处理等号。`--token --FAKEabc123=tail` 的整个值被遮蔽，原路径形和选项形反例也通过。 |
| F3：固定上游 cardView 无 about | 已修复 | `resource_card_selection.py:18` 继续使用受保护投影及精确选择器。独立运行固定上游真实 reducer/store/cardView，确认 canonical 卡没有 about，仍能从投影选到正确卡；另任务的投影拒绝。 |
| F4：retire 与在途发送互斥 | 已修复 | `resource_review_retire.py:91` 同时持有 supervisor.lock 与 listener.lock；driver114持锁后检查 retired 标记。两把锁分别单独被持有时均拒绝关闭；另在发布退休标记的瞬间独立尝试获取两锁，确认两者都仍被持有。 |
| F5：敏感根目录/硬链接别名被哈希 | 已修复，限定静态检查 | inventory203检查给定及解析路径的敏感组件，244不哈希多链接文件，155在打开后再核验 link count。敏感子目录、直接点名 credentials 根、敏感祖先、解析别名及普通名硬链接均未读取内容/产生摘要。 |
| F6：第101个候选丢失 | 已修复 | `resource_review_queue.py:14` 分页。真实合成 catalog 有101条，仅排序最后一条完成分析，独立确认 action 为 send 且对应此候选。 |
| F7：纯账本恢复仍依赖密钥/配置/SDK | 已修复 | driver141–147先完成恢复，148以后才加载发送配置。真实 CLI 在 before-catalog 故障退出后，删除 config、app-secret、role credentials，禁止 SDK 构造，仍完成目录库提交且发送数不增加。另通过生产分支注入合成路径，并令 load_config、read_secret、load_sdk、require_vfs 全部调用即失败，恢复仍成功。后者验证生产代码分支，不是服务器实机验证。 |

## commit 持久预算、关闭出口及审查中追加修复

commit 与 unsent 共用预留机制，commit 上限1，见 supervisor45–46、207–208。独立真实 CLI 验证：先接收合成点击并在 before-catalog 退出70；在合成目录库添加只会导致目录库 INSERT 失败的 SQLite trigger；执行 `--recover-commit` 失败后，磁盘留下 `commit-failure-1.json`，`exit_code: null` 表示结果可能未知。随后两个新的监督器进程都保持 blocked，不监听、不发送。停队列后 retire 成功，原规划库字节不变，发送总数仍为1。这里没有把开发者自述作为验证结果。

本轮独立发现并促成修复的两个问题：

1. **af80：异常计数无法人工关闭。** FIFO/目录类型的 `unsent-failure-1.json` 已被分类 blocked，但 retire110再次调用会抛错的 unsent_failures，关闭失败。c009改为在已持有 attempt FD 内尝试校验；异常时记录 `unsent_failures: null`、`unsent_journal: unreadable_or_invalid`，保留原证据，允许操作者明确关闭。独立 FIFO 反例已通过；仓库回归还核对目录/FIFO/非法 JSON 的 inode、权限、长度、mtime 及原账本字节不变。
2. **c009：已有损坏 completion 时虚报关闭。** retire 返回成功并新增 retired.json，但 classify 仍因损坏 completion 或双标记冲突而 blocked。df4e在双锁及已持有目录 FD 下检查任意 completion 项，存在即拒绝且不写退休标记；CLI明确输出需要先对账。独立覆盖坏 JSON、目录、FIFO、悬空符号链接、错候选、冲突终态六种布局，并用真实 CLI 检查拒绝、无成功提示及原数据保留。该状态需先独立对账；本轮没有新增删除、覆盖或自动忽略终态证据的权限。

工作开始前无法读取配对等前置失败，也有进程内兜底：同一次监督器中最多3次 unsent 前置失败便 blocked，已独立验证。该前置兜底自身不是持久预算，重启可能重新执行无发送能力的前置检查；一旦进入实际恢复工作，必须先成功持久预留，不能通过重启增加工作额度。

## VFS 与生产路径边界

`confined_sqlite.py:39` 只从当前 `_sqlite3` 模块所在的同一动态库获取注册符号，不另载一个独立 SQLite 实例；71注册非默认 VFS，74保持结构、名称及回调的进程生命周期。只有59的 xFullPathname 被覆盖，主库/日志/WAL/SHM 的实际文件操作仍由 Unix VFS 执行。108还核对 SQLite 返回的 database_list 路径确实保留目录 FD。

独立实际验证环境为 Linux、CPython3.13.5、SQLite3.46.1、Node24.22.1。`/workspace/super-agent/.venv/bin/python` 的静态内置 SQLite 无可用注册接口，已实测失败关闭；普通生产路径的 connect 不依赖 require_vfs，测试中把该函数设为调用即失败仍能正常建库。

静态硬链接及非常规文件会被拒绝；不能据此宣称对同 UID 进程在检查后动态建立硬链接、修改打开的 inode、替换锁文件或删改账本提供沙箱。私有目录所属用户与可信安装代码仍是边界，调用者必须让目录 FD 活到相关 SQLite 连接全部关闭。已明确配置的合成 catalog/hub 可以在 runtime root 外，其父目录也固定；不得将真实客户/生产数据库用于此演练。

生产普通 SQLite 路径未切换到此 VFS，默认 root/catalog/SDK 选择保持原设置。预留预算、直接入口防第二张卡、无密钥恢复、关闭与 marker 读取则同时影响生产流程，不能说“所有生产行为不变”。最终代码没有部署到服务器，本报告不认证生产兼容性或可用性。

## 独立执行证据

下表为独立实际执行结果；所有命令均使用动态解释器 `/workspace/super-agent-fix-4505/.venv/bin/python`，并设置 `PYTHONDONTWRITEBYTECODE=1`。

| 对象及命令 | 实际结果 |
| --- | --- |
| af80：`python -m unittest discover -s tests -v` | 846通过，0失败/错误/跳过，114.502秒；包含两个 runtime wrapper |
| c009：`PYTHONPATH=runtimes/resource_review:. python -m unittest discover -s runtimes/resource_review -v` | 150通过，0失败/错误/跳过，68.267秒 |
| c009：独立额外反例脚本 | 20通过，0失败/错误/跳过，11.461秒 |
| c009：Heracles 单独重跑 | 61通过，0失败/错误/跳过，1.044秒 |
| df4e：标准入口最终完整发现测试 | 846通过，0失败/错误/跳过，122.076秒；包含两个 runtime wrapper |
| df4e：独立额外反例脚本 | 22通过，0失败/错误/跳过，13.978秒 |
| df4e：独立 F1–F6 适配反例 | 9通过，0失败/错误/跳过，1.132秒 |
| df4e：Node 飞书测试 | 17通过，0失败/跳过 |

af80首轮独立脚本的真正代码问题是异常计数关闭抛错；另一个失败来自探针误把统一 stdout 的错误提示当成 stderr 查找，修正观察字段后单例通过。它不计为产品缺陷，也没有通过修改被审源码使测试变绿。旧 F7 探针用不存在规划账本的假 attempt 绕过新恢复状态校验，已改用真实完成账本和 CLI，不将旧探针结构不兼容当作代码缺陷。

独立反例入口为 `/tmp/review_df4e_independent.py`，通过环境变量 `SUPER_AGENT_AUDIT_ROOT` 指定固定 archive 快照。F1–F6 原适配脚本为 `/tmp/review_4505_probes.py`，仅运行 `InventoryChecks F3Checks F4F6Checks`，F7由新真实 CLI 覆盖。最终全量使用标准 `python -m unittest discover -s tests -v`。曾尝试额外回显 wrapper 统计的审核 runner 因缺少 main 保护，被 multiprocessing 的 spawn 子进程重执行；已停止整棵审核测试进程树，将日志单独保留为 `df4e-invalid-runner.log` 并排除计数及结论。随后用标准命令重新执行唯一最终全量 run，被审源码没有改动。

```sh
git archive df4e178f58794f968d8e52ff75108e6a85f48aae | tar -x -C "$audit_dir"
cd "$audit_dir"
PYTHONDONTWRITEBYTECODE=1 \
  /workspace/super-agent-fix-4505/.venv/bin/python -m unittest discover -s tests -v
SUPER_AGENT_AUDIT_ROOT="$audit_dir" PYTHONDONTWRITEBYTECODE=1 \
  /workspace/super-agent-fix-4505/.venv/bin/python /tmp/review_df4e_independent.py
PYTHONDONTWRITEBYTECODE=1 /workspace/super-agent-fix-4505/.venv/bin/python \
  /tmp/review_4505_probes.py --repository "$audit_dir" InventoryChecks F3Checks F4F6Checks
node --experimental-strip-types --test integrations/feishu/channel.test.ts
```

af80、c009、df4e 三个独立快照都逐文件重算 Git blob hash；各256个受版本控制文件（其中207个代码文件）与对应固定提交完全一致，0改动。最终结果见 `df4e-independent-source-verification.json`，主开发工作区检查仍干净。

完整日志、独立探针日志、Node日志位于 `/workspace/super-agent-setup/df4e-independent-*.log`。前序 af80/c009 日志也保留，没有覆盖失败证据。测试中的 ResourceWarning 来自测试夹具未显式 close 的合成 SQLite 连接；没有把 warning 当作测试失败或跳过。

## 文档来源与未测试范围

`docs/validation/server-provenance-20261110.json` 应保留。本审查重算历史交接提交 `cb427ef5f375fd8a9b7f025ce115118517ff5b8e` 的133个文件 SHA，全部匹配，无清单外/缺失文件；逐项核对当前映射，分类及计数零差错：preflight为38同/8异/0缺，review为31同/14异/5缺，heracles为16同/3异/0缺，catalog为16同/2异/0缺。未部署队列候选11个仍为3同/6异/2缺，当前额外文件14个。该证据仅针对历史 Git 字节，不是本次服务器现场盘点。

`docs/server-reconciliation-20261110.md` 已撤回旧139全通过结论，明确可选 VFS 的能力要求、生产受影响部分、同 UID 信任边界及终态证据冲突先对账的限制，适合保留。历史现场声明仍不能当作本次实机核实。

未测试真实飞书长连接/回调、用户身份跨应用登录权限、服务器部署/回滚/备份恢复、长期队列上线、开发与独立审核的完整自动闭环、客户文件扫描与释放。没有新的授权、上线或验收声明。
