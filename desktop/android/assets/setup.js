// The Android app's own page (setup.html). Finds the computer's address and hands it to the app (window.SuperAgentShell,
// MainActivity.java), which remembers it and opens the computer's phone page.
//   setup.html            first time: scan or type
//   setup.html#offline    the remembered computer did not answer: try again, or another computer
//   setup.html#<words>    the computer's page asked for a new QR code; <words> is what it said (an old code, a forgotten phone)
(() => {
  const $ = id => document.getElementById(id);
  const shell = window.SuperAgentShell;
  const saved = shell && shell.saved ? shell.saved() : '';
  const why = decodeURIComponent(location.hash.slice(1) || '');

  function say(text, trouble = false) {
    $('words').textContent = text;
    $('words').classList.toggle('trouble', trouble);
  }

  if (why === 'offline' && saved) {
    $('title').textContent = '连不上你的电脑';
    say('电脑要开着，Super Agent 也要开着。手机和电脑连同一个 Wi‑Fi，或者电脑开了「在外面也能用」。');
    $('retry').hidden = false;
    $('scan').textContent = '换一台电脑';
    $('scan').classList.add('second');
    $('hint').hidden = true;
    $('retry').addEventListener('click', () => shell.retry());
  } else if (why && why !== 'offline' && !/再用手机相机扫/.test(why)) {
    say(why + '。在电脑上重新打开「设置 → 手机」，再扫一次。', true);
  }

  // ---- typing the address ----------------------------------------------------------------------------------------------------

  $('type').addEventListener('click', () => {
    $('type').hidden = true;
    $('form').hidden = false;
    $('address').focus();
  });

  $('form').addEventListener('submit', event => {
    event.preventDefault();
    const url = address($('address').value);
    if (!url) { say('这个地址不对。电脑上「设置 → 手机」里写着地址，照着输进来就行。', true); return; }
    shell.connect(url);
  });

  // what the QR code or the box held, as an http(s) address; null when it is not one
  function address(text) {
    let value = String(text || '').trim();
    if (!value) return null;
    if (!/^https?:\/\//i.test(value)) value = 'http://' + value;
    try {
      const url = new URL(value);
      return /^https?:$/.test(url.protocol) && url.hostname ? url.href : null;
    } catch { return null; }
  }

  // ---- scanning ----------------------------------------------------------------------------------------------------------------

  let stream = null;
  let looking = false;
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true });

  $('scan').addEventListener('click', async () => {
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
    } catch {
      say('没能打开相机。可以在手机设置里允许 Super Agent 用相机，或者直接输入地址。', true);
      return;
    }
    const video = $('video');
    video.srcObject = stream;
    $('scanner').hidden = false;
    await video.play().catch(() => {});
    looking = true;
    requestAnimationFrame(look);
  });

  $('cancel').addEventListener('click', stop);

  function stop() {
    looking = false;
    if (stream) stream.getTracks().forEach(track => track.stop());
    stream = null;
    $('scanner').hidden = true;
  }

  let last = 0;
  function look(now) {
    if (!looking) return;
    requestAnimationFrame(look);
    const video = $('video');
    if (now - last < 120 || video.readyState < 2 || !video.videoWidth) return;   // about 8 looks a second is plenty
    last = now;
    // read a centred square, scaled down: quicker, and that is where the frame asks for the code
    const side = Math.min(video.videoWidth, video.videoHeight);
    const size = Math.min(side, 640);
    canvas.width = canvas.height = size;
    ctx.drawImage(video, (video.videoWidth - side) / 2, (video.videoHeight - side) / 2, side, side, 0, 0, size, size);
    const found = jsQR(ctx.getImageData(0, 0, size, size).data, size, size, { inversionAttempts: 'dontInvert' });
    if (!found || !found.data) return;
    const url = address(found.data);
    if (!url || !/^https?:\/\//i.test(found.data.trim())) {
      say('这不是 Super Agent 的二维码。在电脑上打开「设置 → 手机」，扫那里的那个。', true);
      stop();
      return;
    }
    if (navigator.vibrate) navigator.vibrate(12);
    stop();
    say('正在连接你的电脑…');
    shell.connect(url);
  }
})();
