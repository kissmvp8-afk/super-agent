#!/bin/sh
# Builds the Mac app (docs/desktop-installer.md, "Mac") on the Mac it runs on: SuperAgent-<version>-mac-<arch>.dmg in desktop/dist/.
# Needs: Xcode's command line tools (xcode-select --install), Node.js 24 (brew install node@24), Go (brew install go). Nothing is signed or uploaded.
set -eu
cd "$(dirname "$0")/.."
if [ "$(uname)" != "Darwin" ]; then echo "这个脚本只能在 Mac 上运行"; exit 1; fi
xcode-select -p >/dev/null 2>&1 || { echo "请先安装 Xcode 命令行工具：xcode-select --install"; exit 1; }
node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 24 ? 0 : 1)' || { echo "需要 Node.js 24 或更新：brew install node@24"; exit 1; }
npm ci --no-audit --no-fund
npm test
command -v go >/dev/null 2>&1 || { echo "需要 Go（在外面也能用的 Tailscale 小程序要用）：brew install go"; exit 1; }
node build/build-tailnet.js
npx electron-builder --mac --publish never
ls -lh dist/*.dmg
echo "打包好了：上面就是 .dmg 安装包。"
