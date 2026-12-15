# 楼层、交接、执行单与例行运营

[返回代码地图](../../../README.md#代码地图)

这里处理一栋楼的层次、需求归属和层与层之间的往来。查某次实验、某篇调研或某个章节时，从各自的[研究](../research/agent.md)、[调研](../survey/agent.md)、[写作](../writing/agent.md)入口继续。

| 用户说的功能 | 维护入口和功能单元 |
| --- | --- |
| 加层、改名、移动需求、取楼下成果 | [floors.js](../../../desktop/src/floors.js) 的 `FloorStore.add/assign/finish` 维护层序、归属和交付，`stairs` 与 `room` 提供楼梯交接和资料室。[floor-actions.js](../../../desktop/src/floor-actions.js) 的 `register` 接入 `floors:list`、`floors:move` 等 IPC，`startFloor` 按模板启动。研究课题一次建三层查 [research-topic.js](../../../desktop/src/research-topic.js) 的 `topicManager`。 |
| 修改某层的步骤、办公室人员和当前进度 | 调研、研究、写作的步骤与交接包定义在 [桌面模板](../../../desktop/src/templates/)，由 [templates.js](../../../desktop/src/templates.js) 的 `load` 校验。开发模板在 [build.json](../../../super_agent/templates/build.json)，由 [step_templates.py](../../../super_agent/step_templates.py) 读取。办公室的人员和状态在 [floor-office.js](../../../desktop/src/floor-office.js) 的 `occupants/roomState`，进度清单在 [floor-steps.js](../../../desktop/src/floor-steps.js) 的 `floorSteps`。蜂群并行状态、各路轨道与额度消耗（token / 订阅额度，来源 [usage.js](../../../desktop/src/usage.js) 的 `Usage.forRequest` 与 `main.js` 的 `swarmUsageOf`）由 [swarm-view.js](../../../desktop/src/swarm-view.js) 的 `swarmView` 统一生成，经 [neighborhood.js](../../../desktop/src/neighborhood.js) 的 `buildingBrief` 挂到楼层与步骤上。 |
| 输入 `/` 弹命令块，`/swarm N` 让这条需求分几路同时干 | 命令表在 [slash-commands.js](../../../desktop/src/slash-commands.js)（页面和主进程共用，`expand / match`），要真动手的 /model /effort /plan /review /stop 等在 [slash-actions.js](../../../desktop/src/slash-actions.js)，一条需求的临时模型/强度/只出方案记在 [request-tuning.js](../../../desktop/src/request-tuning.js)，聊天室的命令块是 [renderer/room.js](../../../desktop/src/renderer/room.js) 的 `slashPicker`。[main.js](../../../desktop/src/main.js) 的 `coordinatorTurn` 展开命令，`/swarm` 经 `markSwarm` 记到 [swarm.js](../../../desktop/src/swarm.js) 的 `SwarmStore`（`<userData>/swarm.json`，N 限 2–6，超过 6 会提示）。哪几条需求算数看 `swarm.pick`：这句新建的；补充进去的那条；遇到「新开还是补充」就等用户的选择（`routeChoice`，按那句话的 id 记）；对楼层说且没新建时，只有这层唯一一条没做完的才算。记下后总管回一句 `kind: 'swarm'`（`swarm.words`，写明几路、是否被项目上限压低），出错也会说。`/swarm off`（关、0、1）走 `swarmOff`，用 `SwarmStore.forget` 改回一件一件做。默认各层一件一件做；有 N 时写作分章（`paper-work.js` 的 `chapterLimit`）、开发模块（`worker.js`）、研究多种子与多候选分叉（见[研究层](../research/agent.md)）才并行，且都不超过项目 `pacing.maxParallel`。楼层步骤标题带 `swarm ×N`。测试 `slash-swarm.test.js`。 |
| `/model` `/effort` `/swarm` 只管某一步（某个模块、某一章、研究的某一步） | 说法「模块2」「M2」「第3章」「改配置/审改动/写结论/挑毛病/定路线图」，模块和章节后可接「检查/核稿」指查的那一半，由 [slash-commands.js](../../../desktop/src/slash-commands.js) 的 `partWord` 认（页面和主进程共用）。[request-tuning.js](../../../desktop/src/request-tuning.js) 把它记成 `parts`（key：`module:1`、`module:1:check`、`chapter:2`、`step:change`），跑 AI 时 `partOfRun` 认出这一次是哪一步（[worker.js](../../../desktop/src/worker.js) 传 `part`，章节从 `activity.step` 的 `3-draft/3-review`，研究从步骤 id），`overrideFor` 按 具体步骤 > 环节 > 整条需求 取。章节核稿、调研/写作核稿、研究审改动和挑毛病都算「检查」，不跟着 /model 写稿、实验、全部换（保证写和查是两家）。研究分叉的分支（`<父>-r<n>c<i>`）在 `main.js` 的 `tunedRun` 里跟父请求。`/swarm 3 分章|多模块|多方案|多种子` 记 `SwarmStore` 的 `scope`，`swarmFor(id, scope)` 只给那一步（worker `modules`、`paper-work.js` `chapters`、研究 `_swarm(state,'forks'|'seeds')`）；不接要做的事就管这层手上那条（`swarmOnHand`）。步骤清单（[floor-steps.js](../../../desktop/src/floor-steps.js)）开工后一个模块一行（数据来自 `request.list` 的 `modules: true` → [local_work.py](../../../super_agent/local_work.py) `list_progress(modules=True)`，没开工的大纲模块由 [local_backend.py](../../../super_agent/local_backend.py) 补上），每行带 `part` 和 `tag`，`parts` 进命令块第一级（`next(name, args, { floors, at })`）和白板。白板是思维导图（[renderer/board.js](../../../desktop/src/renderer/board.js) `mapLayout`：项目 → 层 → 步骤 → 细节），点节点弹详情，可直接给这一步 /model /effort。每一步的细节是 `facts` [{k,v,full?}]：模块（要做/改了/文件/查出/验收，来自 `local_work.py` `_module_details`）、章节（写的/篇幅/审稿/退回）、调研（方案/推荐/出处、复核/意见）、研究每轮和分叉每一路（方案/改了/参数/种子/结果，分支并回前由 `research-fork.js` `snapshot` 记进 `fork.children`），研究层另有 `about`（目标/怎么练/假设/门槛）。训练命令和训练机名不进 facts（会进手机和首页简报）。截断用 [text-cut.js](../../../desktop/src/text-cut.js) 的 `clause`。测试 `step-targets.test.js`、`board-map.test.js`、`tests/test_step_targets.py`。 |
| 悬停办公室人物，显示的模型和实际答话模型不同 | [main.js](../../../desktop/src/main.js) 的 `coordinatorJobFor` 选项目助手，`drivers` 生成驱动模型说明，一行「Claude（Sonnet · 思考强度 中）」由 [drive-words.js](../../../desktop/src/drive-words.js) 拼出。[floor-office.js](../../../desktop/src/floor-office.js) 的 `occupants` 取在岗人员和正在运行的型号，[renderer/floors.js](../../../desktop/src/renderer/floors.js) 的 `showTip` 展示提示。检查时区分当前正在用的型号和空闲时显示的常用型号。 |
| 在某一层直接说话，或者让下层补做 | 层内对话由 [floor-talk.js](../../../desktop/src/floor-talk.js) 的 `floorPrompt/parseFloorOutput` 限定范围。上层汇报中的消息经 [floor-mail.js](../../../desktop/src/floor-mail.js) 的 `splitReport/deliver` 转交。重开从 [floor-actions.js](../../../desktop/src/floor-actions.js) 的 `reopen` 进入 `FloorStore.requestReopen`，需要人拍板的走 `floors:resolve-reopen`。 |
| 写作层要数据、研究层要文献，本层执行员照单工作 | [floor-tickets.js](../../../desktop/src/floor-tickets.js) 的 `FloorTickets.request` 先查 `sharedData`，再由 `prepare/execute/delivered` 备单、执行、回交。电脑 `floor:ticket-decide` 和手机 `ticket-decide` 共用 `decide`。本层可执行步骤及允许改的文件由 [floor-orders.js](../../../desktop/src/floor-orders.js) 的 `validate`、`FloorOrders.prepare/run`、`applyFiles` 约束。 |
| 聊天室里的「幕后」：层与层、AI 与 AI、专家之间说了什么 | [backstage.js](../../../desktop/src/backstage.js) 的 `collect` 把楼层邮件、研究层实验线间的信、各轮复核与点评、文稿审稿意见整理成一段段来往，只读已存记录、不调 AI。入口是 [floor-actions.js](../../../desktop/src/floor-actions.js) 的 `floors:backstage`，页面经 `preload.js` 的 `backstage` 取用。 |
| 补资料、继续或停下一步 | [floor-materials.js](../../../desktop/src/floor-materials.js) 的 `importMaterial/stageMaterials` 处理用户选中的文件。[floor-runs.js](../../../desktop/src/floor-runs.js) 的 `FloorRuns.start/resume/stop/pause` 管理同一需求正在进行和排队的工作。恢复后重复执行时优先查这里。 |
| 每周看一次变化，或按计划自动开工 | [routines.js](../../../desktop/src/routines.js) 的 `dueSlot` 计算时间槽，`Routines.check` 比较变化并生成简报。[routine-work.js](../../../desktop/src/routine-work.js) 的 `blockedBefore/blockedOutline/startRun` 检查授权并启动实际工作，控制入口为 `floors:routine`。 |

**从对话带来的附件。** `research-topic.js` 的 `topicManager.install` 在首层启动前通过 `attachRefs` 将附件交给三层；`floor-actions.js` 的文稿 `runAI` 按 `activity.request` 暂存附件。不要把传递改到 `startFloor` 之后，否则自动开工会先拿到空资料。验证见 [附件流程](../../desktop-chat-attachments.md)。

**数据归属。** `<userData>/floors.json` 由 `FloorStore` 保存楼层、需求 ID、楼层邮件和执行单。开发模块的工作步骤归 Python 的 [local_work.py](../../../super_agent/local_work.py) 管理；研究和文稿各有自己的需求状态。房间间的讨论在同一研究层内，与楼层邮件分开。

**新项目转回旧项目。** `floor-mail.transferIdea` 在源、目标项目的现有 `mail` 中记同一交接编号和目标项目卡 id；原话、已确认内容和附件仍由 `ideas.json` 的项目卡保存，不在邮件重复存一份。入口、用户确认及空项目归档见 [总管模块](../district/agent.md)，验证在 `project-intake.test.js`。

**排查例子。** 写作层拿不到已交付的数据时，用源层和目标层 ID 找到 `FloorTickets.view` 中的单，再查 `sharedData` 是否已命中、`delivered` 有没有回填。如果问的是先前的重开补单，按补单 ID 查 `floor-mail.deliver` 读取了哪份回执。

**定向验证。** 从仓库根目录按改动选择。

```sh
node --test desktop/test/floor-workflows.test.js desktop/test/floor-runner.test.js desktop/test/floor-recovery.test.js
node --test desktop/test/floor-runs.test.js desktop/test/floor-steps.test.js desktop/test/swarm-view.test.js desktop/test/routines.test.js desktop/test/routine-work.test.js
python3 -m unittest tests.test_step_templates
```

项目总管与手机从 `projectBrief` 取得相同的 `liveProgress`。它由本项目的大纲快照、各层 `floorSteps`、正在执行的预审和文稿动作组成。已有工作的开始时间未知时，界面将本次观测时长标为“已观察”。[楼层步骤](../../../desktop/src/floor-steps.js) · [项目进度汇总](../../../desktop/src/project-live-progress.js)
