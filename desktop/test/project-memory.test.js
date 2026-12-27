'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ProjectStore, ProjectStoreError, enforceMemoryBounds } = require('../src/project-store');
const { Memory } = require('../src/memory');

function fixture(t, legacy = null) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'project-memory-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'projects.json'), a = path.join(dir, '甲'), b = path.join(dir, '乙');
  if (legacy) fs.writeFileSync(file, JSON.stringify({ [a]: { memory: legacy } }));
  const store = new ProjectStore(file, { now: () => 1700000000000 });
  const view = () => store.memoryView(a);
  const save = patch => store.saveMemory(a, patch);
  return { file, a, b, store, view, save };
}

test('旧档末尾才出现的中英文约定在总管、规划和执行中都能命中，归档不参与兜底', t => {
  const { store, a, b, save } = fixture(t, {
    index: '- [归档主题:t-old] 旧记录\n- 轴标签要写单位',
    topics: [{ id: 't-old', title: '实验', content: '- ' + '填充'.repeat(900) + '，轮速传感器以 RadarSync 为准\n- 库房钥匙放二楼' }],
  });
  save({ addDecision: '变量名统一小写' });
  store.saveMemory(b, { addDecision: 'RadarSync 只在乙项目禁用' });
  assert.equal(store.recallMemory(a, '重新校准轮速传感器')[0].reason, '命中「轮速传感器」');
  for (const query of ['重新校准轮速传感器', 'check radarsync']) {
    for (const prompt of [store.workerBrief(a, query), store.planningLines(a, 7, query).join('\n'), store.buildRollingContext(a, { query })]) {
      assert.match(prompt, /轮速传感器以 RadarSync/);
      assert.doesNotMatch(prompt, /归档主题|库房钥匙|乙项目/);
      assert.ok(prompt.length < 1500);
    }
  }
  assert.doesNotMatch(store.workerBrief(a), /RadarSync|库房/);
  assert.equal(store.memoryContext(a, '无关词', { recent: 0 }), '');
  assert.doesNotMatch(store.workerBrief(b, '轮速传感器'), /轴标签|传感器/);
});

test('不会把重复决定和未确认的建议写入上下文，确认来源与置顶跨重启保留', t => {
  const { store, file, a, view, save } = fixture(t);
  const message = store.appendMessage(a, { role: 'coordinator', text: '要保存吗', memoryOffer: '误差线用标准差' });
  assert.deepEqual(view().entries, []);
  assert.equal(store.workerBrief(a, '误差线'), '');
  assert.equal(store.keepOffer(a, message.id), '误差线用标准差');
  save({ addDecision: '  误差线用标准差  ' });
  assert.equal(view().entries.length, 1);
  const [row] = view().entries;
  assert.equal(row.source, 'confirmed');
  save({ action: 'pin', id: row.id });
  save({ index: [store.get(a).memory.index, ...Array.from({ length: 230 }, (_, i) => '- 编号 ' + i)].join('\n') });
  const reopened = new ProjectStore(file);
  assert.deepEqual(reopened.memoryView(a).entries.find(r => r.id === row.id), { ...row, pinned: true });
  assert.equal(reopened.recallMemory(a, '无关任务', { limit: 1 })[0].text, row.text);
  assert.match(reopened.planningLines(a).join(''), /误差线用标准差/);
});

test('多字节压缩按完整行分块，长索引不丢中间或末尾，反复归档不嵌套指针', t => {
  const { view, save, store, file, a } = fixture(t);
  const lines = Array.from({ length: 90 }, (_, i) => '- 轮次' + i + '💡' + '测'.repeat(360));
  const packed = save({ index: lines.join('\n') }).memory;
  assert.ok(packed.topics.length > 1);
  assert.ok(packed.bytes <= packed.maxBytes);
  for (const topic of packed.topics) assert.ok(Buffer.byteLength(topic.content) <= 8192);
  assert.deepEqual(new Set(view().entries.map(r => '- ' + r.text)), new Set(lines));
  save({ index: packed.index + '\n' + Array.from({ length: 210 }, (_, i) => '- 备注' + i).join('\n') });
  assert.equal(new ProjectStore(file).memoryView(a).entries.length, 300);
  assert.doesNotMatch(JSON.stringify(store.get(a).memory.topics), /归档主题|�/);
});

test('更正与忘掉会清除活动索引、归档副本和旧标题，保留同主题的其他条目', t => {
  const { view, save, a, store, file } = fixture(t, {
    index: '- [归档主题:t-old] 学习率固定 0.01\n- 学习率固定 0.01',
    topics: [{ id: 't-old', title: '学习率固定 0.01', content: '- 学习率固定 0.01\n- 另一条规则' }],
  });
  const decisions = [];
  store.onDecision = (folder, text) => decisions.push([folder, text]);
  const id = view().entries[0].id;
  save({ action: 'pin', id });
  save({ action: 'edit', id, text: '学习率固定 0.02' });
  assert.deepEqual(decisions, [[a, '学习率固定 0.02']]);
  assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /0\.01/);
  assert.equal(view().entries[0].pinned, true);
  save({ action: 'forget', id: view().entries[0].id });
  assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /学习率/);
  assert.equal(view().entries[0].archived, true);
  save({ action: 'restore', id: view().entries[0].id });
  assert.equal(view().entries[0].archived, false);
  assert.equal(store.get(a).memory.topics.length, 0);
  assert.equal(view().entries.length, 1);
});

test('删除主题同步清除索引指针，置顶归档条目会移回当前记忆', t => {
  const { save, store, view, a } = fixture(t, {
    index: '- [归档主题:t-1] 过期记录',
    topics: [{ id: 't-1', title: '过期记录', content: '- 应删除' }, { id: 't-2', title: '保留', content: '- 需要保留' }],
  });
  save({ removeTopicId: 't-1' });
  assert.equal(store.get(a).memory.index, '');
  save({ action: 'pin', id: view().entries[0].id });
  assert.equal(store.get(a).memory.topics.length, 0);
  assert.match(store.memoryContext(a, '', { recent: 0 }), /需要保留/);
  save({ action: 'unpin', id: view().entries[0].id });
  assert.equal(store.memoryContext(a, '', { recent: 0 }), '');
});

test('过期编辑、跨项目写入、磁盘错误和超限都不会改动原记录', t => {
  const { a, b, view, save, store } = fixture(t);
  const empty = view().revision;
  assert.throws(() => store.saveMemory(b, { revision: empty, addDecision: '误写' }), ProjectStoreError);
  save({ revision: empty, addDecision: '原决定' });
  assert.throws(() => save({ revision: empty, index: '' }), /刷新/);
  const before = view();
  assert.throws(() => save({ index: '- ' + '大'.repeat(30000) }), /分成几条/);
  assert.throws(() => save({ action: 'edit', id: before.entries[0].id, text: '\n' }), /完整/);
  assert.throws(() => save({ action: 'unknown', id: before.entries[0].id }), /不支持/);
  store.save = () => { throw new Error('disk full'); };
  assert.throws(() => save({ action: 'forget', id: before.entries[0].id }), /disk full/);
  assert.deepEqual(view(), before);
  assert.equal(store.get(a).memory.index, '- 原决定');
  const full = Array.from({ length: 24 }, (_, i) => ({ id: 't-' + i, title: '记录', content: '记录' + i }));
  assert.throws(() => enforceMemoryBounds('- 测试\n'.repeat(201), full), /归档已满/);
});

test('三条置顶和任务匹配不会挤掉项目红线和避坑经验，也不超过规划预算', t => {
  const { a, store, save, view, file } = fixture(t);
  store.setBrief(a, { goal: '做一个工具', verify: '验证导出', redlines: '禁止模拟' });
  save({ index: '- 退款需幂等\n- 约定 A\n- 约定 B\n- 约定 C' });
  const rows = view().entries;
  for (const r of rows.slice(0, 3)) save({ action: 'pin', id: r.id });
  assert.throws(() => save({ action: 'pin', id: rows[3].id }), /最多置顶/);
  const prefs = new Memory(file + '.prefs');
  prefs.noteGotcha(a, '退款接口先校验幂等键', 'verified');
  const query = '退款';
  const lines = prefs.forPlanning(a, store.planningLines(a, 7, query), { query });
  assert.ok(lines.length <= 12 && lines.every(l => l.length <= 190));
  assert.match(lines.join(' '), /禁止模拟.*约定 C.*约定 B.*约定 A.*退款需幂等.*避坑经验/);
});

test('第一次单独学到的技术偏好也通知一次，可立即撤销', t => {
  const { file } = fixture(t);
  const memory = new Memory(file + '.prefs');
  let recorded;
  memory.onLearn = change => { recorded = change; };
  memory.learn([{ kind: 'tech', text: 'Rust' }], 'request');
  assert.equal(recorded.added[0].text, 'Rust');
  memory.unlearn(recorded);
  assert.deepEqual(memory.list(), []);
});

test('旧档里的密钥不会随任务或聊天搜索带出，新写入被拦下，原文件仍可清理', t => {
  const secret = 'sk-' + 'example'.repeat(4);
  const { a, store, save, view } = fixture(t, { index: '- 旧密钥 ' + secret + '\n- 公开的校准流程', topics: [] });
  assert.throws(() => save({ addDecision: '密钥 ' + secret }), /密钥/);
  assert.throws(() => save({ action: 'edit', id: view().entries[0].id, text: 'token="sensitive-value"' }), /口令/);
  assert.equal(store.memoryView(a, { forPrompt: true }).entries.length, 1);
  assert.doesNotMatch(store.workerBrief(a, '旧密钥'), /sk-/);
  assert.match(store.workerBrief(a), /公开的校准流程/);
  save({ action: 'forget', id: view().entries[1].id });
  assert.doesNotMatch(JSON.stringify(view()), /sk-/);
});

test('超出新归档能力的旧索引可打开和修复，重新记下归档行会恢复且不重复', t => {
  const long = '旧'.repeat(12000);
  const { save, view } = fixture(t, {
    index: '- ' + long,
    topics: [{ id: 't-1', title: '历史', content: '- 保留所有原图' }],
  });
  assert.equal(view().entries[0].text, long);
  save({ index: '- 新约定' });
  save({ addDecision: '保留所有原图' });
  assert.deepEqual(view().entries.map(row => [row.text, row.archived]), [['保留所有原图', false], ['新约定', false]]);
});

test('长行在预览中围绕关键词摘录，手动写入的修改时间跨重启保留', t => {
  const { a, file, store, save } = fixture(t);
  save({ index: '- ' + '背景'.repeat(400) + '校准轮速传感器' + '备注'.repeat(90) });
  const [row] = store.recallMemory(a, '重新校准轮速传感器', { chars: 100 });
  assert.match(row.text, /校准轮速传感器/);
  assert.ok(row.text.length <= 100);
  const [again] = new ProjectStore(file).memoryView(a).entries;
  assert.equal(again.source, 'manual');
  assert.equal(again.at, 1700000000000);
});

test('任务中的编号比新旧顺序优先，编号冲突也不能通过最近记录补入', t => {
  const { a, store, save } = fixture(t, {
    index: '- 雷达 42 号数据集剔除冷启动\n- 第 12 轮先去噪',
    topics: [{ id: 't-1', title: '旧约定', content: '- 雷达 17 号数据集保留冷启动\n- 第 2 轮先测量' }],
  });
  const rows = query => store.recallMemory(a, query).map(r => r.text);
  assert.equal(rows('雷达 17 号数据集的冷启动')[0], '雷达 17 号数据集保留冷启动');
  assert.doesNotMatch(rows('雷达 17 号数据集的冷启动').join(' '), /42 号/);
  assert.doesNotMatch(rows('检查第 2 轮').join(' '), /12 轮/);
  assert.equal(rows('比较 17 号和 42 号数据集').filter(text => text.includes('雷达')).length, 2);
  save({ index: '- 随机种子为 17 时必须记录对照组\n- seed=42 时保留全部日志' });
  assert.doesNotMatch(rows('用 seed 17 复现').join(' '), /seed=42/);
  assert.equal(store.recallMemory(a, '2', { recent: 0 })[0].text, '第 2 轮先测量');
  assert.equal(store.recallMemory(a, '2', { recent: 0 }).length, 1);
});

test('复用检索索引后仍可纠错、忘掉和隔离项目，返回值不会污染下一次检索', t => {
  const { a, b, store, save, view } = fixture(t, {
    index: '', topics: [{ id: 't-1', title: '历史', content: '- 校准时建议使用 wheel_speed_v2\n- 营销数据单独保存' }],
  });
  const query = '排查 wheel speed v2 的延迟';
  const read = (folder = a) => store.recallMemory(folder, query, { recent: 0 });
  assert.equal(read()[0].text, '校准时建议使用 wheel_speed_v2');
  read()[0].text = '改动副本';
  assert.equal(read()[0].text, '校准时建议使用 wheel_speed_v2');
  assert.equal(store.recallMemory(a, '检查制动数据的时间戳', { recent: 0 }).length, 0);
  assert.equal(store.recallMemory(a, '数据', { recent: 0 }).length, 1);
  store.saveMemory(b, { addDecision: 'wheel-speed-v2 只用乙项目数据' });
  save({ action: 'edit', id: read()[0].id, text: 'wheel-speed-v2 改用独立时钟' });
  assert.equal(read()[0].text, 'wheel-speed-v2 改用独立时钟');
  assert.equal(read(b)[0].text, 'wheel-speed-v2 只用乙项目数据');
  save({ action: 'forget', id: view().entries[0].id });
  assert.deepEqual(read(), []);
  assert.equal(read(b).length, 1);
});

test('自动积累的经验也识别不同写法的变量名和互斥的实验编号', t => {
  const { a, file } = fixture(t);
  const memory = new Memory(file + '.prefs');
  memory.noteGotcha(a, '同一批样本的 wheel_speed_v2 字段要先换算单位');
  memory.noteGotcha(a, '第 17 轮必须保留传感器原始读数');
  memory.noteGotcha(a, '第 42 轮停止读取传感器');
  assert.match(memory.matchGotchas(a, 'wheel speed v2')[0].text, /换算/);
  const results = memory.matchGotchas(a, '第 17 轮的传感器', { category: 'research' });
  assert.match(results[0].text, /17/);
  assert.doesNotMatch(JSON.stringify(results), /42 轮/);
});

test('不同轮次的相似经验独立计数，中文种子编号与英文写法可以互查', t => {
  const { a, file } = fixture(t);
  const memory = new Memory(file + '.prefs');
  for (const n of [17, 42, 17]) memory.noteGotcha(a, '第 ' + n + ' 轮保留轮速传感器的全部原始读数');
  memory.noteGotcha(a, '随机种子为 17 时保留所有读数');
  memory.noteGotcha(a, 'Keep the baseline for seed=42.');
  const best = query => memory.matchGotchas(a, query)[0];
  assert.equal(best('第 17 轮').count, 2);
  assert.equal(best('第 42 轮').count, 1);
  assert.match(best('seed 17').text, /随机种子为 17/);
  assert.match(best('随机种子为 42').text, /seed=42/);
});

test('动态 Top-K 从无匹配到多主题扩展，不用最近或重复的记录填满上下文', t => {
  const keys = ['RadarSync', 'GPS', 'Lidar', 'Traction'];
  const { a, store, view, save } = fixture(t, {
    index: keys.flatMap(key => Array.from({ length: 5 }, (_, i) => '- ' + key + ' 校准步骤 ' + i)).join('\n') + '\n- 库房钥匙放二楼',
  });
  const pick = (q, options) => store.recallMemory(a, q, options);
  assert.deepEqual(pick('审查论文的引文'), []);
  assert.deepEqual(pick('  ').map(r => r.reason), ['最近记录', '最近记录']);
  assert.equal(pick('RadarSync').length, 2);
  assert.equal(pick('RadarSync RadarSync RadarSync').length, 2);
  const query = keys.join(' ');
  const many = pick(query);
  assert.equal(many.length, 8);
  for (const key of keys) assert.equal(many.filter(r => r.text.startsWith(key)).length, 2);
  assert.equal(pick(query, { limit: 3 }).length, 3);
  assert.equal(pick(query, { limit: 0 }).length, 0);
  const short = pick(query, { chars: 32 });
  assert.ok(short.length > 0 && short.length < many.length);
  assert.ok(short.reduce((total, r) => total + r.text.length, 0) <= 32);
  save({ action: 'pin', id: view().entries[0].id });
  assert.deepEqual(pick('核对文献').map(r => r.reason), ['置顶']);
  assert.equal(pick(query, { limit: 1 })[0].reason, '置顶');
  assert.doesNotMatch(store.workerBrief(a, 'Lidar'), /GPS|RadarSync/);
  assert.doesNotMatch(store.buildRollingContext(a, { query: 'GPS' }), /Traction/);
  assert.equal(store.planningLines(a, 7, query).length, 4);
});

test('有限篇幅先覆盖不同轮次，再选补充记录，置顶优先', t => {
  const { a, store, save, view } = fixture(t, {
    index: '- 第 17 轮保留原图\n- 第 42 轮保留原图\n- 第 42 轮保留日志\n- 第 42 轮记录温度\n- 每张图都要署名',
  });
  save({ action: 'pin', id: view().entries[0].id });
  const results = store.recallMemory(a, '对比第 17 轮与第 42 轮');
  assert.equal(results[0].reason, '置顶');
  assert.ok(results.some(r => /17 轮/.test(r.text)));
  assert.equal(results.filter(r => /42 轮/.test(r.text)).length, 2);
  const tight = store.recallMemory(a, '对比第 17 轮与第 42 轮', { limit: 3 });
  assert.match(tight[1].text, /42 轮/);
  assert.match(tight[2].text, /17 轮/);
  save({ index: '- 第 17 轮保存原图\n- 第 17 轮保存表格\n- seed=17 记录温度\n- seed=17 核对文件' });
  const distinct = store.recallMemory(a, '检查第 17 轮的 seed 17', { limit: 2 });
  assert.ok(distinct.some(r => r.text.includes('seed')));
  assert.ok(distinct.some(r => r.text.includes('第 17 轮')));
  save({ index: '- 实验数据保留签名\n- 第三章描述训练数据' });
  assert.deepEqual(store.recallMemory(a, '检查制动实验的输入数据'), []);
  assert.equal(store.recallMemory(a, '数据').length, 2);
});

test('短记录可按任务扩展到三十条，默认上限和调用方的字符预算都有效', t => {
  const keys = Array.from({ length: 40 }, (_, i) => 'sensor' + i);
  const { a, store } = fixture(t, { index: keys.map(k => '- ' + k + ' 独立校准').join('\n') });
  assert.equal(store.recallMemory(a, keys.slice(0, 30).join(' ')).length, 30);
  const query = keys.join(' ');
  assert.equal(store.recallMemory(a, query).length, 32);
  assert.equal(store.recallMemory(a, query, { chars: 0 }).length, 0);
  const narrow = store.recallMemory(a, query, { chars: 80 });
  assert.ok(narrow.length > 0 && narrow.length < 32);
  assert.ok(narrow.reduce((sum, row) => sum + row.text.length, 0) <= 80);
});
