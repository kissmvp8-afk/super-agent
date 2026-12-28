'use strict';
// 一句话里有几件事、每件该放到哪一层（2026-12-03 用户：始终要在正确理解用户需求的前提下让用户尽可能省心；没有对应楼层就自动新建）。
//   · AI 判断：项目总管读懂整句时顺便分（coordinator.js 的 propose / create_request，每条带 floor），楼里没有的层自动加（floor-actions.js placed）。
//   · 关键词：AI 不在或答不上来时的兜底。调研、研究、写作三组词只在这里定义一次，先后顺序也只有一处（kindOf），
//     「已有层里找」和「要不要新建一层」用的是同一个顺序（以前 floorForWords 先调研、neededFloor 先写作，同一句话会落到不同层）。
// 这里只放判断和解析，不调用 AI、不读写数据；main.js / floor-actions.js 负责接线。

const LABEL = Object.freeze({ build: '开发层', survey: '调研层', research: '研究层', writing: '写作层', ops: '运营层' });
const KINDS = Object.keys(LABEL);

const RESEARCHY = /训练|实验|调参|超参|奖励函数|奖励曲线|reward|收敛|强化学习|\bRL\b|仿真|isaac|\bppo\b|消融|ablation|sim2real|策略网络/i;
const SURVEYISH = /调研|文献|综述|相关工作|查资料|找资料|方案对比|对比.{0,6}方案|选型|\bsurvey\b|literature/i;
const WRITINGISH = /写论文|写成.{0,6}论文|论文写作|撰写|写作|章节|摘要|投稿|润色/;
// 先后顺序只有这一处：写成文 > 查资料下结论 > 做实验。「把实验结果写成论文的摘要」是写作，「调研一下奖励函数怎么设计」是调研。
const ORDER = [['writing', WRITINGISH], ['survey', SURVEYISH], ['research', RESEARCHY]];

const WHY = Object.freeze({
  writing: '这件事是写成文，放在写作层会按章节写、每句话都对上证据',
  survey: '这件事要先查资料、比较方案再下结论，放在调研层会带出处交一份结论，而不是当成代码去写',
  research: '这件事要靠反复做实验、看数字来判断，放在研究层会先拟一张实验路线图，按门槛自动判断过没过',
});

const looksLikeResearch = text => RESEARCHY.test(String(text || ''));
// 这句话的字面上提到了哪几类层（按上面的顺序）；开发不算，没有就是空数组。
function kindsOf(text) {
  const words = String(text || '');
  return ORDER.filter(([, re]) => re.test(words)).map(([kind]) => kind);
}
// 只按字面该放哪类层：'writing' | 'survey' | 'research'，都不像就是 null（开发层）。
function kindOf(text) {
  return kindsOf(text)[0] || null;
}
function normalizeKind(value) {
  const v = String(value || '').trim().toLowerCase();
  return KINDS.includes(v) ? v : null;
}

module.exports = {
  LABEL, KINDS, WHY, RESEARCHY, SURVEYISH, WRITINGISH, looksLikeResearch, kindsOf, kindOf, normalizeKind,
};
