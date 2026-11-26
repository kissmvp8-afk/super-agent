#!/usr/bin/env bash
# Builds the Android app (a shell around the phone page) without Gradle: aapt + javac + dx + zipalign + apksigner.
# On Ubuntu/Debian everything comes from apt (no Google download needed):
#   sudo apt-get install android-sdk-platform-23 aapt dalvik-exchange apksigner zipalign openjdk-17-jdk python3-pil
# Usage:  KEYSTORE=/path/super-agent-android.jks KEYSTORE_PASS=... ./build.sh [out-dir]
# The same keystore must sign every version, or the phone refuses to install an update over the old one. It is not in the repo.
set -euo pipefail
cd "$(dirname "$0")"
OUT="${1:-out}"
SDK="${ANDROID_SDK:-/usr/lib/android-sdk}"
JAR="$SDK/platforms/android-23/android.jar"
DX="${DX:-$(ls "$SDK"/build-tools/*/dx | head -1)}"
VERSION="$(sed -n 's/.*android:versionName="\([^"]*\)".*/\1/p' AndroidManifest.xml)"
: "${KEYSTORE:?set KEYSTORE to the signing keystore}"
: "${KEYSTORE_PASS:?set KEYSTORE_PASS}"

rm -rf "$OUT" && mkdir -p "$OUT"/{res,assets,gen,classes}
cp -r res/. "$OUT/res/"
cp assets/* "$OUT/assets/"

# icons from the desktop app's icon (desktop/build/resources/icon.png): the full tile for older launchers, and for Android 8+
# an adaptive icon whose foreground is only the drop and its ripples (the launcher draws its own shape)
python3 - "$OUT" <<'PY'
import sys, os
from PIL import Image
out = sys.argv[1]
src = Image.open('../build/resources/icon.png').convert('RGBA')
# the tile sits at about 100..924 of 1024; crop it so the legacy icon fills its square like other apps
tile = src.crop((96, 96, 928, 928))
art = Image.new('RGBA', src.size, (0, 0, 0, 0))
px, ap = src.load(), art.load()
for y in range(src.size[1]):
    for x in range(src.size[0]):
        r, g, b, a = px[x, y]
        if a > 200 and r - b > 30: ap[x, y] = (r, g, b, 255)   # the clay and its light tints; not the cream tile
box = art.getbbox()
art = art.crop(box)
for name, dp in (('mdpi', 1), ('hdpi', 1.5), ('xhdpi', 2), ('xxhdpi', 3), ('xxxhdpi', 4)):
    d = os.path.join(out, 'res', 'mipmap-' + name); os.makedirs(d, exist_ok=True)
    tile.resize((int(48 * dp),) * 2, Image.LANCZOS).save(os.path.join(d, 'ic_launcher.png'))
    side = int(108 * dp)
    fg = Image.new('RGBA', (side, side), (0, 0, 0, 0))
    w = int(side * 0.50); h = int(w * art.size[1] / art.size[0])
    fg.alpha_composite(art.resize((w, h), Image.NEAREST), ((side - w) // 2, (side - h) // 2))
    fg.save(os.path.join(d, 'ic_launcher_fg.png'))
d = os.path.join(out, 'res', 'mipmap-anydpi-v26'); os.makedirs(d, exist_ok=True)
open(os.path.join(d, 'ic_launcher.xml'), 'w').write('''<?xml version="1.0" encoding="utf-8"?>
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
    <background android:drawable="@color/icon_bg" />
    <foreground android:drawable="@mipmap/ic_launcher_fg" />
</adaptive-icon>
''')
tile.resize((264, 264), Image.LANCZOS).save(os.path.join(out, 'assets', 'mark.png'))
PY

aapt package -f -m -J "$OUT/gen" -M AndroidManifest.xml -S "$OUT/res" -A "$OUT/assets" -I "$JAR" \
  --min-sdk-version 24 --target-sdk-version 34 -F "$OUT/unsigned.apk"
javac -encoding UTF-8 -source 8 -target 8 -Xlint:-options -bootclasspath "$JAR" -classpath "$JAR" -d "$OUT/classes" \
  $(find src "$OUT/gen" -name '*.java')
java -jar "$(dirname "$DX")/lib/dx.jar" --dex --min-sdk-version=24 --output="$OUT/classes.dex" "$OUT/classes" 2>/dev/null \
  || "$DX" --dex --min-sdk-version=24 --output="$OUT/classes.dex" "$OUT/classes"
(cd "$OUT" && aapt add unsigned.apk classes.dex >/dev/null)
zipalign -f -p 4 "$OUT/unsigned.apk" "$OUT/aligned.apk"
apksigner sign --ks "$KEYSTORE" --ks-pass env:KEYSTORE_PASS --out "$OUT/SuperAgent-$VERSION.apk" "$OUT/aligned.apk"
apksigner verify "$OUT/SuperAgent-$VERSION.apk"
echo "$OUT/SuperAgent-$VERSION.apk"
