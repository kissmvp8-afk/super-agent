'use strict';
// 账本只经各自的模块读。调用者绑定一个项目，传进来的路径只能在它的目录里选，不能指定项目或直接传给后端。
const { setImmediate: yieldToInput } = require('node:timers/promises');
const { requestView } = require('./phone');
const { floorSteps } = require('./floor-steps');
const { researchRecords, documentRecords } = require('./floor-ask');
const { scrubText } = require('./redaction');

const sections = {
  tasks: '任务全文、步骤、停下原因、待决定事项、预审、实验各轮、报告和稿件（tasks/任务编号/rounds/轮数 可单读一轮）',
  floors: '楼层、所属任务、交接、层间单子和互问',
  chat: '项目及各层聊天，含归档，从新到旧',
  decisions: '用户拍过的板',
  memory: '项目记忆，含归档',
  files: '项目文件夹，路径用 / 分隔',
};

function records({ folder, requests, building, projectStore, decisionLog, stopReasons, callIn }) {
  const floors = () => building.floors.list(folder, requests.map(r => r.id));
  async function task(r, floor, round, exact) {
    const id = r.id, template = floor?.template;
    const lab = template === 'research' && building.research.peek(id);
    const doc = ['survey', 'writing'].includes(template) && building.documents.peek(id);
    const research = lab?.folder === folder ? lab : null;
    const document = doc?.folder === folder ? doc : null;
    if (round) return research?.rounds?.find(x => String(x.n) === round);
    const steps = floorSteps({ template, routine: floor?.routine, rooms: [{ id, text: r.text, view: { ...requestView(r), modules: r.modules }, research, document }] });
    const stopped = await stopReasons.record(folder, r, { ask: exact });   // 单读这一条才去试训练机，搜一遍不试
    const base = { task: r, floor: floor?.name, steps, stopped };
    if (research) {
      const { ask, mockReviews, designAudit, report, evidenceReview } = research;
      // 等用户定的和最近一次预审放最前，第一页就读得到；更早的预审垫底，免得和现在这份混在一起
      return { task: r, floor: base.floor, stopped, ask, latestReview: mockReviews?.at(-1), designAudit, steps, report, evidenceReview,
        records: await researchRecords(research), earlierReviews: mockReviews?.slice(0, -1) };
    }
    if (document) return { ...base, error: document.error, review: document.review, records: documentRecords(document, building.manager.papers(document)) };
    if (r.outline?.versions) base.outline = await callIn(folder, 'outline.state', { request: id });
    if (r.work) base.work = await callIn(folder, 'work.state', { request: id });
    return base;
  }

  async function* entries(section, path, signal) {
    if (section === 'tasks') {
      const list = floors();
      for (const r of requests) {
        const key = 'tasks/' + r.id, f = list.find(x => x.requests.includes(r.id));
        const round = path.startsWith(key + '/rounds/') && path.slice((key + '/rounds/').length);
        yield [round ? path : key, [f?.name, r.text].filter(Boolean).join(' · '), () => task(r, f, round, path === key)];
      }
    } else if (section === 'floors') {
      const related = (rows, id) => rows.filter(x => x.from === id || x.to === id);
      for (const { chat, ...f } of floors()) yield ['floors/' + f.id, f.name, () => ({
        ...f, tickets: related(building.tickets.all(folder), f.id), asks: related(building.asks.all(folder), f.id),
      })];
    } else if (section === 'chat') {
      let page;
      do {
        await yieldToInput();
        signal?.throwIfAborted();
        page = projectStore.roomLog.page(folder, { before: page?.before });
        for (const m of page.entries.reverse()) yield ['chat/' + m.id, [m.at, m.role, m.text].join(' '), () => m];
      } while (page.hasMore);
    } else if (section === 'memory') {
      for (const m of projectStore.memoryView(folder, { forPrompt: true }).entries) yield ['memory/' + m.id, m.text, () => m];
    } else if (section === 'decisions') {
      for (const [i, d] of decisionLog.list(folder, Infinity).entries()) yield ['decisions/' + i, d.q, () => d];
    }
  }

  async function* shown(section, path, list, signal) {
    for await (const [key, label, read] of entries(section, path, signal)) {
      signal?.throwIfAborted();
      if (path && path !== section && path !== key) continue;
      const value = list ? String(label || '') : JSON.stringify(await read(), null, 1);
      if (value != null) yield [key, scrubText(value)?.text || ''];
      if (path === key) break;
    }
  }
  // 归档（project-export.js）要逐个字段脱敏，拿的是还没转成文字的值：[编号, 标题, 读它的函数]
  return Object.assign(shown, { entries });
}

module.exports = { records, sections };
