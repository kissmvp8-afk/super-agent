const fields = ['votes','positive','checks','passed','runs','ms','cents'];
const models = {
  claude:['haiku','sonnet','opus'], codex:['gpt-6-luna','gpt-6.2-sol','gpt-6.3-astra'],
  deepseek:['deepseek/deepseek-flash','deepseek/deepseek-v4-pro'],
  antigravity:['gemini-4-hydrogen-low','gemini-4-neon-high','gemini-4-neon-xhigh'],
  glm:['zhipuai/glm-5.3-flash','zhipuai/glm-5.4'],
};
function cleanRows(rows) {
  if (!Array.isArray(rows) || !rows.length || rows.length > 160) throw Error('invalid rows');
  const seen = new Set();
  return rows.map(r => {
    if (!r || typeof r.provider !== 'string' || !Object.hasOwn(models,r.provider) ||
        !['default', ...models[r.provider]].includes(r.model) || !['research','coder','analysis'].includes(r.kind) ||
        !fields.every(k=>Number.isSafeInteger(r[k]) && r[k]>=0 && r[k]<=1e9) ||
        r.votes<3 || r.positive>r.votes || r.checks>r.votes || r.passed>r.checks || (!r.runs && (r.ms || r.cents)))
      throw Error('invalid counts');
    const key = [r.kind,r.provider,r.model].join('|');
    if (seen.has(key)) throw Error('duplicate');
    seen.add(key);
    return Object.fromEntries(['kind','provider','model',...fields].map(k=>[k,r[k]]));
  });
}
export async function experience(env,p,pub,ip,now,sha256,Refused) {
  const kv = env.EXPERIENCE;
  if (p.format !== 'sa-experience-1' || !kv || !env.EXPERIENCE_SALT) throw new Refused('尚未启用体验投稿');
  let rows;
  try { rows = cleanRows(p.rows); } catch { throw new Refused('只接受已知模型的匿名计数'); }
  const digest = x => sha256(env.EXPERIENCE_SALT + ':' + x);
  const key = 'sample:' + await digest('key:' + pub);
  const quota = 'limit:' + await digest(Math.floor(now/86400000) + ':' + ip);
  const count = Number(await kv.get(quota) || 0);
  if (count >= 20) throw new Refused('请明天再试',429);
  const old = await kv.get(key);
  if (old && JSON.parse(old).at >= p.at) throw new Refused('已有相同或更新的汇总',409);
  await kv.put(quota,String(count+1),{expirationTtl:86400});
  await kv.put(key,JSON.stringify({at:p.at, rows}),{expirationTtl:60*86400});
  return {ok:true};
}
export async function leaderboard(kv, now) {
  const totals = new Map(), seen = new Set();
  let cursor;
  do {
    const page = await kv.list({prefix:'sample:', cursor, limit:100});
    for (const {name} of page.keys) {
      if (seen.has(name)) continue;
      seen.add(name);
      const data = JSON.parse(await kv.get(name));
      if (!data || now-data.at>=60*86400000) continue;
      for (const r of cleanRows(data.rows)) {
        const key = [r.kind,r.provider,r.model].join('|');
        if (!totals.has(key)) totals.set(key,{kind:r.kind,model:r.model,provider:r.provider,sources:0});
        const row = totals.get(key);
        row.sources++;
        for (const k of fields) row[k]=(row[k]||0)+r[k];
      }
    }
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);
  return {format:'sa-leaderboard-1',day:Math.floor(now/86400000),rows:[...totals.values()].filter(r=>r.sources>=3)};
}
