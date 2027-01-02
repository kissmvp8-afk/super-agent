# 桌面启动、本地后台与诊断

[返回代码地图](../../../README.md#代码地图)

从 [main.js](../../../desktop/src/main.js) 的 `app.whenReady` 找某个对象在哪里创建，从 `registerActions` 找页面动作交给哪个模块。单实例锁在这两步之前取得。要改一个按钮的显示，先看[桌面界面](../desktop-ui/agent.md)；要改一个决定的效果，先看保存该结果的业务模块。

| 功能单元 | 维护入口、状态和边界 |
| --- | --- |
| 项目总管查询工具缺失或口令过期 | [server-tools.js](../../../desktop/src/server-tools.js) 的 `run` 用 [server-bridge.js](../../../desktop/src/server-bridge.js) 在一次调用中合并项目查询和原有的只读服务器工具。没有服务器也能查本地。按口令校验工具白名单，取消后拒绝请求，结束时撤销。见 [项目查询测试](../../../desktop/test/project-lookup.test.js)。 |
| 启动、再点一次图标、恢复未完成的任务 | [main.js](../../../desktop/src/main.js) 顶层的 `requestSingleInstanceLock` 按 `userData` 区分实例，`second-instance` 把已有窗口带回前台。打开需求详情也可能进入 [Worker.recover](../../../desktop/src/worker.js)。排查重启时先核对数据目录，再核对正在运行的请求和账本里待恢复的步骤。 |
| 退出后还有活在跑、下次打开没接着做 | [quit-work.js](../../../desktop/src/quit-work.js)：`hold` 问一句并收尾，`Gate` 管住每次 AI 运行（在 `core/ai-runner.js` 的 `runAI`），`pickUp` 交给 `main.js` 的 `resumeWork` 接着做。AI 程序在 `planner.js` 的 `leave` 结束，本机训练在 `research.js` 的 `leaveTrainings`。测试 `desktop/test/quit-work.test.js`、`quit-e2e.js`、`quit-build-e2e.js` |
| 页面动作收不到、调用被拒绝 | 在 [preload.js](../../../desktop/src/preload.js) 搜页面调用的方法（例如 `exportDiagnostics`）或 IPC 名，在 [main.js](../../../desktop/src/main.js) 查 `handle`、`fromOurPage`、对应领域的 `register`。页面来源校验、`createWindow` 的隔离设置与 `harden` 属于此层。手机请求另查[手机动作入口](../mobile/agent.md)。 |
| 打不开后台、Python 请求超时 | [backend.js](../../../desktop/src/backend.js) 的 `findPython` 找解释器，`Backend.request` 经子进程标准输入输出发送带 ID 的请求。[local_backend.py](../../../super_agent/local_backend.py) 的 `serve` 读取请求，`handle` 分派到具体账本。安装版用哪个解释器由主进程 `useBundledRuntimes` 决定。 |
| 设置重启后丢了、密钥显示状态异常 | [settings.js](../../../desktop/src/settings.js) 的 `Settings` 与 `load` 读写 `userData/settings.json`。[secrets.js](../../../desktop/src/secrets.js) 的 `Secrets` 使用 Electron `safeStorage`，密文单独保存。页面可以检查有无密钥，读取明文的接口属于主进程。 |
| 状态写到一半、多个调用同时到达 | [state-json.js](../../../desktop/src/state-json.js) 的 `writeStateJson` 写临时文件再替换快照。[single-flight.js](../../../desktop/src/single-flight.js) 的 `SingleFlight.run` 只合并进程内正在执行的同键操作；需要跨重启认出已经做过的动作时，查业务账本里的回执。 |
| AI 用不上服务器、密码登录失败、后台任务跑完没有接着做 | [server-tools.js](../../../desktop/src/server-tools.js) 的 `accessOf` 决定哪次运行拿到工具，`run / settle` 放下和接着做，任务与许可存在 `userData/servers.json`；[server-bridge.js](../../../desktop/src/server-bridge.js) 的 `wiring` 写各家程序的参数，[server-mcp.js](../../../desktop/src/server-mcp.js) 是它启动的 MCP 小程序；哪些命令每次都问在 [server-guard.js](../../../desktop/src/server-guard.js) 的 `risks`；设置页的动作在 [server-actions.js](../../../desktop/src/server-actions.js)（`servers:add` 也收研究路线图那张表：租金、集群、自动停；同一个地址再加一次还是那一台，没填的不会关掉原来开着的）；[ssh-setup.js](../../../desktop/src/ssh-setup.js) 的 `connect / login` 用一次密码装钥匙。测试 `desktop/test/server-tools.test.js`、`desktop/test/servers-e2e.js` |
| 左栏「负载」页的服务器实时负载探测与 `servers:load` 通道 | [server-load.js](../../../desktop/src/server-load.js) 的 `ServerLoadMonitor`（`view / _record / _runProbe`）、`parseProbe`、`remoteCommand`：本机两次采样 `os.cpus()` 差值与 `nvidia-smi`，远端经 `sshArgs(m)` 跑只读 shell/PowerShell 探针（两次 `/proc/stat` 差值 + `/proc/loadavg` + `/proc/meminfo` + `nvidia-smi`）；单台机器同时最多一个在跑探测（`inflight` 合并），`view` 支持可选 `ids` 只探测指定机器并返回 `machineIds` 清单供页面逐机独立轮询；探针附只读 `PROC_SCAN_SCRIPT`（`nvidia-smi --query-compute-apps` + `ps` 前 12 名 + `/proc/<pid>/cwd,cmdline`），并由 `PROC_SCAN_SCRIPT` 对前 6 个候选 PID 只读提取最后一条匹配阶段关键字的日志行 `PSTG`（`/proc/<pid>/fd/1` 仅在 `[ -f ]` 普通文件时 `tail -c 16384` 读取，管道/tty 跳过不阻塞，否则找 cwd 最新 `*.log`/`logs/*.log`，单行截 180 字符以守住 `machines.exec` 8000 字符 tail 预算）；macOS 没有 `/proc`，同一段脚本走 `BSD_PROCS`（`ps` + 一次 `lsof` 问工作目录和输出文件），已用内存按 `vm_stat` 算（`vmStatAvailKb`）；本机是 Windows 时用 PowerShell 的 `WIN_PROCS`（两次 CPU 秒数之差 + 命令行，读不到工作目录和日志，阶段只来自命令行）；这两种比较重，`localProcs` 隔 4 秒 / 10 秒扫一次且不拖住其他读数；由 `projectNameOf`（支持 `--project`、`tita_train`→`tita训练`）与 `projectStageOf`/`stageFromLogLine`/`stageFromCmd`（优先级：日志最新阶段行 > `--stage`/`--phase` > `--task`/Hydra `task=` > `--model`；常见英文阶段词元经 `stageLabelFor` 映射为中文如 `brake_speed`→`训练刹车速度`，中文原文与未收录专名原样保留）提取 `stage`，`buildProjects` 按 PID 去重合并并按「项目名 + 展示阶段」聚合成 `projects`（组内优先采用日志来源阶段详情），SSH 9 秒超时中止并杀子进程。页面 `input.target` 只收 30–90 整数（默认 60）。在 [server-actions.js](../../../desktop/src/server-actions.js) 的 `register` 注册通道（测试可注入 `loadMonitor`）。单测 [server-load.test.js](../../../desktop/test/server-load.test.js)；真窗口（替身 ssh，不联网）[server-load-e2e.js](../../../desktop/test/server-load-e2e.js)（验开关页轮询起停、过载事件、断线旧值展示与 Esc 关闭） |
| 运行轨迹没落盘、`userData/traces` 里少一行或多一行 | [run-trace-sink.js](../../../desktop/src/core/run-trace-sink.js) 的 `appendFromFlowReport / appendTrace` 把 [run-trace.js](../../../desktop/src/core/run-trace.js) 脱敏并校验过的 RunTrace v1 追加到 `traces/<UTC 日期>.jsonl`（目录 0700、文件 0600，留 30 天），失败只返回 `false`。入口是 [flow-stats.js](../../../desktop/src/flow-stats.js) 的 `recordTrace / tracesDir`，由 [Worker.recordTrace](../../../desktop/src/worker.js) 在账本答 `finished` 时调用（用量从同目录的 `usage.json` 读回，没有 AI 用量记录就不写），导出流程报告时再调一次。调研、实验、写作层没有工作账本，交付时由 [floor-actions.js](../../../desktop/src/floor-actions.js) 的 `traceDelivery` 调 `recordFloorTrace`（文稿看 `changed` 里这一轮刚变成 `done`，实验看 `research:done`），`route` 写 `survey / research / writing`，数字只来自用量记录，没观察到的留 `null`，改过再交付会多一行、从头累计。同一题、同一完成时间只写一行，交付不算第二次；去重只在内存里，重启后再导出会多一行。没标注的行一律是 `baseline` 组，做对照时由 `extra` 传 `taskId / arm / blindVerdict`。`SUPER_AGENT_FLOW_REPORT=0` 时不写。测试 `desktop/test/run-trace-sink.test.js`、`desktop/test/floor-traces.test.js` |
| 桌面报错、导出诊断包 | 页面通过 `diagnostics:report` 上报，[diagnostics.js](../../../desktop/src/diagnostics.js) 的 `installCrashGuards` 接主进程异常，`DiagnosticLog` 写日志，`buildBundle` 构建脱敏报告。用户打开的导出入口是 `diagnostics:export`。 |
| Mac 运行环境体检 | [diagnostics.js](../../../desktop/src/diagnostics.js) 的 `diagnostics:environment` 通过 `checkEnvironment` 检查本次启动选中的 Python 和 SQLite、Git、Node.js、npm。只返回版本、状态和建议，页面不能传入命令或路径。见 [env-diagnostics.test.js](../../../desktop/test/env-diagnostics.test.js)。 |
| 终端能找到 AI，桌面却说没安装；安装进度一直不动 | [shell-env.js](../../../desktop/src/shell-env.js) 的 `adoptLoginEnv / resolveProgram` 处理桌面启动时的 PATH，[progress.js](../../../desktop/src/progress.js) 的 `watchDownload` 跟踪下载文件，[updates.js](../../../desktop/src/updates.js) 管 CLI 更新状态。 |

**定位例子**　设置页能打开，点开需求却说后台没回应，从 `Backend.request` 的请求编号跟到 Python 的 `handle`。若问题只出在重启后丢改动，再沿[开发层](../build/agent.md)追到工作副本恢复。

从仓库根目录运行：

```sh
python3 -m unittest tests.test_local_backend
node --test desktop/test/architecture.test.js desktop/test/diagnostics.test.js
# Linux，有显示环境并已安装 desktop 依赖
(cd desktop && xvfb-run -a node test/ownership-e2e.js)
```

`outline:progress` 在阶段切换时立即通知页面，并合并连续的输出事件。阶段一变，页面就重读楼层，过程卡跟着长。项目卡整理失败时，`idea_parse_retry` 只记录尝试次数、错误类别和卡片类型。[主进程](../../../desktop/src/main.js) · [规划快照](../../../desktop/src/planning-progress.js)

### IPC 注册与主进程拆分
- `desktop/src/main.js` 组装服务。所有渲染请求经 `desktop/src/ipc/registry.js` 验证发送窗口、就绪状态和错误出口。服务商、手机和大纲路由分别在同目录的 `providers-ipc.js`、`phone-ipc.js`、`work-outline-ipc.js`，可变状态用访问器读取。
- 验证 `cd desktop && node --test test/ipc-registry.test.js test/architecture.test.js`，再跑 `npm test`。

### 飞书审批
[feishu-bridge.js](../../../desktop/src/feishu-bridge.js) 直接装入随应用打包的 `integrations/feishu/channel.ts`。先在本机配置 lark-cli 的机器人消息和事件权限，保持一个监听进程，填入本人的 Open ID 才启用，清空即停。只发分类、文件数和选项，不发文件清单。十分钟内匹配答复人、消息和未决问题。主进程 `chat-ask.js` 与 `permits.js` 拒绝飞书答复删除、越界写、付费、密钥及不可逆操作，授权不累积学习。验证 `node --test integrations/feishu/channel.test.ts` 和 `cd desktop && node --test test/feishu-bridge.test.js test/architecture.test.js`。

### 取消与失联

[stop-work.js](../../../desktop/src/stop-work.js) 通过 [HeldWork](../../../desktop/src/held-work.js) 先记下用户取消，再等待停止证据。[quit-work.js](../../../desktop/src/quit-work.js) 的 pickUp 排除仍被用户叫停的任务。[ServerTools.poll](../../../desktop/src/server-tools.js) 遇到失联保留原任务和占用，标记 unverifiable。停止结果无法确认时显示 stop_unknown，收到退出证据后才记 cancelled。定向测试见 [stop-work](../../../desktop/test/stop-work.test.js)、[server-tools](../../../desktop/test/server-tools.test.js) 和 [research](../../../desktop/test/research.test.js)。
