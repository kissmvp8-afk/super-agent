#!/bin/sh
# Builds the Mac app (docs/desktop-installer.md, "Mac") on the Mac it runs on. Leaves in desktop/dist/:
#   SuperAgent-<version>-mac-<arm64|x64>.zip         Super Agent.app zipped with ditto (what Releases carries and the in-app update downloads)
#   SuperAgent-<version>-mac-<arm64|x64>.zip.sha256  "<sha256>  <zip name>", checked by src/app-update.js before it unpacks
# No .dmg: hdiutil is not needed, so the build also works where hdiutil is blocked. Optional Developer ID signing and notarization run before compression.
# Needs: Xcode's command line tools (xcode-select --install), Node.js 24 (brew install node@24), Go (brew install go).
# --package-only skips npm ci and npm test (dependencies already installed, tests already run).
set -eu
cd "$(dirname "$0")/.."
if [ "$(uname)" != "Darwin" ]; then echo "这个脚本只能在 Mac 上运行"; exit 1; fi
xcode-select -p >/dev/null 2>&1 || { echo "请先安装 Xcode 命令行工具：xcode-select --install"; exit 1; }
node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 24 ? 0 : 1)' || { echo "需要 Node.js 24 或更新：brew install node@24"; exit 1; }
signed=false
notarize=false
if [ -n "${CSC_LINK:-}${CSC_KEY_PASSWORD:-}" ]; then
  : "${CSC_LINK:?缺少 Mac 签名证书}" "${CSC_KEY_PASSWORD:?缺少 Mac 证书口令}"
  signed=true
fi
if [ -n "${APPLE_ID:-}${APPLE_APP_SPECIFIC_PASSWORD:-}${APPLE_TEAM_ID:-}" ]; then
  [ "$signed" = true ] || { echo "公证需要 Developer ID 签名证书"; exit 1; }
  : "${APPLE_ID:?缺少 Apple ID}" "${APPLE_APP_SPECIFIC_PASSWORD:?缺少应用专用密码}" "${APPLE_TEAM_ID:?缺少 Apple 团队 ID}"
  notarize=true
fi
# Keep signing credentials out of npm lifecycle scripts, test processes and the Go build.
(
  unset CSC_LINK CSC_KEY_PASSWORD APPLE_ID APPLE_APP_SPECIFIC_PASSWORD APPLE_TEAM_ID
  if [ "${1:-}" != "--package-only" ]; then
    npm ci --no-audit --no-fund
    npm test
  fi
  command -v go >/dev/null 2>&1 || { echo "需要 Go（在外面也能用的 Tailscale 小程序要用）：brew install go"; exit 1; }
  node build/build-tailnet.js
)
case "$(uname -m)" in arm64) arch=arm64; appdir=dist/mac-arm64 ;; *) arch=x64; appdir=dist/mac ;; esac
rm -rf "$appdir"
set -- --mac dir "--$arch" --publish never
if [ "$signed" = true ]; then
  export CSC_IDENTITY_AUTO_DISCOVERY=true
  set -- "$@" -c.forceCodeSigning=true "-c.mac.notarize=$notarize"
else
  echo "未配置 Mac 证书，生成未签名的应用。"
  set -- "$@" -c.mac.identity=null -c.mac.hardenedRuntime=false
fi
./node_modules/.bin/electron-builder "$@"
unset CSC_LINK CSC_KEY_PASSWORD APPLE_ID APPLE_APP_SPECIFIC_PASSWORD APPLE_TEAM_ID
version=$(node -p "require('./package.json').version")
app="$appdir/Super Agent.app"
[ -d "$app" ] || { echo "没找到打好的 $app"; exit 1; }
if [ "$signed" = true ]; then
  codesign --verify --deep --strict "$app"
fi
if [ "$notarize" = true ]; then
  # electron-builder submits and staples the ticket. Verify it before freezing the zip.
  xcrun stapler validate "$app"
  spctl --assess --type execute "$app"
fi
zip="SuperAgent-$version-mac-$arch.zip"
rm -f "dist/$zip" "dist/$zip.sha256"
ditto -c -k --sequesterRsrc --keepParent "$app" "dist/$zip"
hash=$(shasum -a 256 "dist/$zip" | awk '{print $1}')
printf "%s  %s\n" "$hash" "$zip" > "dist/$zip.sha256"
ls -lh "dist/$zip" "dist/$zip.sha256"
echo "打包好了：dist/${zip}（里面是 Super Agent.app）和它的 .sha256，发版时把这两个文件一起挂到 Releases。"
echo "本机直接用：$app"
