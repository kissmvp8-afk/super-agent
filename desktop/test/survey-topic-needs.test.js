'use strict';
// 调研层按课题类型决定查什么：YOLO 这类「做出能识别的东西」的课题要查代码、预训练模型、数据集和踩坑，不只是论文。
const test = require('node:test');
const assert = require('node:assert/strict');
const ss = require('../src/survey-sources');
const fp = require('../src/field-papers');

const jsonResp = (body, status = 200) => ({ ok: status < 400, status, headers: { get: () => null }, json: async () => body, text: async () => JSON.stringify(body) });

test('scholarly queries accept plain and fenced arrays; domain fallback only emits public terms', () => {
  const query = 'pilot drowsiness detection';
  const array = JSON.stringify([query, query, null, { text: 'not a query' }, 'notes /private/source.md', 'mail demo@example.net']);
  assert.deepEqual(fp.queriesFrom(array), [query]);
  assert.deepEqual(fp.queriesFrom('```json\n' + array + '\n```'), [query]);
  assert.deepEqual(fp.queriesFrom('I will search for the paper'), []);
});

test('fallback keywords: any topic title becomes public English queries, with no internal names or paths', () => {
  const { topicQueries } = require('../src/topic-keywords');
  const fallback = topicQueries('内部代号 ProjectOrchid：基于 YOLO 的飞行员疲劳检测，文件在 /private/data');
  assert.equal(fallback[0], 'pilot drowsiness detection dataset');
  assert.match(fallback.join(' '), /YOLO pilot fatigue detection/);
  assert.match(fallback.join(' '), /eye closure/);
  assert.doesNotMatch(fallback.join(' '), /ProjectOrchid|private|data\b/);
  assert.equal(topicQueries('基于 YOLO 的驾驶员疲劳检测')[0], 'driver drowsiness detection dataset');
  // 疲劳 of a material is not drowsiness.
  const material = topicQueries('材料耐疲劳裂纹试验');
  assert.equal(material[0], 'material fatigue crack testing');
  assert.doesNotMatch(material.join(' '), /drowsiness|pilot|driver/);
  // Other subjects get their own words, from Chinese or English titles.
  assert.equal(topicQueries('锂电池剩余寿命预测')[0], 'battery remaining useful life prediction dataset');
  assert.equal(topicQueries('基于深度学习的焊缝缺陷检测')[0], 'weld defect detection dataset');
  assert.match(topicQueries('基于强化学习的四足机器人双足站立控制论文算法对比').join(' '), /reinforcement learning quadruped robot locomotion control/);
  assert.equal(topicQueries('lidar point cloud segmentation for autonomous driving')[0], 'LiDAR point cloud segmentation dataset');
  // An English topic's own plain words stay its subject.
  assert.deepEqual(topicQueries('radar gesture recognition for smart watches')[0], 'radar smart watches gesture recognition dataset');
  // The folder name only helps recognise the subject; its other words, links and mail addresses are never searched.
  const ctx = topicQueries('see https://example.org/x and mail a@b.org', 'OrchidLab fatigue pilot');
  assert.doesNotMatch(ctx.join(' '), /OrchidLab|example|mail|b\.org/);
  assert.deepEqual(topicQueries('帮我写一首诗'), []);
});

test('fallback keywords never drop the subject for generic words (2026-12-09: 刹车 became "recommendation market analysis")', () => {
  const { topicQueries } = require('../src/topic-keywords');
  const brake = topicQueries('新能源车刹车能量回收推荐方案调研');
  assert.equal(brake[0], 'electric vehicle brake regenerative braking');
  assert.doesNotMatch(brake.join(' '), /recommend|market analysis/);
  // 推荐 is only a subject as a recommender system; 调研 alone is not a market study.
  assert.match(topicQueries('个性化推荐系统冷启动').join(' '), /recommender system/);
  assert.doesNotMatch(topicQueries('无人机电池寿命推荐方案调研').join(' '), /recommend|market/);
  // A query with only a task or method in it ("detection dataset") is never searched.
  for (const topic of ['刹车片磨损检测', '钢轨裂纹检测', '古籍修复的深度学习方法', '基于深度学习的光刻胶缺陷检测'])
    for (const q of topicQueries(topic))
      assert.doesNotMatch(q, /^(?:detection|recognition|deep learning)(?: dataset| review)?$/, topic + ' → ' + q);
  // Words the glossary does not know keep the topic's own Chinese key words in the queries, fillers and private names out.
  const rail = topicQueries('钢轨裂纹检测');
  assert.ok(rail.includes('钢轨裂纹检测'), JSON.stringify(rail));
  assert.ok(rail.some(q => /crack detection/.test(q)));
  assert.deepEqual(topicQueries('古籍修复的深度学习方法'), ['古籍修复 深度学习']);
  const leaky = topicQueries('内部代号 ProjectOrchid：基于深度学习的光刻胶缺陷检测，文件在 /private/data');
  assert.equal(leaky[0], '深度学习 光刻胶缺陷检测', 'an unknown subject leads with its own words');
  assert.doesNotMatch(leaky.join(' '), /ProjectOrchid|private|文件|基于/);
  // Known topics are not given an extra Chinese query.
  assert.ok(topicQueries('锂电池剩余寿命预测').every(q => !/[一-鿿]/.test(q)));
  // 2026-12-11, a real run: 「…心脏病…逻辑回归和随机森林预测冠心病…」 had no English query, and the Chinese one found essays
  const heart = topicQueries('用 UCI 克利夫兰心脏病公开数据，比较逻辑回归和随机森林预测冠心病的效果');
  assert.ok(heart.some(q => /heart disease/.test(q)) && heart.some(q => /logistic regression/.test(q)), heart.join(' | '));
});

test('a YOLO fatigue-detection topic is an applied build: code, models, datasets and pitfalls are searched', () => {
  const t = ss.classifyTopic('基于 YOLO 的飞行员疲劳检测');
  assert.equal(t.kind, 'applied');
  assert.deepEqual(t.needs, ['开源实现与预训练模型', '公开数据集', '实现教程与已知坑', '论文与基准']);
  for (const id of ['github_repos', 'hf_models', 'hf_datasets', 'github_datasets', 'zenodo', 'stackoverflow', 'crossref'])
    assert.ok(t.recommendedPlatforms.includes(id), id);
  // Topics without a recogniser to build keep their old routes.
  assert.equal(ss.classifyTopic('基于强化学习的四足机器人双足站立控制论文算法对比').kind, 'academic');
  assert.equal(ss.classifyTopic('对比 Rust 异步微服务框架与 Kubernetes 部署性能 benchmark').kind, 'engineering');
  assert.equal(ss.classifyTopic('AI 笔记软件竞品分析、定价策略与用户痛点调研').kind, 'product');
});

test('platform keywords: the light AI writes short ones per need, and paper phrases are shortened when it gave none', () => {
  const prompt = ss.platformQueryPrompt('基于 YOLO 的飞行员疲劳检测');
  assert.match(prompt, /初步猜的是 applied/);
  assert.match(prompt, /dataset（公开数据集的叫法）/);
  const parsed = ss.platformQueriesFrom('<<<PLATFORM_JSON\n{"code":["yolov8 drowsiness","yolo fatigue detection"],"dataset":["drowsiness dataset","疲劳数据"],"pitfall":["low light false positive"],"model":[]}\nPLATFORM_JSON>>>');
  assert.deepEqual(parsed, { code: ['yolov8 drowsiness', 'yolo fatigue detection'], dataset: ['drowsiness dataset'], pitfall: ['low light false positive'] });
  assert.deepEqual(ss.platformQueriesFrom('nothing here'), {});
  assert.equal(ss.shortQuery('YOLO-based pilot fatigue detection limitations'), 'YOLO-based pilot fatigue');
  assert.equal(ss.shortQuery('driver drowsiness detection limitations', 'pitfall'), 'driver drowsiness detection');
});

test('searchMultiPlatform sends code and dataset hosts their own short keywords, retries shorter, and reports coverage', async () => {
  const urls = [];
  const fetcher = async url => {
    const u = decodeURIComponent(String(url)).replace(/\+/g, ' ');
    urls.push(u);
    if (u.includes('api.github.com/search/repositories') && /q=yolov8 drowsiness&/.test(u))
      return jsonResp({ items: [{ full_name: 'a/yolo-drowsy', description: 'YOLOv8 drowsiness', html_url: 'https://github.com/a/yolo-drowsy', stargazers_count: 900, pushed_at: new Date().toISOString(), license: { spdx_id: 'MIT' } }] });
    // A long phrase finds nothing; its first two words do.
    if (u.includes('huggingface.co/api/models') && /search=eye closure&/.test(u)) return jsonResp([{ id: 'x/eye-closure-yolo', pipeline_tag: 'object-detection', downloads: 50, tags: ['license:mit'] }]);
    if (u.includes('huggingface.co/api/datasets') && /search=drowsiness dataset/.test(u)) return jsonResp([]);
    if (u.includes('zenodo.org/api/records')) return jsonResp({ hits: { hits: [{ id: 7, metadata: { title: 'Pilot drowsiness video dataset', publication_date: '2024-05-01', license: { id: 'cc-by-4.0' }, description: '<p>Cockpit IR video</p>' }, links: { html: 'https://zenodo.org/records/7' } }] } });
    return jsonResp({});
  };
  const result = await ss.searchMultiPlatform({
    goal: '基于 YOLO 的飞行员疲劳检测',
    queries: ['YOLO pilot fatigue detection eye closure PERCLOS'],
    platformQueries: { code: ['yolov8 drowsiness'], model: ['eye closure yolo'], dataset: ['drowsiness dataset'], pitfall: ['low light false positive'] },
    platforms: ['github_repos', 'hf_models', 'hf_datasets', 'zenodo', 'stackoverflow'],
    fetcher,
  });
  assert.ok(urls.every(u => !u.includes('PERCLOS') || !/github|huggingface|zenodo|stackexchange/.test(u)), 'paper phrase never reaches the name-matching hosts');
  assert.ok(urls.some(u => /huggingface\.co\/api\/models.*search=eye closure yolo/.test(u)));
  assert.ok(urls.some(u => /huggingface\.co\/api\/models.*search=eye closure&/.test(u)), 'empty search retried with two words');
  assert.ok(result.items.some(i => i.kind === 'code' && i.repo === 'a/yolo-drowsy'));
  assert.ok(result.items.some(i => i.kind === 'model'));
  const ds = result.items.find(i => i.source === 'Zenodo 数据集');
  assert.equal(ds.kind, 'dataset');
  assert.equal(ds.link, 'https://zenodo.org/records/7');
  assert.equal(ds.abstract, 'Cockpit IR video');

  const cov = ss.coverageFor(result.topic, result.items, 3);
  assert.deepEqual(cov.map(c => [c.id, c.count]), [['code', 2], ['dataset', 1], ['pitfall', 0], ['paper', 3]]);
  const md = ss.formatPlatformFindings(result, { paperCount: 3 });
  assert.match(md, /按课题类型要查的资料/);
  assert.match(md, /没找到「实现教程与已知坑」/);
  assert.match(md, /universe\.roboflow\.com\/search\?q=drowsiness/);
  assert.ok(md.indexOf('### GitHub') < md.indexOf('### Zenodo'), 'code before datasets');
  const quality = ss.auditSurveyQuality({ papers: [{ depth: '全文' }], platformItems: [], topic: result.topic, counterEvidenceCount: 1 });
  assert.ok(quality.warnings.some(w => w.includes('公开数据集') && w.includes('开源实现与预训练模型')));
});

test('the research lead is told the topic kind and writes how to build it; the report shows that route', () => {
  const topic = ss.classifyTopic('基于 YOLO 的飞行员疲劳检测');
  const prompt = fp.verdictPrompt('基于 YOLO 的飞行员疲劳检测', [], '', { platformResult: { topic, items: [] } });
  assert.match(prompt, /论文只是其中一类/);
  assert.match(prompt, /6\. route/);
  assert.match(prompt, /route:\[\]/);
  assert.doesNotMatch(fp.verdictPrompt('四足机器人控制', [], '', { platformResult: { topic: ss.classifyTopic('基于强化学习的四足机器人双足站立控制论文算法对比'), items: [] } }), /6\. route/);
  const judged = fp.parseVerdict('<<<FIELD_JSON\n' + JSON.stringify({ landscape: '现状', done: [], gaps: [], verdict: 'worth', reason: '有空白', suggestion: '',
    route: ['用 a/yolo-drowsy 起步 [1]', '数据集：Pilot drowsiness video dataset'] }) + '\nFIELD_JSON>>>');
  assert.equal(judged.route.length, 2);
  const md = fp.landscapeMarkdown('基于 YOLO 的飞行员疲劳检测', judged, null, [], { platformResult: { topic, items: [] } });
  assert.match(md, /## 怎么做出来（代码、模型、数据集）/);
  assert.match(md, /按课题类型要查的资料/);
  assert.match(fp.forPrompt({ ...judged, verdict: 'worth' }), /实现路线：用 a\/yolo-drowsy/);
});

test('other build topics are not read as literature reviews either, and the light AI reading of the kind wins', () => {
  const kinds = {
    '基于 BERT 的中文情感分析': 'applied', '用 Whisper 做会议语音转写': 'applied', '基于 PPO 的机械臂抓取强化学习': 'applied',
    '用 LLM 做客服问答机器人': 'applied', '基于 LSTM 的股票价格预测': 'applied', '用 GNN 做推荐系统': 'applied', '做一个 RAG 知识库问答': 'applied',
    '开发一个微信小程序记账工具': 'engineering', '用 Flutter 做跨平台记账 App': 'engineering', '基于 STM32 的智能温控系统': 'engineering', '用 Unity 做一个塔防小游戏': 'engineering',
    '城市热岛效应的成因': 'hybrid',
  };
  for (const [goal, kind] of Object.entries(kinds)) assert.equal(ss.classifyTopic(goal).kind, kind, goal);
  const told = ss.platformQueriesFrom('<<<PLATFORM_JSON\n{"kind":"applied","code":["heat island model"]}\nPLATFORM_JSON>>>');
  assert.equal(told.kind, 'applied');
  assert.equal(ss.platformQueriesFrom('<<<PLATFORM_JSON\n{"kind":"whatever"}\nPLATFORM_JSON>>>').kind, undefined);
  const t = ss.classifyTopic('城市热岛效应的成因', { kind: told.kind });
  assert.equal(t.kind, 'applied');
  assert.ok(t.recommendedPlatforms.includes('hf_datasets'));
  assert.match(ss.platformQueryPrompt('城市热岛效应的成因'), /"kind"/);
  // Builds of any kind get the "how to make it" route; a pure literature topic does not.
  assert.match(fp.verdictPrompt('小程序', [], '', { platformResult: { topic: ss.classifyTopic('开发一个微信小程序记账工具'), items: [] } }), /6\. route/);
});
