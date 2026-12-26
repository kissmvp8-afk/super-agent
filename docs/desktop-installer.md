# 桌面软件安装包

发布工作流为 Windows 生成安装程序，为 macOS 生成应用压缩包。

## Windows

一个 `SuperAgent-Setup-<版本>.exe`。双击安装，**不需要管理员权限**，可以选安装位置，装在当前用户下，会建桌面和开始菜单快捷方式。
装好就能用：不需要先装 Python、Node.js 或 Git。

## 安装包里带的

| 运行环境 | 用来做什么 | 来源 | 校验 |
| --- | --- | --- | --- |
| Python 3.12.10 | 软件的后台（只用标准库） | NuGet 上 Python Software Foundation 发布的官方免安装版（`python` 包） | sha256 已固定；固定时与 NuGet 公布的 SHA-512 核对一致 |
| Node.js 24.22.3（含 npm） | 安装各家 AI 程序（“AI 助手”里的“安装”） | nodejs.org | sha256 取自官方 SHASUMS256.txt |
| Git 2.56.1（PortableGit，含 Git Bash） | 工作副本、版本记录；Claude Code 和 Kimi Code 在 Windows 上需要 Git Bash | Git for Windows 官方发布页 | sha256 在第一次打包时取得并固定（写这份文档的环境访问不到 GitHub 的下载地址） |

清单在 `desktop/build/runtimes.json`；`desktop/build/fetch-runtimes.js` 下载并逐个核对 sha256，**没固定或对不上就停止打包**。

## Windows 下载体积与更新

Windows 端每次更新都下载完整的 `.exe`，核对配套的 `.sha256` 后才交给用户安装。安装包内含可离线使用的 Python、Node.js、npm 和 Git Bash。[更新下载逻辑](../desktop/src/app-update.js)

打包配置把 NSIS 的 `differentialPackage` 设为 `false`，让 7z 跨文件压缩。Git for Windows 中多个命令含有相同的程序代码，可以一起压缩；安装后各个命令仍有各自的文件。这样缩小的是下载量，代价是打包和解压可能需要更多时间或内存。[打包配置](../desktop/package.json)

将来启用差分更新时，需要同时恢复差分打包、发布对应版本的块映射（`.blockmap`），并让更新器按映射下载差异、校验重建后的整包、失败时回退到完整下载。过渡版本的旧安装包可能没有块映射，必须保留整包更新路径。

## 装好之后

* 软件只用自己带的这三样，不改电脑上已有的 Python、Node.js、Git，也不用它们。
* 用户在软件里安装的 AI 程序（Claude Code、Codex 等）装进软件自己的文件夹（用户数据目录下的 `npm-global`），不需要管理员权限。
* 后台的 Python 代码（`super_agent/`）随安装包一起放在 `resources/backend/`。

## 怎么检查

CI 的 `desktop-installer`：打包 → 静默安装（`/S /D=…`）→ 用 Playwright 启动**装好的**软件（把电脑自己的 Python、Node.js、Git
从 PATH 里拿掉）→ 确认用的是自带的 Python 3.12、Node 24、npm、Git 和 Git Bash，提需求能经后台记下，“安装”所需的 npm 可用
（`desktop/test/installed.js`）。安装包作为 CI 产物保留 14 天。

## 签名与公证

在 GitHub Actions 的 Secrets 设置凭据。各平台均可在完全不配置凭据时生成未签名的包。凭据只配置一部分，或签名、验签、公证失败时，对应平台的发布步骤会停止。

| 平台 | 配置 | 构建与检查 |
| --- | --- | --- |
| Windows | `WIN_CSC_LINK` 和 `WIN_CSC_KEY_PASSWORD` | 提供 Base64 编码的 PFX 和口令。electron-builder 强制签名，安装前用 `Get-AuthenticodeSignature` 检查安装程序。 |
| Mac 签名 | `MAC_CSC_LINK` 和 `MAC_CSC_KEY_PASSWORD` | 提供 Base64 编码的 Developer ID Application 证书及私钥（P12）和口令。构建脚本启用强化运行时，并在打包后执行 `codesign --verify --deep --strict`。本地构建时用环境变量 `CSC_LINK` 和 `CSC_KEY_PASSWORD`。 |
| Mac 公证 | 在签名配置上增加 `APPLE_ID`、`APPLE_APP_SPECIFIC_PASSWORD` 和 `APPLE_TEAM_ID` | electron-builder 提交公证并装订票据。脚本运行 `xcrun stapler validate` 和 `spctl --assess`，通过后才压缩和计算 SHA-256。 |

不要把证书、口令或应用专用密码提交到仓库。只有签名凭据时，Mac 构建不提交公证。未签名的 Windows 包可能出现“未知发布者”提示，Mac 上未公证的应用可能被系统拦截。

## Mac

在自己的 Mac 上打包：

    xcode-select --install          # 已经装过会提示，跳过
    brew install node@24 python@3.12 git go
    git clone https://github.com/kissmvp8-afk/super-agent.git
    cd super-agent/desktop
    ./build/build-mac.sh            # 装依赖、跑测试、打包，得到 dist/SuperAgent-<版本>-mac-<arm64 或 x64>.zip 和 .zip.sha256
                                    # 已装好依赖、测过了：./build/build-mac.sh --package-only 只打包

Mac 版发的是 `.zip`（里面是 `Super Agent.app`，用 `ditto` 压的），不做 `.dmg`：不需要 `hdiutil`，在受限的环境里也能打。
发版时把 zip 和 `.zip.sha256` 一起挂到本仓库（super-agent）Release 的 `desktop-v<版本>` 上（`release-desktop.yml` 的 macos 任务会自动上传；2.0 起不再用 `super-agent-releases`）。软件内“下载更新”会按芯片挑 zip，
校验 SHA-256 后自动解压，在访达里定位 `Super Agent.app`，用户退出旧版、拖进“应用程序”替换即可。

和 Windows 版的区别：

* **不带运行环境**：Mac 版用电脑自己的 Python 3.10+（Homebrew 装的会自动找到，从“访达”打开软件时也能找到）和 Git（Xcode
  命令行工具自带）；AI 助手的程序按你终端里的设置去找。还没有像 Windows 版那样把 Python、Node、Git 打进安装包。
* 从「设置 → 高级 → 检查 Mac 运行环境」可检查 Python、SQLite、Git、Node.js 和 npm。安装或更新这些程序后重启应用，再次检查。
* 只打当前这台 Mac 的芯片版本（Apple 芯片是 arm64，Intel 是 x64）。

## 发布

推一个叫 `release/desktop-<版本>` 的分支（版本要和 `desktop/package.json` 一致），`.github/workflows/release-desktop.yml` 就会在该提交上打包、装一遍并检查，通过后建一个预发布版（标签 `desktop-v<版本>`），把安装包和 sha256 文件挂上去。预发布版是公开的，任何人不登录就能下载。

## 别人怎么装

见 `docs/install-for-agents.md`：把仓库地址和那份说明交给电脑上的 AI 助手，让它克隆、安装依赖、运行或打包。
