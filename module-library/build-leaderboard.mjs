// Publish only aggregates. Reject identifiers and small cohorts.
import fs from 'node:fs';
const target = new URL('./leaderboard.json',import.meta.url);
const check = process.argv.includes('--check');
const source = process.env.COMMUNITY_URL;
let data;
if (source && !check) {
  const url = new URL(source);
  if (url.protocol !== 'https:') throw Error('需要 HTTPS');
  const response = await fetch(url,{redirect:'error',signal:AbortSignal.timeout(30000)});
  if (!response.ok) throw Error('无法读取社区汇总');
  data = await response.json();
} else data = JSON.parse(fs.readFileSync(target,'utf8'));
const fields = ['sources','votes','positive','checks','passed','runs','ms','cents'];
if (data.format !== 'sa-leaderboard-1' || !Number.isSafeInteger(data.day) || Object.keys(data).length!==3 ||
    !Array.isArray(data.rows) || data.rows.length>160) throw Error('榜单格式不对');
for (const r of data.rows) {
  if (Object.keys(r).length!==fields.length+3 || !fields.every(k=>Number.isSafeInteger(r[k]) && r[k]>=0) ||
      r.sources<3 || r.votes<r.sources*3 || r.positive>r.votes || r.checks>r.votes || r.passed>r.checks ||
      !['research','coder','analysis'].includes(r.kind) || !['claude','codex','deepseek','antigravity','glm'].includes(r.provider) ||
      typeof r.model!=='string' || !/^[\w./-]{1,80}$/.test(r.model)) throw Error('榜单包含未授权数据');
}
if (!check) fs.writeFileSync(target,JSON.stringify(data,null,2)+'\n');
