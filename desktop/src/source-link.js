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
// Every paper link written in a text, in order: web addresses, and the DOI or arXiv number a paper is also named by.
function linksIn(text) {
  const raw = String(text ?? ''), found = [];
  const rest = raw.replace(/https?:\/\/[^\s（）「」『』《》【】<>\[\]"'，。；、]+/gi, (run, at) => {
    for (const one of run.split(/[,;|]+(?=https?:\/\/)/i)) found.push([at, trimLink(one).replace(/^http:/i, 'https:')]);
    return ' '.repeat(run.length);
  });
  for (const m of rest.matchAll(/\barxiv\s*[:：]\s*(\d{4}\.\d{4,5}(?:v\d+)?)/gi)) found.push([m.index, 'https://arxiv.org/abs/' + m[1]]);
  for (const m of rest.matchAll(/(?<![\w./])10\.\d{4,9}\/[^\s（）「」『』《》【】<>\[\]"'，。；、]+/g)) found.push([m.index, 'https://doi.org/' + trimLink(m[0])]);
  const links = new Map();
  for (const [, link] of found.sort((a, b) => a[0] - b[0])) if (!links.has(sourceKey(link))) links.set(sourceKey(link), link);
  return [...links.values()];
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
module.exports = { linkIn, linksIn, doiOf, sourceKey };
