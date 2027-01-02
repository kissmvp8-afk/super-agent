'use strict';
// 把一段字放进剪贴板（2027-01-02）。页面在沙盒里，main.js 一律拒绝网页权限，navigator.clipboard.writeText 因此会失败，剪贴板里还是上一次复制的东西；
// 人刚点过的那一下里，document.execCommand('copy') 不需要权限。所以先用它，不成再试 writeText。
//
//   await CopyText.copy(text)   → 真的写进去了才算完；没写成就抛错，由按钮自己说「没能复制」
//   要在点击的处理函数里直接调用，前面不要先 await 别的。用完页面原样：离屏的输入框拿掉，焦点和选中的字还在原处。
(function () {
  function bySelection(text) {
    const active = document.activeElement, selection = window.getSelection();
    // words selected inside an input are its own, and come back with its focus
    const chosen = selection && selection.rangeCount && !active?.matches?.('input, textarea')
      ? [selection.anchorNode, selection.anchorOffset, selection.focusNode, selection.focusOffset] : null;
    const box = document.createElement('textarea');
    box.value = text;
    box.readOnly = true;
    box.tabIndex = -1;
    box.setAttribute('aria-hidden', 'true');
    box.style.cssText = 'position:fixed;left:-9999px;top:0;width:1px;height:1px;opacity:0;pointer-events:none';
    (active?.closest?.('dialog[open]') || document.body).append(box);   // outside an open dialog nothing takes the focus
    try {
      box.focus({ preventScroll: true });
      box.select();
      // not selected: execCommand would copy something else and still say yes
      return document.activeElement === box && box.selectionStart === 0 && box.selectionEnd === box.value.length && document.execCommand('copy') === true;
    } catch { return false; }
    finally {
      box.remove();
      if (active && active !== document.body) active.focus?.({ preventScroll: true });
      if (chosen) selection.setBaseAndExtent(...chosen);
    }
  }
  async function copy(text) {
    const words = String(text ?? '');
    if (!words) throw new Error('没有可以复制的字');
    if (!bySelection(words)) await navigator.clipboard.writeText(words);
  }
  window.CopyText = { copy };
})();
