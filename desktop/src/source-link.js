'use strict';

// Parentheses can be part of a DOI. Discard only a closing delimiter that has no opening one inside the URL.
function trimLink(value) {
  let depth = 0;
  for (let i = 0; i < value.length; i++) {
    if (value[i] === '(') depth++;
    if (value[i] === ')') {
      if (!depth) return value.slice(0, i).replace(/[.,;:]+$/, '');
      depth--;
    }
  }
  return value.replace(/[.,;:]+$/, '');
}
function linkIn(label) {
  const raw = String(label ?? '').match(/https?:\/\/[^\s（）<>\[\]"'，。；、]+/i)?.[0];
  return raw ? trimLink(raw) : null;
}
function doiOf(label) {
  const raw = String(label ?? '').match(/10\.\d{4,9}\/[^\s（）<>\[\]"'，。；、]+/i)?.[0];
  return raw ? trimLink(raw).toLowerCase() : null;
}
module.exports = { linkIn, doiOf };
