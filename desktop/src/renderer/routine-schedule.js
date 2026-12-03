'use strict';
(function (root) {
  const DAYS = '日一二三四五六';

  // Hours and minutes in requests can be written as 9, 九, 十五 or 零五.
  function clockNumber(value) {
    if (!value) return 0;
    const digits = value.replace(/[零〇一二两三四五六七八九]/g, (c) =>
      String('零一二三四五六七八九'.indexOf(c.replace('两', '二').replace('〇', '零'))),
    );
    const tens = digits.match(/^(\d?)十(\d?)$/);
    return tens ? Number(tens[1] || 1) * 10 + Number(tens[2] || 0) : Number(digits);
  }

  function schedule(goal, input = {}) {
    const weekly = goal.match(/(?:每周|每星期)([一二三四五六日天])/);
    const clock = goal.match(
      /(凌晨|上午|早上|中午|下午|晚上|每晚|每早)?\s*([\d零〇一二两三四五六七八九十]+)[点时:：](半|一刻|三刻|[\d零〇一二两三四五六七八九十]+)?/,
    );
    let hour = clock ? clockNumber(clock[2]) : 9;
    const minutes = { 半: 30, 一刻: 15, 三刻: 45 }[clock?.[3]] ?? clockNumber(clock?.[3]);
    if (hour < 12 && (['下午', '晚上', '每晚'].includes(clock?.[1]) || (clock?.[1] === '中午' && hour <= 5)))
      hour += 12;
    if (hour === 12 && clock?.[1] === '凌晨') hour = 0;
    const time = input.time ?? [hour, minutes].map((n) => String(n).padStart(2, '0')).join(':');
    const period =
      input.period ?? (/工作日/.test(goal) ? 'weekdays' : /每天|每日|每晚|每早/.test(goal) ? 'daily' : 'weekly');
    const day = input.day ?? (weekly ? DAYS.indexOf(weekly[1].replace('天', '日')) : 5);
    const source = input.source ?? (/新论文|论文更新|外部巡检|仓库更新|依赖漏洞|CVE|arxiv|github\s*监控/i.test(goal) ? 'external' : /训练|实验|指标|研究轮次|奖励/.test(goal) ? 'rounds' : 'project');
    if (
      !['daily', 'weekdays', 'weekly'].includes(period) ||
      !Number.isInteger(day) ||
      day < 0 ||
      day > 6 ||
      !/^([01]\d|2[0-3]):[0-5]\d$/.test(time) ||
      !['rounds', 'project', 'external'].includes(source)
    )
      throw new Error('请确认检查日期、时间和要看的变化');
    if (input.ai !== undefined && typeof input.ai !== 'boolean') throw new Error('请确认是否要 AI 写简报');
    // 'work': at the time it opens a new request and starts it under the routine approval (routine-work.js), instead of a report.
    const action = input.action ?? (WORK.test(goal) ? 'work' : 'report');
    if (!['report', 'work'].includes(action)) throw new Error('请确认到点是出报告还是开工');
    return {
      period,
      day,
      time,
      source,
      ai: input.ai ?? (source === 'project' || /请\s*AI|解释|分析|写.*简报/i.test(goal)),
      ...(action === 'work' ? { action } : {}),
    };
  }

  // Words that ask for work to be done, not only looked at: 「有更新就升级并开 PR」「每晚跑测试，挂了就修」.
  const WORK = /开\s*(?:个\s*)?PR|合并请求|pull\s*request|(?:就|并|然后|自动|顺手)(?:升级|修复|修掉|修好|改掉|补上|开工)|挂了就修/i;

  const words = (s) =>
    s.action === 'work' ? when(s) + ' · 到点新建一条需求并开工（要你先批准一次范围，做完只开合并请求）' :
    when(s) +
    ' · ' +
    (s.source === 'external' ? '有新论文/仓库或漏洞才更新' : s.source === 'rounds' ? '有新实验才更新' : '项目有新进度才更新') +
    (s.ai ? '并请 AI 写简报' : '');
  const when = (s) =>
    (s.period === 'daily' ? '每天' : s.period === 'weekdays' ? '每个工作日' : '每周' + DAYS[s.day]) +
    ' ' +
    s.time;
  const api = { schedule, words };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.RoutineSchedule = api;
})(globalThis);
