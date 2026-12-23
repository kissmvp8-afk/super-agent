'use strict';
// Delivered work for the 作品 page's window tests (works-e2e.js, phone-e2e.js): real files and real state files, as the app would have
// left them, without running an AI.
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { crc32 } = zlib;
const { DesignArchive } = require('../src/design-archive');

const FIXTURES = path.join(__dirname, 'fixtures', 'works');
const HOUR = 3600 * 1000;

// a poster: a sun over two hills
function poster(w = 360, h = 480) {
  const rows = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const far = y > 300 + 46 * Math.sin(x / 57), near = y > 380 + 34 * Math.cos(x / 71), sun = (x - 250) ** 2 + (y - 130) ** 2 < 2600;
    rows.set(near ? [93, 36, 24] : far ? [168, 63, 43] : sun ? [253, 240, 208] : [233, 180, 76], y * (w * 3 + 1) + 1 + x * 3);
  }
  const chunk = (type, data) => { const b = Buffer.alloc(12 + data.length); b.writeUInt32BE(data.length); b.write(type, 4, 'latin1'); data.copy(b, 8); b.writeUInt32BE(crc32(b.subarray(4, 8 + data.length)), 8 + data.length); return b; };
  const head = Buffer.alloc(13); head.writeUInt32BE(w); head.writeUInt32BE(h, 4); head.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}

const RECORD = `
import json, sys, time
from super_agent.local_channel import LocalChannel
from super_agent.local_work import WorkLedger
data, rows = sys.argv[1], json.loads(sys.argv[2])
channel = LocalChannel(data)
ids = [channel.submit(r['folder'], r['text'])['id'] for r in rows]
db = WorkLedger(channel.data_dir / 'work.sqlite').db
for r, i in zip(rows, ids):
    if r.get('ago') is not None:
        at = time.time() - r['ago'] * 3600
        db.execute("INSERT INTO work_plans (request_id, outline_version, outline_digest, outline, created_at, finished_at, applied_at, applied_files) VALUES (?, 1, 'x', ?, ?, ?, ?, '[]')", (i, json.dumps({'modules': []}), at, at, at))
db.commit()
print(json.dumps(ids))
`;

// Electron's pictures are not there in plain Node: the poster is its own thumbnail
const picture = png => ({ isEmpty: () => false, getSize: () => ({ width: 360, height: 480 }), resize: () => picture(png), toPNG: () => png });
const nativeImage = { createFromBuffer: picture };

function seed({ data, root }) {
  const make = (name, files) => { const dir = path.join(root, name); fs.mkdirSync(dir, { recursive: true }); for (const [to, from] of Object.entries(files)) fs.copyFileSync(path.join(FIXTURES, from), path.join(dir, to)); return dir; };
  const ledger = make('记账小程序', { 'index.html': 'ledger.html', 'style.css': 'ledger.css', 'app.js': 'ledger.js' });
  const timer = make('番茄钟', { 'index.html': 'timer.html' }), robot = make('双轮机器人', {});
  const rows = [{ folder: ledger, text: '做一个记账小程序', ago: 60 }, { folder: ledger, text: '加上本月合计', ago: 30 }, { folder: ledger, text: '换成绿色', ago: 2 }, { folder: timer, text: '做个番茄钟', ago: 70 },
    { folder: robot, text: '写成论文' }, { folder: robot, text: '缩短刹车距离' }, { folder: robot, text: '选传感器' }];
  const [, , , , paper, study, survey] = JSON.parse(execFileSync('python3', ['-c', RECORD, path.join(data, 'data'), JSON.stringify(rows)], { cwd: path.resolve(__dirname, '../..'), encoding: 'utf8' }));
  const state = (kind, id, value) => { fs.mkdirSync(path.join(data, kind), { recursive: true }); fs.writeFileSync(path.join(data, kind, id + '.json'), JSON.stringify({ request: id, folder: robot, status: 'done', log: [], ...value })); };
  const verdict = value => [{ key: 'd', label: '刹车距离', op: '<=', target: .6, value, pass: value <= .6 }];
  const round = (n, title, value, words) => ({ n, title, step: 'decided', verdict: verdict(value), startedAt: n, conclusion: { text: words } });
  state('research', study, { goal: '缩短双轮机器人的刹车距离', confirmed: true, updatedAt: Date.now() - 5 * HOUR, roadmap: { goal: '缩短刹车距离', thresholds: [{ key: 'd', label: '刹车距离', op: '<=', target: .6, unit: '米' }] },
    rounds: [round(1, '只用反馈', .82, '初速度越大，刹得越远。'), round(2, '加速度前馈', .66, '前馈起了作用。'), round(3, '调学习率', .61, '还差一点。'), round(4, '收紧限幅', .54, '过了门槛。')] });
  const words = '双轮平衡机器人在急停时既要保持平衡又要尽快停下。已有工作多用反馈控制，刹车距离受初速度影响明显。本文在速度环前加入加速度前馈，在一米每秒的初速度下用五个随机种子重复测试，平均刹车距离由 0.82 米降到 0.54 米。';
  const dir = path.join(data, 'papers', paper, 'rev1');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'paper.md'), '# 速度前馈让双轮机器人的刹车更短\n\n## 摘要\n\n' + words + '\n\n## 一、引言\n\n' + words + '\n\n' + words + '\n\n| 方案 | 刹车距离（米） |\n|---|---|\n| 只用反馈 | 0.82 |\n| 加前馈 | **0.54** |\n');
  state('documents', paper, { template: 'writing', goal: '写成论文', updatedAt: Date.now() - 26 * HOUR, draft: { title: '速度前馈让双轮机器人的刹车更短' },
    paper: { title: '速度前馈让双轮机器人的刹车更短', sections: [], bundle: { revision: 'rev1', files: ['paper.md'], pdf: false } } });
  state('documents', survey, { template: 'survey', goal: '选哪种传感器', updatedAt: Date.now() - 100 * HOUR,
    draft: { chosen: '编码器', reason: '便宜，响应快，误差够用。', discarded: [{ title: '视觉', tradeoff: '延迟高，光线差时不稳。' }], options: [], sources: ['https://example.com/encoder'] } });
  new DesignArchive(path.join(data, 'designs'), { now: () => Date.now() - 150 * HOUR, nativeImage }).add(robot, { op: 'seed-poster-0001', name: '市集海报' }, poster());
  // looked at before today, except the ledger: its last change is new
  fs.mkdirSync(path.join(data, 'works'), { recursive: true });
  fs.writeFileSync(path.join(data, 'works', 'works.json'), JSON.stringify({ since: Date.now() - 4 * HOUR }));
  return { ledger, timer, robot };
}
module.exports = { seed };
