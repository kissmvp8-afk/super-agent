'use strict';

// 录屏变成 AI 看得懂的画面（2026-12-23 用户选「自动截成关键画面」）：在本机把视频放一遍，画面变了才留一张，每张带时间。
// 视频本身不离开这台设备，也不读进内存；没有声音。电脑和手机页面共用（手机先截好再传，省流量）。
(function (root) {
  const W = 48, H = 48;             // each moment is compared as a small grey picture
  const CHANGED = 14;               // a cell this much lighter or darker (of 255) has changed
  const SAME = 0.004;               // fewer changed cells than this: the same picture (compression noise, a blinking cursor)
  const LONG_SIDE = 1280, PER_SECOND = 3, MAX_LOOKS = 120;

  function difference(a, b) {
    let n = 0;
    for (let i = 0; i < a.length; i++) if (Math.abs(a[i] - b[i]) > CHANGED) n += 1;
    return n / a.length;
  }
  // Which moments to keep. looks: [{ at, grey }] in time order. The first and the last always; between them each one that differs from
  // the one kept before it. Too many: drop the one whose loss shows least, so a long quiet stretch still keeps something.
  function pick(looks, max) {
    if (looks.length <= 1) return looks.map((_, i) => i);
    const kept = [0];
    for (let i = 1; i < looks.length; i++) if (difference(looks[i].grey, looks[kept.at(-1)].grey) >= SAME) kept.push(i);
    if (kept.at(-1) !== looks.length - 1 && looks.length > 2) kept.push(looks.length - 1);
    const whole = looks.at(-1).at - looks[0].at || 1;
    const loss = k => difference(looks[kept[k]].grey, looks[kept[k - 1]].grey) + (looks[kept[k + 1]].at - looks[kept[k - 1]].at) / whole;
    while (kept.length > max) {
      let least = 1;
      for (let k = 2; k < kept.length - 1; k++) if (loss(k) < loss(least)) least = k;
      kept.splice(least, 1);
    }
    return kept;
  }
  const clock = s => Math.floor(s / 60) + ':' + String(Math.floor(s % 60)).padStart(2, '0');

  function once(video, good, ms, words) {
    return new Promise((resolve, reject) => {
      const end = (fn, value) => { clearTimeout(timer); video.removeEventListener(good, ok); video.removeEventListener('error', bad); fn(value); };
      const ok = () => end(resolve), bad = () => end(reject, new Error(words));
      const timer = setTimeout(bad, ms);
      video.addEventListener(good, ok); video.addEventListener('error', bad);
    });
  }
  async function seek(video, at, words) {
    if (Math.abs(video.currentTime - at) < 0.001 && video.readyState >= 2) return;
    const there = once(video, 'seeked', 15000, words);
    video.currentTime = at;
    await there;
  }

  // Gives { seconds, frames: [{ at, dataUrl }] }. limits: attachment-types.js. onProgress(0..1).
  async function read(file, limits, onProgress = () => {}) {
    const words = '「' + file.name + '」放不出来，请转成 MP4（H.264）再试';
    const url = URL.createObjectURL(file), video = document.createElement('video');
    video.muted = true; video.playsInline = true; video.preload = 'auto';
    try {
      const ready = once(video, 'loadeddata', 20000, words);
      video.src = url; video.load();
      await ready;
      if (!Number.isFinite(video.duration)) {   // recorded in a browser: the length is only known after going to the end
        const known = once(video, 'durationchange', 15000, words);
        video.currentTime = 1e7;
        await known;
        if (!Number.isFinite(video.duration)) throw new Error(words);
      }
      const seconds = video.duration;
      if (!video.videoWidth || !(seconds > 0)) throw new Error('「' + file.name + '」里没有画面');
      if (seconds > limits.maxVideoSeconds) throw new Error('「' + file.name + '」太长了，请剪到 ' + limits.maxVideoSeconds / 60 + ' 分钟以内');
      const small = document.createElement('canvas'); small.width = W; small.height = H;
      const sketch = small.getContext('2d', { willReadFrequently: true });
      const last = Math.max(0, seconds - 0.05), count = Math.min(MAX_LOOKS, Math.max(2, Math.ceil(seconds * PER_SECOND)));
      const looks = [];
      for (let i = 0; i < count; i++) {
        const at = last * i / (count - 1);
        await seek(video, at, words);
        sketch.drawImage(video, 0, 0, W, H);
        const px = sketch.getImageData(0, 0, W, H).data, grey = new Uint8Array(W * H);
        for (let p = 0; p < grey.length; p++) grey[p] = (px[p * 4] * 3 + px[p * 4 + 1] * 6 + px[p * 4 + 2]) / 10;
        looks.push({ at, grey });
        onProgress((i + 1) / count * 0.8);
      }
      const kept = pick(looks, limits.maxFrames);
      const scale = Math.min(1, LONG_SIDE / Math.max(video.videoWidth, video.videoHeight));
      const big = document.createElement('canvas');
      big.width = Math.max(1, Math.round(video.videoWidth * scale)); big.height = Math.max(1, Math.round(video.videoHeight * scale));
      const paper = big.getContext('2d'), room = Math.floor(limits.maxBytes / kept.length);
      const frames = [];
      for (const [n, i] of kept.entries()) {
        await seek(video, looks[i].at, words);
        paper.drawImage(video, 0, 0, big.width, big.height);
        let dataUrl;
        for (const quality of [0.85, 0.65, 0.45, 0.25]) {
          dataUrl = big.toDataURL('image/jpeg', quality);
          if (dataUrl.length * 0.75 <= room) break;
        }
        frames.push({ at: Math.round(looks[i].at * 10) / 10, dataUrl });
        onProgress(0.8 + (n + 1) / kept.length * 0.2);
      }
      return { seconds: Math.round(seconds * 10) / 10, frames };
    } finally {
      video.removeAttribute('src'); video.load();
      URL.revokeObjectURL(url);
    }
  }

  // What the AI will see, on one picture: the kept moments in order, each with its time.
  async function sheet(video) {
    const pictures = await Promise.all(video.frames.map(f => new Promise((resolve, reject) => {
      const img = new Image(); img.onload = () => resolve(img); img.onerror = reject; img.src = f.dataUrl;
    })));
    const wide = pictures[0].width >= pictures[0].height, narrow = root.innerWidth < 600;
    const cols = Math.min(pictures.length, (wide ? 3 : 4) - (narrow ? 1 : 0));
    const w = wide ? 480 : 300, h = Math.round(w * pictures[0].height / pictures[0].width), gap = 12, line = narrow ? 44 : 30;
    const canvas = document.createElement('canvas');
    canvas.width = cols * (w + gap) + gap; canvas.height = Math.ceil(pictures.length / cols) * (h + line + gap) + gap;
    const c = canvas.getContext('2d');
    c.fillStyle = '#111'; c.fillRect(0, 0, canvas.width, canvas.height);
    c.fillStyle = '#eee'; c.font = (narrow ? 30 : 18) + 'px sans-serif'; c.textBaseline = 'middle';
    pictures.forEach((img, i) => {
      const x = gap + i % cols * (w + gap), y = gap + Math.floor(i / cols) * (h + line + gap);
      c.drawImage(img, x, y, w, h);
      c.fillText(clock(video.frames[i].at), x + 2, y + h + line / 2);
    });
    return canvas.toDataURL('image/jpeg', 0.85);
  }

  const api = { read, pick, sheet, clock };
  if (typeof module === 'object') module.exports = api;
  else root.VideoFrames = api;
})(globalThis);
