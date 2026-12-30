#!/usr/bin/env node
// Maintainer tool. Never load or execute code from submitted assets.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build, checkFile } from '../build-index.mjs';
import { idOf as moduleId } from '../../desktop/src/library.js';
import { idOf as roleId } from '../../desktop/src/custom-roles.js';
import submission from '../submission.cjs';
import { modules } from './official-modules.mjs';

const roles = [
  { name: '接口契约设计师', steps: ['plan', 'review'],
    summary: '梳理请求、响应、错误语义与旧客户端兼容性。',
    prompt: '先找出公开入口和真实调用方，按字段列出类型、可空性、默认值、权限与边界。给出成功、缺字段、重复提交的请求和响应样例。区分读写接口，说明写入失败时的副作用和重试条件。逐项标记破坏性变化，给出旧客户端的回归测试与迁移顺序。',
    reproduction: '把一个可选字段改成必填，让角色审查变更，确认它指出受影响的旧调用方和兼容方案。' },
  { name: '数据库迁移工程师', steps: ['plan', 'write', 'review'],
    summary: '为有存量数据的表设计可分批验证的迁移与回退流程。',
    prompt: '先核对数据库版本、现有约束、表规模和事务支持。按扩展字段、双版本兼容、分批回填、验证约束、清理旧字段列出次序。给出可续跑的批次游标和校验查询，估计锁的范围。写明中断恢复点及不可逆操作，未经确认不要执行破坏性语句。',
    reproduction: '给已有空值的表增加非空列，在测试库中断回填再重跑，检查行数、空值数及旧版读写。' },
  { name: '无障碍交互审查员', steps: ['review'],
    summary: '检查键盘操作、焦点恢复、控件名称和动态状态播报。',
    prompt: '沿关键任务逐步检查 Tab 顺序、焦点可见性、对话框关闭后的焦点、表单标签和错误说明。优先用原生语义，核对屏幕阅读器能否感知异步变化。每项问题附所在控件、复现按键、预期行为和最小修复。未实际操作的路径注明待验证。',
    reproduction: '只用键盘打开对话框、提交空表单、关闭弹窗，核对错误可定位且焦点回到触发按钮。' },
  { name: '边界测试工程师', steps: ['write', 'review'],
    summary: '把输入边界、故障恢复和并发竞争转成可重复的回归测试。',
    prompt: '从接口契约写出不变量。每个范围覆盖边界内、边界值和刚越界的输入，再加入空值、重复调用和失败恢复。用可控时钟或手动释放的 Promise 复现竞争，避免固定等待。断言返回值和持久化副作用。给出能在修复前失败的最小用例及运行命令。',
    reproduction: '让两个写请求逆序完成，确认测试能发现旧响应覆盖新状态，并检查修复后断言。' },
  { name: '性能回归分析师', steps: ['plan', 'review'],
    summary: '固定工作负载，定位延迟、吞吐量或内存退化的来源。',
    prompt: '记录版本、硬件、输入规模、并发度及缓存状态。拆分冷启动与稳态，预热后交替重复测量基线和候选版本，保留原始数据与失败次数。按调用栈或阶段耗时定位瓶颈，每次只改变一个因素。报告样本数、中位数、尾延迟和资源代价，证据不足时列出下一次测量。',
    reproduction: '对同一批输入交替运行两个版本，核对分析是否分开报告冷启动与预热后的延迟。' },
];

const lessons = [
  ['超时重试前先确认写入是否生效', ['网络', '幂等', '重试'],
    '创建订单时服务端已提交事务，客户端却在收到响应前超时。',
    '每次重试都分配新的业务编号，重复扣款后才查日志。',
    '为一次业务操作生成稳定的幂等键，服务端在同一事务内保存键、请求摘要与结果。相同键不同内容应拒绝，超时后先查原结果。',
    '模拟提交成功后断开连接，并发重放两次，核对只有一笔扣款，响应指向同一订单。'],
  ['搜索结果乱序时忽略过期响应', ['前端', '异步', '竞态'],
    '连续输入两个关键词，旧查询最后返回并覆盖当前列表。',
    '只做输入防抖，仍允许已发出的旧请求更新界面。',
    '每次查询递增序号。成功、失败和结束回调都只在序号仍为最新时更新状态，清空输入也要让旧序号失效。',
    '用可控请求先返回第二次结果，再让第一次成功或失败，核对列表、错误提示和加载状态都保持最新。'],
  ['跨时区报表按本地日界切分', ['时区', '日期', '报表'],
    '按用户所在地汇总每天事件，夏令时切换日出现重算或漏算。',
    '把当地零点加 24 小时当作次日零点，或把结束时刻也计入当天。',
    '在目标时区分别构造当天和次日零点，再换算成 UTC 查询左闭右开区间。记录时区名称，保留事件原始时间戳。',
    '用纽约 2025 年 3 月 9 日和 11 月 2 日验证区间分别为 23 和 25 小时，次日零点事件只出现一次。'],
  ['分页排序相同时补上唯一键', ['SQL', '分页', '排序'],
    '多条记录共享创建时间，翻页后出现重复行或漏行。',
    '只按时间排序，下一页只查询早于上页末条时间的记录。',
    '按创建时间和唯一 id 同向降序。游标保存两列，下一页取时间更早或时间相同且 id 更小的记录。要求固定视图时同时使用一致性快照。',
    '插入五条同一时间的记录，每页两条遍历静态数据，核对得到五个唯一 id 且顺序稳定。'],
  ['原子替换前完整写入临时文件', ['文件系统', '持久化', '崩溃恢复'],
    '进程在更新本地配置时意外退出，下一次启动读到半截 JSON。',
    '直接截断原文件后写入，或在其他文件系统创建临时文件再移动。',
    '在目标目录独占创建同权限的临时文件，写完并同步、关闭后原子替换。需要断电持久性时按平台同步父目录。失败时仅清理本次临时文件，并发写入另加互斥。',
    '在写到一半和替换前分别中断，确认旧配置仍可解析。成功替换后重启读取完整新值并核对权限。'],
  ['模型评估先按实体划分数据', ['机器学习', '数据泄漏', '评估'],
    '同一受试者、设备或原图衍生出多条样本，验证分数异常高。',
    '先增强再随机按行切分，或用全部样本拟合标准化参数。',
    '按原始实体分组后固定训练、验证、测试集合，仅在训练集拟合预处理并做增强。保存切分版本和种子，调参只看验证集。',
    '检查三个集合的实体编号两两无交集，加入同源副本应触发检查失败。修改测试集数值后训练集标准化参数应保持不变。'],
];

const json = data => JSON.stringify(data, null, 1) + '\n';
const encode = text => Buffer.from(text).toString('base64');

export function officialPack() {
  const files = new Map();
  function add(file, body) {
    if (files.has(file)) throw Error('官方包内编号重复 ' + file);
    checkFile(file, Buffer.from(body));
    files.set(file, body);
  }
  for (const { reproduction, ...role } of roles) {
    const id = roleId({ ...role, ai: null });
    add('roles/' + id + '.json', json({ format: 1, id, ai: null, ...role,
      submission: { type: 'role', problem: role.summary, reproduction } }));
  }
  for (const { fn, name, summary, tags, criteria, example } of modules) {
    const usage = "const " + fn.name + " = require('./" + fn.name + ".cjs');\n" + example;
    const pkg = { format: 1, name, summary, tags, criteria, files: {
      [fn.name + '.cjs']: encode("'use strict';\nmodule.exports = " + fn.toString().replaceAll('\r\n', '\n') + ';\n'),
      'README.md': encode('# ' + name + '\n\n' + summary + '\n\nNode.js 示例\n\n~~~js\n' + usage + '\n~~~\n'),
    } };
    const id = moduleId(pkg);
    add('modules/' + id + '.json', json({ ...pkg, id,
      submission: { type: 'module', problem: summary, reproduction: '在模块目录运行 README 示例。' + criteria.join('') } }));
  }
  for (const [title, tags, ...sections] of lessons) {
    const text = ['# ' + title, ...submission.LESSON_SECTIONS.map((h, i) => '## ' + h + '\n' + sections[i])].join('\n\n');
    add('lessons/' + submission.bodyHash(text).slice(0, 20) + '.md', submission.lessonFile(text,
      { type: 'lesson', problem: sections[0], reproduction: sections[3], tags }));
  }
  return files;
}

export function generate(root) {
  const pack = officialPack();
  for (const dir of ['roles', 'modules', 'lessons']) {
    const target = path.join(root, dir);
    fs.mkdirSync(target, { recursive: true });
    if (!fs.lstatSync(target).isDirectory()) throw Error('需要普通目录 ' + dir);
  }
  const destination = path.join(root, 'index.json');
  const prior = fs.lstatSync(destination, { throwIfNoEntry: false });
  if (prior && !prior.isFile()) throw Error('index.json 必须是普通文件');
  for (const [file, body] of pack) {
    const target = path.join(root, file);
    const stat = fs.lstatSync(target, { throwIfNoEntry: false });
    if (stat && (!stat.isFile() || fs.readFileSync(target, 'utf8') !== body)) throw Error('拒绝覆盖不同内容 ' + file);
  }
  for (const [file, body] of pack) {
    const target = path.join(root, file);
    if (!fs.existsSync(target)) fs.writeFileSync(target, body, { flag: 'wx' });
  }
  const index = build(root);
  fs.writeFileSync(destination, json(index));
  return index;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const index = generate(fileURLToPath(new URL('../', import.meta.url)));
  console.log('ok: ' + index.modules.length + ' modules, ' + index.roles.length + ' roles, ' + index.lessons.length + ' lessons');
}
