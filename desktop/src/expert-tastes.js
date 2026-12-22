'use strict';

const LEGACY = '通用（待确认）';
const DELEGATE = '你来定';
const KEEP_LAST = /(?:以后|今后|下次)(?:都|也)?(?:按|照)?(?:这样|刚才的|上次的|这个)(?:来|做|风格)?[。！!\s]*$/;
const PRINCIPLE = /(?:给|面向|照顾|适合)(?:不懂开发的人|新手|小白)|(?:少|减少|简化)(?:操作|步骤)|人的注意力|无障碍|保护隐私/;
const styles = /深色|浅色|蓝色|绿色|红色|黑白|卡通|简约|克制|大胆|极简|简洁|留白|高对比|低饱和|鲜艳|活泼|沉稳|动效少|正式|口语化|学术风|手绘风/g;
const scenes = [
  ['活动海报', /海报|宣传画|宣传单|活动主视觉/],
  ['工具类软件', /工具类|工具软件|小工具|记账|工作台|仪表盘|管理系统/],
  ['论文写作', /论文|期刊|学术写作/],
  ['训练实验', /训练|奖励函数|强化学习|仿真/],
  ['活动页面', /活动页|落地页|促销页/],
];
function scenario(goal, entries = [], project = '') {
  const text = String(goal || '').trim();
  const named = entries.find(e => e.scene !== LEGACY && text.includes(e.scene));
  const local = [...new Set(entries.filter(e => e.projects.includes(project)).map(e => e.scene))];
  return named?.scene || scenes.find(([, re]) => re.test(text))?.[0] || (local.length === 1 ? local[0] : '') ||
    text.split(/[。，；\n]/)[0].replace(/^(?:我想|帮我|请|做一个|做一张)+/, '').slice(0, 56) || '本项目';
}
function preference(input) {
  const text = String(input || '');
  const persistent = /以后|今后|记住|记下|一直用|我(?:更)?(?:喜欢|偏好)/.test(text);
  for (const clause of text.split(/[。！？；，,\n]/).reverse()) {
    if (/不(?:要|喜欢|想要|再用)|别再?用/.test(clause) && clause.match(styles)) return { text: clause.trim().slice(0, 100), persistent };
    const hits = clause.match(styles);
    if (hits && !PRINCIPLE.test(clause)) {
      const explicit = clause.match(/(?:喜欢|偏好|风格[用要]|风格是)([^。！？；，,\n]{1,80})/);
      const words = explicit ? explicit[1].trim() : [...new Set(hits)].join('、');
      return { text: words.replace(/(?:的风格|一些|一点|点|风格)$/, '') || words, persistent };
    }
    const custom = clause.match(/(?:我(?:更)?喜欢|我的偏好是|风格(?:改为|用|要|是)|以后(?:都)?(?:改用|采用|用))\s*(.{1,80})/);
    if (custom && !PRINCIPLE.test(clause)) return { text: custom[1].trim(), persistent };
  }
  return null;
}
function parse(line) {
  const m = /^场合[：:]\s*(.+?)\s*·\s*(.+?)\s*·\s*用于[：:]\s*(.*)$/.exec(line);
  if (!m) return { scene: LEGACY, text: line, projects: [] };
  return { scene: m[1], text: m[2], projects: m[3] && m[3] !== '（还没有）' ? m[3].split('、') : [] };
}
const format = e => '场合：' + e.scene + ' · ' + e.text + ' · 用于：' + (e.projects.join('、') || '（还没有）');
function apply(entries, edit) {
  const { scene, project, text, legacy } = edit;
  if (edit.forget) return entries.filter(e => !(e.scene === scene && e.text === text));
  const result = entries.map(e => ({ ...e, projects: [...e.projects] }));
  for (const e of result) {
    if (e.scene === scene && e.text !== text && e.projects.includes(project))
      e.projects = e.projects.filter(p => p !== project);
  }
  let row = result.find(e => e.scene === scene && e.text === text);
  if (!row) {
    row = { scene, text, projects: [] };
    result.push(row);
  }
  if (!row.projects.includes(project)) row.projects.push(project);
  return result.filter(e => !(legacy === text && e.scene === LEGACY && e.text === legacy) &&
    !(e.scene === scene && e.text === edit.previous && !e.projects.length && e !== row));
}
function choose(entries, scene, project) {
  const local = entries.find(e => e.scene === scene && e.projects.includes(project));
  if (local) return { value: local.text };
  const active = entries.filter(e => e.text !== DELEGATE && !PRINCIPLE.test(e.text));
  const same = [...new Set(active.filter(e => e.scene === scene && scene !== LEGACY).map(e => e.text))];
  if (same.length === 1) return { value: same[0], bind: true };
  if (!active.length) return {};
  const choices = [...new Set([...same, ...active.map(e => e.text)])].slice(0, 2);
  if (choices.length === 1) {
    if (/克制|极简|留白/.test(choices[0])) choices.push('大胆');
    else if (/大胆|鲜艳|高对比/.test(choices[0])) choices.push('克制');
  }
  return { choices: [...choices, DELEGATE], legacy: active.find(e => e.scene === LEGACY)?.text };
}
function familiar(goal, entries, project) {
  return scenes.some(([, re]) => re.test(goal)) || entries.some(e => e.scene !== LEGACY && (goal.includes(e.scene) || e.projects.includes(project)));
}
module.exports = { KEEP_LAST, familiar, LEGACY, DELEGATE, PRINCIPLE, parse, format, scenario, preference, choose, apply };
