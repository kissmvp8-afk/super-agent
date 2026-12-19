'use strict';

// Use the clause boundaries and decisions of paper-proof. Never infer a link from similar words.
function claimLinks(paper) {
  const data = paper?.evidence || {};
  const claims = [];
  for (const chapter of paper?.sections || []) {
    let offset = 0;
    for (const result of chapter.proof?.results || []) {
      if (!result.text || result.relation === 'unsafe' || result.code === 'STRENGTH_DRIFT') continue;
      const links = [];
      const text = result.text.replace(/\[\[(S\d+)\]\]|\{\{(F\d+)\}\}/g, (_, source, fact) => {
        if (source) {
          const check = chapter.sourceChecks?.[offset++];
          const ref = data.sources?.[Number(source.slice(1)) - 1];
          const quote = check?.id === source && check.supported === true ? check.evidence : '';
          links.push({ id: source, type: '文献', title: String(ref || '来源已缺失').slice(0, 400),
            excerpt: String(quote || '').slice(0, 300), missing: !ref || !quote });
          return '〔' + source + '〕';
        }
        const info = data.factInfo?.[fact] || {};
        const value = data.facts?.[fact];
        const round = Number.isInteger(info.round) ? '第 ' + info.round + ' 轮' : info.joint ? '联合实验' : '实验记录';
        links.push({ id: fact, type: round, title: String(value || '未找到对应记录').slice(0, 400), missing: !value,
          request: info.request, version: String(info.checkpoint || info.record || '').slice(0, 100),
          excerpt: [info.key, info.scope, info.attempt && '尝试 ' + info.attempt].filter(Boolean).join(' · ').slice(0, 180) });
        return data.values?.[fact] || data.prose?.[fact] || value || '〔' + fact + '〕';
      });
      if (!links.length && result.decision === 'ALLOW') continue;
      claims.push({ chapter: chapter.title, text: text.slice(0, 600), decision: result.decision,
        reason: result.reason, links, verified: Boolean(chapter.proofIdentity && chapter.proofIdentity === chapter.proof.identity) });
    }
  }
  return claims;
}
module.exports = { claimLinks };
