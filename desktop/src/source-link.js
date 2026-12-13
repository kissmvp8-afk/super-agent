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
function sourceKey(label) {
  const name = String(linkIn(label) || label || '').trim().replace(/^\[\[([^\]]+)\]\]$/, '$1');
  const arxiv = name.match(/^https:\/\/arxiv\.org\/(?:abs|pdf)\/([^?#]+?)(?:\.pdf)?(?:[?#].*)?$/i);
  if (arxiv) return 'arxiv:' + arxiv[1].replace(/v\d+$/i, '');
  const pmlr = name.match(/^https:\/\/proceedings\.mlr\.press\/(v\d+)\/([\w-]+)(?:\.html|\/\2\.pdf)$/i);
  if (pmlr) return 'pmlr:' + pmlr[1] + '/' + pmlr[2];
  const pmc = name.match(/^https:\/\/(?:europepmc\.org\/articles\/|www\.ebi\.ac\.uk\/europepmc\/webservices\/rest\/|pmc\.ncbi\.nlm\.nih\.gov\/articles\/)(PMC\d+)(?:\/|$)/i);
  if (pmc) return pmc[1].toUpperCase();
  if (/^https:\/\/doi\.org\//i.test(name)) return name.toLowerCase();
  const github = name.match(/^https:\/\/(?:www\.)?github\.com\/([^/?#]+)\/([^/?#]+?)(?:\.git)?(\/[^?#]*?)?\/?(?:[?#].*)?$/i);
  if (github) return 'github:' + (github[1] + '/' + github[2]).toLowerCase() + (github[3] || '').replace(/\/+$/, '');
  return /^https:/i.test(name) ? name : name.replace(/\.md$/i, '');
}
module.exports = { linkIn, doiOf, sourceKey };
