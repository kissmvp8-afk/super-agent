'use strict';
(function (root) {
  const DAYS = '日一二三四五六';

  function schedule(goal, input = {}) {
    const weekly = goal.match(/(?:每周|每星期)([一二三四五六日天])/);
    const clock = goal.match(/(上午|早上|下午|晚上)?\s*(\d{1,2})[点时:：](\d{1,2})?/);
    let hour = clock ? Number(clock[2]) : 9;
    if (['下午', '晚上'].includes(clock?.[1]) && hour < 12) hour += 12;
    const time = input.time ?? [hour, Number(clock?.[3] || 0)].map((n) => String(n).padStart(2, '0')).join(':');
    const period = input.period ?? (/工作日/.test(goal) ? 'weekdays' : /每天|每日/.test(goal) ? 'daily' : 'weekly');
    const day = input.day ?? (weekly ? DAYS.indexOf(weekly[1].replace('天', '日')) : 5);
    const source = input.source ?? (/训练|实验|指标|研究轮次|奖励/.test(goal) ? 'rounds' : 'project');
    if (
      !['daily', 'weekdays', 'weekly'].includes(period) ||
      !Number.isInteger(day) ||
      day < 0 ||
      day > 6 ||
      !/^([01]\d|2[0-3]):[0-5]\d$/.test(time) ||
      !['rounds', 'project'].includes(source)
    )
      throw new Error('请确认检查日期、时间和要看的变化');
    if (input.ai !== undefined && typeof input.ai !== 'boolean') throw new Error('请确认是否要 AI 写简报');
    return {
      period,
      day,
      time,
      source,
      ai: input.ai ?? (source === 'project' || /请\s*AI|解释|分析|写.*简报/i.test(goal)),
    };
  }

  const words = (s) =>
    (s.period === 'daily' ? '每天' : s.period === 'weekdays' ? '每个工作日' : '每周' + DAYS[s.day]) +
    ' ' +
    s.time +
    ' · ' +
    (s.source === 'rounds' ? '有新实验才更新' : '项目有新进度才更新') +
    (s.ai ? '并请 AI 写简报' : '');
  const api = { schedule, words };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.RoutineSchedule = api;
})(globalThis);
