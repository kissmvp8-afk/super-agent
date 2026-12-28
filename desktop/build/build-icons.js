'use strict';
// Generates desktop/build/resources/icon.png, icon.icns (macOS), icon.ico (Windows) and icon-mark.png (for the Android app),
// and the phone page's PNG icons in desktop/src/mobile/, using 2x supersampled Chromium rasterization + Pillow.
// Sources: resources/icon.svg; resources/icon-small.svg, its own drawing for 32 px and below; resources/icon-mark.svg, the
// symbol alone, for the places that draw their own shape around it (iPhone, Android).
// Usage: node desktop/build/build-icons.js [--preview /path/to/sheet.png]

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { chromium } = require('playwright');

const RESOURCES = path.join(__dirname, 'resources');
const SVG_PATH = path.join(RESOURCES, 'icon.svg');
const SMALL_SVG_PATH = path.join(RESOURCES, 'icon-small.svg');
const MARK_SVG_PATH = path.join(RESOURCES, 'icon-mark.svg');
const MOBILE_DIR = path.join(__dirname, '..', 'src', 'mobile');
const MOBILE_SVG_PATH = path.join(MOBILE_DIR, 'icon.svg');
const PNG_PATH = path.join(RESOURCES, 'icon.png');
const ICNS_PATH = path.join(RESOURCES, 'icon.icns');
const ICO_PATH = path.join(RESOURCES, 'icon.ico');
const MARK_PATH = path.join(RESOURCES, 'icon-mark.png');

function findChromium() {
  const envPath = process.env.PW_CHROMIUM || process.env.CHROME_EXECUTABLE;
  if (envPath && fs.existsSync(envPath)) return envPath;
  const known = ['/opt/ms-playwright/chromium-1255/chrome-linux64/chrome', '/usr/bin/google-chrome', '/usr/bin/chromium'];
  return known.find(p => fs.existsSync(p)) || undefined;
}

async function rasterizeSvg(svgPath, outPng, size) {
  const svg = fs.readFileSync(svgPath, 'utf8');
  const html = `<!doctype html><html><head><style>
    html, body { margin: 0; padding: 0; width: ${size}px; height: ${size}px; background: transparent; overflow: hidden; }
    svg { display: block; width: ${size}px; height: ${size}px; }
  </style></head><body>${svg}</body></html>`;
  const browser = await chromium.launch({ executablePath: findChromium(), headless: true, args: ['--no-sandbox'] });
  try {
    const page = await browser.newPage({ viewport: { width: size, height: size }, deviceScaleFactor: 1 });
    await page.setContent(html, { waitUntil: 'load' });
    await page.screenshot({ path: outPng, omitBackground: true });
  } finally {
    await browser.close();
  }
}

const PY_PACK = `
import io, os, struct, sys
from PIL import Image, ImageDraw

master_path, small_path, mark_path, mobile_path, png_out, icns_out, ico_out, mark_out, mobile_dir, preview_out = sys.argv[1:11]
master = Image.open(master_path).convert("RGBA")
small = Image.open(small_path).convert("RGBA")
mark = Image.open(mark_path).convert("RGBA")
PAPER = (244, 239, 228, 255)   # the tile's own colour in icon.svg

def source(size):   # 32 px and below have their own drawing
    return small if size <= 32 else master

# 1. macOS/Linux 1024x1024 PNG (2x Lanczos supersampled)
png1024 = master.resize((1024, 1024), Image.Resampling.LANCZOS)
png1024.save(png_out, "PNG", optimize=True)

def png_bytes(img, size):
    buf = io.BytesIO()
    img.resize((size, size), Image.Resampling.LANCZOS).save(buf, "PNG", optimize=True)
    return buf.getvalue()

# 2. Apple native .icns (TOC + standard macOS iconutil PNG chunks)
icns_specs = [
    (b"icp4", 16),
    (b"icp5", 32),
    (b"icp6", 64),
    (b"ic07", 128),
    (b"ic08", 256),
    (b"ic09", 512),
    (b"ic10", 1024),
    (b"ic11", 32),
    (b"ic12", 64),
    (b"ic13", 256),
    (b"ic14", 512),
]
chunks = []
for tag, sz in icns_specs:
    payload = png_bytes(source(sz), sz)
    chunks.append((tag, payload))

toc_entries = b"".join(tag + struct.pack(">I", len(payload) + 8) for tag, payload in chunks)
toc_chunk = b"TOC " + struct.pack(">I", len(toc_entries) + 8) + toc_entries
body = toc_chunk + b"".join(tag + struct.pack(">I", len(payload) + 8) + payload for tag, payload in chunks)
icns_blob = b"icns" + struct.pack(">I", len(body) + 8) + body
with open(icns_out, "wb") as f:
    f.write(icns_blob)

# 3. Windows multi-size .ico (tighter crop so icon fills ~91% of taskbar tile like native Win11 icons)
def win_tile(size):
    img = source(size)
    w, h = img.size
    pad = int(w * 0.055)
    return img.crop((pad, pad, w - pad, h - pad)).resize((size, size), Image.Resampling.LANCZOS)

win_sizes = [16, 24, 32, 48, 64, 128, 256]
win_tiles = [win_tile(size) for size in win_sizes]
win_tiles[-1].save(ico_out, format="ICO", sizes=[(size, size) for size in win_sizes], append_images=win_tiles[:-1])

# 4. The symbol alone, transparent: the Android build draws its adaptive icon with it
mark.resize((1024, 1024), Image.Resampling.LANCZOS).save(mark_out, "PNG", optimize=True)

# 5. The phone page. iOS does not take an SVG for the home screen, and rounds the corners itself, so these are full squares.
def square(size, side):   # side: how much of the symbol's 1024 canvas the square shows
    edge = round(mark.size[0] * (1024 - side) / 2048)
    art = mark.crop((edge, edge, mark.size[0] - edge, mark.size[1] - edge))
    out = Image.new("RGBA", art.size, PAPER)
    out.alpha_composite(art)
    return out.convert("RGB").resize((size, size), Image.Resampling.LANCZOS)

# 824 is the tile itself; the maskable one shows the whole canvas, which keeps the symbol inside the middle 80% Android may cut to
for name, size, side in [("apple-touch-icon.png", 180, 824), ("icon-192.png", 192, 824), ("icon-512.png", 512, 824), ("icon-maskable-512.png", 512, 1024)]:
    square(size, side).save(os.path.join(mobile_dir, name), "PNG", optimize=True)

# 6. Optional visual contact sheet (Light Dock, Dark Dock, multi-scale, Mobile iOS mask)
if preview_out:
    mobile = Image.open(mobile_path).convert("RGBA")
    W, H = 1400, 900
    sheet = Image.new("RGBA", (W, H), (244, 241, 236, 255))
    draw = ImageDraw.Draw(sheet)
    # Right half dark wallpaper
    draw.rectangle([W // 2, 0, W, H], fill=(22, 20, 19, 255))
    # Light & Dark simulated macOS Dock pills
    draw.rounded_rectangle([40, 680, W // 2 - 40, 820], radius=34, fill=(255, 255, 255, 185), outline=(220, 214, 205, 255), width=2)
    draw.rounded_rectangle([W // 2 + 40, 680, W - 40, 820], radius=34, fill=(44, 41, 39, 210), outline=(72, 67, 63, 255), width=2)

    # Large hero icons on both halves
    hero = master.resize((380, 380), Image.Resampling.LANCZOS)
    sheet.alpha_composite(hero, (160, 70))
    sheet.alpha_composite(hero, (W // 2 + 160, 70))

    # Multi-scale row (128, 64, 32, 16) on light & dark
    for base_x in (70, W // 2 + 70):
        x = base_x
        for sz in (128, 64, 32, 16):
            im = source(sz).resize((sz, sz), Image.Resampling.LANCZOS)
            sheet.alpha_composite(im, (x, 510 + (128 - sz) // 2))
            x += sz + 42

    # Simulated Dock row with neighboring neutral app icons
    for base_x, dock_colors in [
        (95, [(236, 232, 226), (52, 120, 246), None, (70, 170, 110), (245, 242, 238)]),
        (W // 2 + 95, [(56, 54, 52), (52, 120, 246), None, (70, 170, 110), (242, 238, 232)]),
    ]:
        x = base_x
        for col in dock_colors:
            if col is None:
                im = master.resize((96, 96), Image.Resampling.LANCZOS)
                sheet.alpha_composite(im, (x, 702))
            else:
                draw.rounded_rectangle([x + 9, 711, x + 87, 789], radius=18, fill=col + (255,))
            x += 108

    # Mobile iOS masked preview (bottom-right corner of light half & dark half)
    mask = Image.new("L", (140, 140), 0)
    ImageDraw.Draw(mask).rounded_rectangle([0, 0, 139, 139], radius=32, fill=255)
    mob_tile = Image.new("RGBA", (140, 140), (0, 0, 0, 0))
    mob_tile.paste(mobile.resize((140, 140), Image.Resampling.LANCZOS), (0, 0), mask)
    sheet.alpha_composite(mob_tile, (515, 505))
    sheet.alpha_composite(mob_tile, (W // 2 + 515, 505))

    os.makedirs(os.path.dirname(os.path.abspath(preview_out)), exist_ok=True)
    sheet.save(preview_out, "PNG")
print("icons built ok:", png_out, icns_out, ico_out)
`;

async function main() {
  const previewIdx = process.argv.indexOf('--preview');
  const previewOut = previewIdx >= 0 ? process.argv[previewIdx + 1] : '';
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-icons-'));
  try {
    const masterPng = path.join(tmpDir, 'master-2048.png');
    const smallPng = path.join(tmpDir, 'small-2048.png');
    const markPng = path.join(tmpDir, 'mark-2048.png');
    const mobilePng = path.join(tmpDir, 'mobile-1024.png');
    await rasterizeSvg(SVG_PATH, masterPng, 2048);
    await rasterizeSvg(SMALL_SVG_PATH, smallPng, 2048);
    await rasterizeSvg(MARK_SVG_PATH, markPng, 2048);
    await rasterizeSvg(MOBILE_SVG_PATH, mobilePng, 1024);
    execFileSync('python3', ['-c', PY_PACK, masterPng, smallPng, markPng, mobilePng,
      PNG_PATH, ICNS_PATH, ICO_PATH, MARK_PATH, MOBILE_DIR, previewOut], { stdio: 'inherit' });
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch(err => { console.error(err); process.exit(1); });
