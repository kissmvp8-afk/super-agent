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

## 后续

服务器一侧随后由有权限的一方盘点并交接了源码，见 [服务器源码对账与队列恢复](server-reconciliation-20261110.md)。
上面“尚未验证”的各项以那份记录为准。

## 服务器只读盘点工具

第一版 `tools/server_inventory.py` 经服务器一侧审阅后**没有被执行**：它会保留较短的位置参数、
对源码后缀放行敏感文件名、会读取普通日志和配置来算摘要，并且采集范围过宽。现已改为全白名单：

    python3 server_inventory.py --root <release 目录> [--root ...] \
        [--unit athena-planning.service ...] [--timers] [--listeners] --output inventory.json

- `--root`：只对白名单后缀（默认 `.py .mjs .ts .js`，可用 `--hash-suffix` 替换）且不超过 2 MB 的普通文件算 SHA-256；
  其余文件只列名称、大小和时间。名字涉及凭据、配对、令牌或配置的文件即使是源码也不读；
  不进入 `state`、`hub`、`quarantine`、`logs`、`.git`、虚拟环境和任何名字像凭据或配置的目录，不跟随符号链接。
  根目录若是 Git 工作区，只记录 HEAD、分支和脱敏后的远程地址，不运行 `git status`。
- `--unit`：只描述点名的 systemd 服务。启动命令里只保留程序、选项名、`-m` 后的模块名、解释器后的脚本路径和
  白名单路径选项（如 `--control-dir`）的值，其余一律替换为 `<redacted>`；不请求环境变量，不打开环境文件。
- 不扫描进程和 crontab，不读数据库。只写标准输出或一个新建的 0600 文件，不联网，不改任何东西。

拿到 JSON 后在仓库里比对（只读 Git 对象）：

    python3 tools/compare_inventory.py inventory.json --ref origin/main --ref <其他版本>

给出 identical / modified / server_only / ref_only / unhashed 清单。“最接近的版本”只是按相同文件数排序的提示，
不是运行版本的证明；字节相同也不代表进程加载的就是这些文件。

    python3 -m unittest tests.test_server_inventory -v

25 项。systemd 用例使用仿真命令输出，**改版后的工具仍未在真实服务器上跑过**。

独立审核（PR #2）后又收紧三处：不再调用 `git status`（它会执行仓库自己配置的 fsmonitor 命令）；
凭据类选项之后的值一律遮蔽，绝对路径只在已知含义处保留；敏感名字的目录整体不进入。
