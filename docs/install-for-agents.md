# 让电脑上的 AI 助手帮你安装桌面软件

把下面“给 AI 助手的话”整段复制给你电脑上的 AI 助手（Claude Code、Codex 等）即可。仓库是公开的，不需要登录 GitHub 就能下载。

## 先知道的三件事

* 桌面软件的代码目前在分支 `claude/kind-mayer-3ruiks`（合并请求 #42），**还没有合并进 `main`**。直接克隆默认分支拿不到它，所以下面的话里写明了分支。合并后把分支名去掉即可。
* Windows 用户可以直接去仓库的 Releases 页面下载 `SuperAgent-Setup-<版本>.exe`（预发布版，旁边有 sha256 文件可核对），不用 AI 助手。其他系统，或想自己从源码装，用下面的步骤。
* 安装包没有代码签名，Windows 第一次打开会提示“未知发布者”，点“更多信息 → 仍要运行”。

## 给 AI 助手的话

> 请在我的电脑上安装并运行 Super Agent 桌面软件。仓库：https://github.com/kissmvp8-afk/super-agent ，分支 `claude/kind-mayer-3ruiks`。
> 先读仓库里的 `docs/install-for-agents.md`，照“AI 助手的步骤”做。每一步先告诉我要做什么；
> 需要管理员权限、安装系统软件、或要我登录账号时先问我。不要读取、上传或修改我电脑上的密钥和个人文件。

## AI 助手的步骤

按顺序做，任何一步失败就停下，把原始报错告诉用户，不要自己换办法绕过。

1. 检查环境：`node --version`（要 24 或更新）、`python3 --version`（Windows 上 `py -3 --version`，要 3.10 或更新）、`git --version`。缺哪个，告诉用户并征得同意后再装（Windows 可以用 `winget install OpenJS.NodeJS.LTS`、`Python.Python.3.12`、`Git.Git`；macOS 用 Homebrew；Linux 用系统包管理器）。
2. 下载代码：

       git clone --branch claude/kind-mayer-3ruiks --depth 1 https://github.com/kissmvp8-afk/super-agent.git
       cd super-agent/desktop

3. 安装依赖：`npm ci`（版本都固定在锁文件里，不要改成 `npm install`）。
4. 选一种方式：
   * **直接运行**（Windows、macOS、Linux 都行）：`npm start`。后台用电脑上的 Python（找不到时设环境变量 `SUPER_AGENT_PYTHON`）。
   * **打成安装包**（只有 Windows）：`npm run dist:win`。它会先下载自带的 Python、Node、Git，并逐个核对固定的 sha256，核对不上就停止。成功后在 `dist/` 里得到 `SuperAgent-Setup-<版本>.exe`，双击安装，不需要管理员权限。
5. 启动软件后，让用户在软件里选项目文件夹、连接自己的 AI（在软件里的终端登录各家自己的程序，或粘贴 API Key，密钥只进系统钥匙串）。**AI 助手不要替用户登录账号，也不要读取任何密钥。**
6. 验证：`npm test`（单元测试）应全部通过。

## 软件本身会联网做什么

只在下载公共模块库的索引和模块时联网（`raw.githubusercontent.com`，每小时最多一次，每个模块核对 sha256）。其余联网都是用户自己登录过的各家 AI 程序。设置环境变量 `SUPER_AGENT_OFFLINE=1` 可以完全不下载公共库。详见 `desktop/README.md`。
