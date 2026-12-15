'use strict';
// A readable Chinese name for a metric key the evaluation script did not name (machine.js readMetrics, when `labels` is missing).
// The 5th CartPole run's paper still read 「default_min_seed_return」 because the script gave no labels. A key is split at _ - . and
// camelCase, and only when every part is a known word does it get a name: 「default_min_seed_return」 -> 「默认组最低种子回报」. A key
// with any unknown part keeps no name (a half-translated name is worse than the key).
const WORDS = {
  default: '默认组', zoo: 'Zoo 组', env: '环境', passing: '达到', baseline: '基线组', base: '基线', tuned: '调参组', control: '对照组', treatment: '处理组', variant: '变体组', ours: '本方法',
  ppo: 'PPO', dqn: 'DQN', a2c: 'A2C', sac: 'SAC', td3: 'TD3', lr: '学习率',
  min: '最低', max: '最高', mean: '平均', avg: '平均', average: '平均', median: '中位', std: '标准差', sd: '标准差', var: '方差',
  final: '最终', best: '最好', last: '最后', total: '总', per: '每', seed: '种子', seeds: '种子', run: '次运行', runs: '次运行',
  return: '回报', returns: '回报', reward: '奖励', rewards: '奖励', score: '得分', eval: '评估', evaluation: '评估', train: '训练', training: '训练',
  val: '验证', valid: '验证', validation: '验证', test: '测试', episode: '回合', episodes: '回合', ep: '回合', len: '长度', length: '长度',
  step: '步', steps: '步数', success: '成功', rate: '率', solved: '解决', time: '时间', wall: '墙钟', seconds: '秒', sec: '秒',
  loss: '损失', acc: '准确率', accuracy: '准确率', auc: 'AUC', f1: 'F1', precision: '精确率', recall: '召回率', error: '误差', mse: '均方误差',
  mae: '平均绝对误差', rmse: '均方根误差', distance: '距离', speed: '速度', count: '数', samples: '样本数', sample: '样本', fps: '帧率',
  first: '首次', to: '到', at: '在', of: '的', over: '超过', threshold: '阈值', pass: '通过', passed: '通过', ci: '置信区间', ci95: '95% 置信区间',
};
const GROUPS = new Set(['zoo', 'default', 'baseline', 'base', 'tuned', 'control', 'treatment', 'variant', 'ours', 'ppo', 'dqn', 'a2c', 'sac', 'td3']);
const BEFORE = new Set(['min', 'max', 'mean', 'avg', 'average', 'median', 'final', 'best', 'last', 'total', 'first']);   // 「最低」种子回报
const AFTER = new Set(['std', 'sd', 'var', 'ci', 'ci95']);                                                               // 回报「标准差」
const SKIP = new Set(['of', 'at', 'to', 'per']);
// Chinese reads group, then the statistic, then the thing measured, then a spread: eval_mean -> 平均评估, return_std -> 回报标准差.
function readableName(key) {
  // 「default_seeds_passing_475」: how many seeds reached a bar -> 「默认组达到 475 的种子数」
  const passing = /^(?:([a-z0-9]+)_)?seeds?_(?:passing|over|above|reaching)_(\d+(?:\.\d+)?)$/i.exec(String(key || ''));
  if (passing) {
    const group = passing[1] ? (GROUPS.has(passing[1].toLowerCase()) ? WORDS[passing[1].toLowerCase()] : null) : '';
    if (group !== null) return group + '达到 ' + passing[2] + ' 的种子数';
  }
  // 「default_seeds_completed」: how many seeds finished -> 「默认组完成的种子数」 (7th CartPole run)
  const done = /^(?:([a-z0-9]+)_)?(seeds?|runs?|episodes?|trials?)_(?:completed|complete|done|finished)$/i.exec(String(key || ''));
  if (done && (!done[1] || GROUPS.has(done[1].toLowerCase()))) {
    const what = { seed: '种子', run: '运行', episode: '回合', trial: '试验' }[done[2].toLowerCase().replace(/s$/, '')];
    return (done[1] ? WORDS[done[1].toLowerCase()] : '') + '完成的' + what + '数';
  }
  // 「default_max_env_steps」 is the step budget the run was allowed: 「默认组环境步数上限」
  const budget = /^(?:([a-z0-9]+)_)?max_(env_)?steps$/i.exec(String(key || ''));
  if (budget && (!budget[1] || GROUPS.has(budget[1].toLowerCase())))
    return (budget[1] ? WORDS[budget[1].toLowerCase()] : '') + (budget[2] ? '环境' : '') + '步数上限';
  const parts = String(key || '').replace(/([a-z])([A-Z])/g, '$1_$2').toLowerCase().split(/[_\-.\s/]+/).filter(Boolean);
  if (!parts.length || parts.length > 8 || parts.some(p => !WORDS[p])) return null;
  const pick = test => parts.filter(p => !SKIP.has(p) && test(p)).map(p => WORDS[p]);
  const out = [...pick(p => GROUPS.has(p)), ...pick(p => BEFORE.has(p)), ...pick(p => !GROUPS.has(p) && !BEFORE.has(p) && !AFTER.has(p)), ...pick(p => AFTER.has(p))];
  const name = out.join('').replace(/([A-Za-z0-9])(?=[\u4e00-\u9fff])/g, '$1 ').trim();
  return name && name.length <= 40 ? name : null;
}
// A roadmap sometimes writes the thing measured as its unit (「最低种子回报」 in 「回报」): the card read 「188 回报」 and the paper
// 「188.36回报」. A unit of two or more Chinese characters that only repeats the metric's own name is dropped.
function unitOf(unit, label) {
  const u = String(unit || '').trim();
  return /[\u4e00-\u9fff]{2,}/.test(u) && String(label || '').includes(u) ? '' : u;
}
// The groups a set of metric keys compares (「default_min_seed_return」「zoo_min_seed_return」 -> default, zoo): the first part of
// each key when it is a known group word and at least two groups show up.
function groupsOfKeys(keys) {
  const found = [...new Set((keys || []).map(k => String(k).split(/[_\-.]/)[0].toLowerCase()).filter(g => GROUPS.has(g)))];
  return found.length >= 2 ? found.slice(0, 8) : [];
}
// The groups a plan compares, read off its own words when neither the roadmap nor two gate keys name them (7th CartPole run: the
// project card said 「SB3 默认超参数」 and 「RL Zoo 调优超参数」, the only gate was zoo_min_seed_return, and 「计划要测哪些组」 stayed
// empty). Only a sentence that compares (对比、比较、相比、vs) is read; each side becomes one short name: a group already seen in
// the metric keys, else a group word written in Latin letters (zoo, baseline), else the role it names in Chinese (默认 -> default).
const ROLES = [[/默认|缺省|原始/, 'default'], [/基线|基准/, 'baseline'], [/对照/, 'control'], [/调优|调参|优化后|调好/, 'tuned'],
  [/处理组|实验组/, 'treatment'], [/本方法|我们的方法|新方法/, 'ours']];
const ALGORITHMS = new Set(['ppo', 'dqn', 'a2c', 'sac', 'td3']);
function groupsOfText(text, keys = []) {
  const known = [...new Set((keys || []).map(k => String(k).split(/[_\-.]/)[0].toLowerCase()).filter(g => GROUPS.has(g)))];
  const side = (phrase) => {
    const words = (phrase.toLowerCase().match(/[a-z][a-z0-9]*/g) || []).filter(w => GROUPS.has(w));
    return words.find(w => known.includes(w)) || words.find(w => !ALGORITHMS.has(w))
      || ROLES.find(([re]) => re.test(phrase))?.[1] || words[0] || null;
  };
  const out = [];
  for (const clause of String(text || '').split(/[，,；;。\n！？!?]/)) {
    if (!/对比|比较|相比|\bvs\.?(?![a-z])|versus/i.test(clause)) continue;
    const names = clause.split(/对比|比较|相比|\bvs\.?(?![a-z])|versus|与|和|及|、/i).map(x => x.trim()).filter(Boolean).map(side).filter(Boolean);
    for (const n of names) if (!out.includes(n)) out.push(n);
    if (out.length >= 2) break;
  }
  return out.length >= 2 ? out.slice(0, 8) : [];
}
// Readable names for the curves a research floor drew (7th CartPole run: the research page titled its two plots
// 「default_train_return」「zoo_train_return」): the script's own label, else readableName; a key with neither keeps no entry.
function curveLabels(rounds) {
  const out = {};
  for (const r of Array.isArray(rounds) ? rounds : [])
    for (const k of Object.keys(r?.data?.curves || {})) {
      if (out[k]) continue;
      const label = (rounds.find((x) => x?.data?.labels?.[k]?.label)?.data.labels[k].label) || readableName(k);
      if (label) out[k] = String(label).slice(0, 60);
    }
  return out;
}
module.exports = { readableName, unitOf, groupsOfKeys, groupsOfText, curveLabels };
