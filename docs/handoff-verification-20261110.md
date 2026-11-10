# 交接核实记录与服务器只读盘点（2026-11-10）

本记录只写本次实际核对到的内容。执行环境是一个没有服务器登录凭据、外网受限的云端容器：
GitHub 两个仓库可读，服务器不可达。因此服务器一侧全部列为“尚未验证”，没有用仓库测试结果代替。

## 当前核实（2026-11-10 本次实际执行）

- `super-agent` main 为 `4b08870211ebeec2a8897d4c00aa476b71c23689`，PR #1 已于 2026-11-07 合并。
  本机 Python 3.13 全量回归 556 项通过、6 项跳过（未装飞书 SDK、Node 为 22）。
- GitHub 上另有 4 个未合并分支：
  - `feat/protected-runtime-integration-20261107` = `08db44e`，直接基于当前 main，是最完整的候选
    （规则门禁、Athena 入口、Hermes 交接、精确取卡、卡片选择证据等，新增约 5500 行）。
    安装 `lark-oapi==1.7.5` 后复跑 `tools/run_preflight_regressions.py --all`：768 项执行、0 失败、0 错误、5 项跳过。
    跳过原因是本机 Node 22，上游夹具需要 Node 24；该分支文档记载的“0 跳过”本次未能复现。
  - `fix/task-bound-card-selection-20261107` = `66100f4`、`feat/rules-preflight-20261107` = `b9314a6`：
    均基于旧主线 `063b9d0`，内容已被上一条分支包含。
  - `docs/knowledge-layout-20261107` = `388706e`：仅文档，基于 `063b9d0`，未并入任何代码分支。
- `open-source-resource-library` main 为 `18cbd69433b375fbf1a4d2687c19356973cf82d5`，全库只有一次提交、一个文件
  `catalog/approved.json`（`schema_version` 1），其中只有一条记录：`google-gemini/gemini-cli`，
  固定版本 `62bab5b232c15b925d31e655ce844ab939c882b7`，许可证 `Apache-2.0`，带 `selection_ref`，
  并注明未做代码安全与许可证适用性认证。
- 两个仓库的所有分支里都**没有**以下代码：资源审核队列、资源库 v2、receiver-v3 或任何文件隔离区、
  Gemini 介绍生成、真实执行器（仓库只有模拟执行器）。仓库也没有 CI 配置，不存在可引用的远程检查结果。

## 历史验证（来自交接说明与既有文档，本次未复核）

- 赫尔墨斯经官方 SDK 收到本人私聊并持久化去重；雅典娜跑通“发卡→本人点击→认证回执→资源库记录选择”；
  赫拉克勒斯 receiver-v3 真实接收并下载过测试图片。时间为 11 月 6 日至 9 日。
- 服务器独立候选 `planning-20261107-preflight-v1` 安装 49 个文件、89 项定向测试通过，
  归档 SHA-256 `7134cfb4e8b6d31d573fa214d6a73354e1f5c4161d048cf48325894a76db39e4`；生产规划停在 v4 HOLD。
  出处见 `preflight-integration-validation.md`（在候选分支上）。

## 尚未验证（阻塞：无服务器访问）

- 服务器是否在线，三个机器人各自的进程、启动方式、常驻保障与重启次数。
- 服务器上实际运行的代码对应哪个提交；与 `08db44e` 相比多了什么、改了什么。
- 资源审核队列候选、资源库 v2、receiver-v3 的源码、数据库结构与测试，是否已有队列或定时任务。
- 资源库服务器侧状态是否与 GitHub 的 `18cbd69` 一致；旧 Gemini CLI 卡的发送记录在哪个账本里。
- 监听端口与对外暴露范围、隔离区目录的权限。

在看到服务器候选之前，不在仓库里另写一套资源审核队列或文件接收器：交接要求复用既有候选，
盲写会造成两套实现和两种数据库结构，之后还要对账。

## 服务器只读盘点

`tools/server_inventory.py` 由有权限的人在服务器上以服务自身的用户运行，仅依赖 Python 3 标准库：

    python3 server_inventory.py --root <release 或候选目录> [--root ...] --output inventory-20261110.json

每个需要比对的目录给一个 `--root`（当前 release、各候选目录、隔离区上级目录等）。它会：

- 对普通文件计算 SHA-256；数据库文件和名字像凭据、配对资料或角色令牌的文件只列名称、大小和时间，
  不读内容、不出摘要；不跟随符号链接。
- 用固定参数的查询命令列出匹配的 systemd 服务与定时器、匹配的进程、cron 时间表和监听端口。
  不请求服务的环境变量，不打开环境文件；命令行里的赋值和长串不透明参数一律替换为 `<redacted>`。
- 只写标准输出，或写入一个新建的 0600 文件，已存在则拒绝；不启动、停止或重载任何东西，不联网。

`--db-schema` 是显式可选项：只读打开 SQLite，输出表名和行数，不输出任何行内容。对正在使用的生产库，
先确认可以再加。`--pattern` 可替换默认的服务/进程匹配正则。输出里有主机名、路径和服务名，外发前先看一遍。

拿到 JSON 后在仓库里比对（只读 Git 对象，不检出、不联网）：

    git fetch origin
    python3 tools/compare_inventory.py inventory-20261110.json \
        --ref origin/main --ref origin/feat/protected-runtime-integration-20261107

对每个目录、每个版本给出 identical / modified / server_only / ref_only / unhashed 清单和最接近的版本。
目录只是仓库子目录或外面多包一层时会自动对齐。“identical”只说明所列文件字节相同，
不代表运行中的进程加载的就是这些文件，也不代表服务健康或已获授权。

## 验证

    python3 -m unittest tests.test_server_inventory -v

19 项，覆盖：敏感文件名与数据库文件不出摘要、内容不泄漏、符号链接不跟随、采集前后目录无变化、
命令行与 crontab 取值脱敏、只发出查询类 systemctl 命令且不请求 Environment、输出文件不覆盖，
以及比对工具的四种分类、三种目录对齐、未知版本与损坏输入。
systemd 相关用例使用仿真的命令输出；本容器没有 systemd，**没有在真实服务器上跑过**。
