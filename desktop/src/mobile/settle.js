'use strict';
window.Settle.observe({
  ownSelector: '.terminal, .xterm, .mascot',
  skipHidden: false,
  // The phone's content policy permits restoring inline styles through the CSSOM.
  restoreStyle(node, value) { node.style.cssText = value ?? ''; },
});
