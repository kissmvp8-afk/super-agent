# 桌面软件的 Windows 安装包

状态（2026-11-23）：已实现，由 GitHub Actions 打包并在 Windows 上实际安装、启动检查（`.github/workflows/ci.yml` 的
`desktop-installer`）。macOS 安装包还没做（GitHub 上的 macOS 机器目前用不了，没法打包和验证）。

## 用户拿到的

一个 `SuperAgent-Setup-<版本>.exe`。双击安装，**不需要管理员权限**，可以选安装位置，装在当前用户下，会建桌面和开始菜单快捷方式。
装好就能用：不需要先装 Python、Node.js 或 Git。

## 安装包里带的

| 运行环境 | 用来做什么 | 来源 | 校验 |
| --- | --- | --- | --- |
| Python 3.12.10 | 软件的后台（只用标准库） | NuGet 上 Python Software Foundation 发布的官方免安装版（`python` 包） | sha256 已固定；固定时与 NuGet 公布的 SHA-512 核对一致 |
| Node.js 24.22.3（含 npm） | 安装各家 AI 程序（“AI 助手”里的“安装”） | nodejs.org | sha256 取自官方 SHASUMS256.txt |
| Git 2.56.1（PortableGit，含 Git Bash） | 工作副本、版本记录；Claude Code 和 Kimi Code 在 Windows 上需要 Git Bash | Git for Windows 官方发布页 | sha256 在第一次打包时取得并固定（写这份文档的环境访问不到 GitHub 的下载地址） |

清单在 `desktop/build/runtimes.json`；`desktop/build/fetch-runtimes.js` 下载并逐个核对 sha256，**没固定或对不上就停止打包**。

## 装好之后

* 软件只用自己带的这三样，不改电脑上已有的 Python、Node.js、Git，也不用它们。
* 用户在软件里安装的 AI 程序（Claude Code、Codex 等）装进软件自己的文件夹（用户数据目录下的 `npm-global`），不需要管理员权限。
* 后台的 Python 代码（`super_agent/`）随安装包一起放在 `resources/backend/`。

## 怎么检查

CI 的 `desktop-installer`：打包 → 静默安装（`/S /D=…`）→ 用 Playwright 启动**装好的**软件（把电脑自己的 Python、Node.js、Git
从 PATH 里拿掉）→ 确认用的是自带的 Python 3.12、Node 24、npm、Git 和 Git Bash，提需求能经后台记下，“安装”所需的 npm 可用
（`desktop/test/installed.js`）。安装包作为 CI 产物保留 14 天。

## 还没做

* 代码签名：没有签名证书，Windows 第一次打开时可能提示“未知发布者”，需要点“仍要运行”。
* 自动更新。
* macOS 安装包。

## 发布

推一个叫 `release/desktop-<版本>` 的分支（版本要和 `desktop/package.json` 一致），`.github/workflows/release-desktop.yml` 就会在该提交上打包、装一遍并检查，通过后建一个预发布版（标签 `desktop-v<版本>`），把安装包和 sha256 文件挂上去。预发布版是公开的，任何人不登录就能下载。

## 别人怎么装

见 `docs/install-for-agents.md`：把仓库地址和那份说明交给电脑上的 AI 助手，让它克隆、安装依赖、运行或打包。
