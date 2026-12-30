# 测试、安装包与版本更新

[返回代码地图](../../../README.md#代码地图)

先判断问题出在源码运行、安装后的程序，还是用户电脑上的升级检查。这三处有各自的入口。

| 功能单元 | 去哪里查 |
| --- | --- |
| 修改桌面功能后选哪些测试 | [desktop/test](../../../desktop/test) 的 `*.test.js` 用 Node 测试，窗口流程由 Playwright 驱动。[e2e.js](../../../desktop/test/e2e.js) 跑开工与交付，[floors-e2e.js](../../../desktop/test/floors-e2e.js) 跑楼层，[github-e2e.js](../../../desktop/test/github-e2e.js) 跑接手仓库，[phone-e2e.js](../../../desktop/test/phone-e2e.js) 跑手机配对与操作。AI 和 gh 的行为由 [fake-ai.js](../../../desktop/test/fake-ai.js)、[fake-gh.js](../../../desktop/test/fake-gh.js) 提供。 |
| 实测实验汇总耗时、手机首屏传输与像素图 | [benchmark-runtime.js](../../../desktop/test/benchmark-runtime.js) 接受对照版本的仓库根目录。在仓库根目录运行 `PW_CHROMIUM=/usr/bin/chromium node desktop/test/benchmark-runtime.js /path/to/baseline`。它先比对完整实验清单与各帧图像，再报告相同输入的耗时、字节数。两个工作区均需安装桌面依赖。[perf-optimizations.test.js](../../../desktop/test/perf-optimizations.test.js) 回归验证只读缓存失效、脱敏快路径、惰性像素图和空样本防御。 |
| Python 测试与持续集成 | [run_ci_tests.py](../../../tools/run_ci_tests.py) 的 `compare_skips` 对照[允许跳过的测试](../../../ci/expected_skips.json)。[ci.yml](../../../.github/workflows/ci.yml) 定义系统矩阵、窗口测试的启动方式和安装包检查；Python 依赖锁在 [ci.txt](../../../requirements/ci.txt)。 |
| Windows / macOS 安装包缺运行时或资源 | [desktop/package.json](../../../desktop/package.json) 定义版本、打包资源和脚本。[fetch-runtimes.js](../../../desktop/build/fetch-runtimes.js) 按 [runtimes.json](../../../desktop/build/runtimes.json) 校验 Windows 随包运行时，[build-tailnet.js](../../../desktop/build/build-tailnet.js) 编译远程连接程序，[build-mac.sh](../../../desktop/build/build-mac.sh) 生成 Mac 的应用压缩包。Windows 安装后用 [installed.js](../../../desktop/test/installed.js) 实测随包程序。 |
| Android 应用无法安装或扫描配对码 | APK 的版本和入口在 [AndroidManifest.xml](../../../desktop/android/AndroidManifest.xml)，构建命令在 [build.sh](../../../desktop/android/build.sh)。配对、WebView 与后台通知转[手机模块](../mobile/agent.md)。 |
| 桌面已经发版，应用为什么找不到更新 | [app-update.js](../../../desktop/src/app-update.js) 的 `AppUpdater.check` 查询本仓库（公开的 `super-agent`）的 Releases（2.0 起；之前是 `super-agent-releases`），`pickAssetForPlatform` 匹配平台，`downloadInstaller` 校验 SHA-256。[release-desktop.yml](../../../.github/workflows/release-desktop.yml) 根据发布分支在运行工作流的仓库创建预发布并上传附件。排查时逐项核对仓库、标签、平台文件名和校验文件。更新某一家 AI 的 CLI 则走 [updates.js](../../../desktop/src/updates.js) 的 `updateQueue`。 |
| 打历史服务端发布候选包、查包来自哪个提交 | [build_release.py](../../../tools/build_release.py) 的 `build / verify / smoke` 从指定提交生成服务端归档并离线验证。[release_provenance.py](../../../tools/release_provenance.py) 的 `compare` 按文件摘要追溯提交。桌面安装包走上面的 Electron 打包链。 |

[签名配置与验收](../../desktop-installer.md#签名与公证) 由发布工作流按平台注入凭据。Windows 在安装前验证 Authenticode。Mac 由 [build-mac.sh](../../../desktop/build/build-mac.sh) 选择构建模式，使用 [entitlements.mac.plist](../../../desktop/build/entitlements.mac.plist)，签名和公证检查都在压缩前完成。用 [build-signing.test.js](../../../desktop/test/build-signing.test.js) 验证分支与失败处理，正式证书需要在对应系统上验证。

从仓库根目录运行；四个窗口脚本的完整运行条件见 [CI 工作流](../../../.github/workflows/ci.yml)，有本地 Chromium 时手机测试可设置 `PW_CHROMIUM`。

```sh
node --test desktop/test/app-update.test.js desktop/test/build-tailnet.test.js
python3 -m unittest tests.test_run_ci_tests tests.test_build_release tests.test_release_provenance
(cd desktop && xvfb-run -a node test/floors-e2e.js)
```

共享 Linux 工作机可在 `desktop/` 用 `env -u CODEX_HOME TMPDIR="$(mktemp -d)" npm test` 执行全量回归。规划取消测试只检查本次新增的残留目录。macOS 打包脚本可先用 `sh -n desktop/build/build-mac.sh` 核对语法，实际打包在 Mac 上执行。[规划清理测试](../../../desktop/test/planner.test.js) · [Mac 打包脚本](../../../desktop/build/build-mac.sh)

**桌面后台资源**　[desktop/package.json](../../../desktop/package.json) 的 `extraResources` 只带入本地后台依赖和模板。[大纲](../../../super_agent/outline_plans.py)、[工作账本](../../../super_agent/local_work.py) 和[命令收件箱](../../../super_agent/command_inbox.py) 使用标准库 SQLite。[演练专用的 VFS](../../../archive/server-prototypes/super_agent/confined_sqlite.py) 已随服务器原型归档。修改连接入口时核对本仓库仍保留的桌面打包清单与 [test_desktop_resources.py](../../../tests/test_desktop_resources.py)。修改 Python 引用时跑 [test_desktop_resources.py](../../../tests/test_desktop_resources.py) 核对从 `super_agent.local_backend` 可达的模块，包括函数内的导入。
