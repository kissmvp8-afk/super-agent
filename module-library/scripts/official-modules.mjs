// Each function ships by itself as a CommonJS module. Keep dependencies inside the function.
export function toCsv(rows) {
  function cell(value) {
    if (value == null) return '';
    if (!['string', 'number', 'boolean'].includes(typeof value)) throw TypeError('需要标量单元格');
    const text = String(value);
    return /[",\r\n]/.test(text) ? '"' + text.replaceAll('"', '""') + '"' : text;
  }
  return rows.map(row => row.map(cell).join(',')).join('\r\n');
}

export function singleFlight(load) {
  const pending = new Map();
  return function get(key) {
    if (!pending.has(key)) {
      const task = Promise.resolve().then(() => load(key)).finally(() => pending.delete(key));
      pending.set(key, task);
    }
    return pending.get(key);
  };
}

export async function mapLimit(items, limit, work) {
  if (!Number.isSafeInteger(limit) || limit < 1) throw RangeError('并发数须为正整数');
  const results = [];
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const i = next++;
      try {
        results[i] = await work(items[i], i);
      } catch (error) {
        next = items.length;
        throw error;
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

export function paginate(items, page, size) {
  if (![page, size].every(n => Number.isSafeInteger(n) && n > 0)) throw RangeError('页码和页长须为正整数');
  const start = (page - 1) * size;
  const totalPages = Math.ceil(items.length / size);
  return { items: items.slice(start, start + size), totalPages, hasNext: page < totalPages };
}

export function mergeById(current, incoming) {
  const rows = new Map();
  for (const list of [current, incoming]) {
    for (const row of list) {
      if (!(typeof row?.id === 'string' && row.id.trim()) && !Number.isSafeInteger(row?.id)) {
        throw TypeError('记录须有非空字符串或整数 id');
      }
      rows.set(row.id, row);
    }
  }
  return [...rows.values()];
}

export const modules = [
  { fn: toCsv, name: 'CSV 文本导出', tags: ['CSV', '导出', 'JavaScript'],
    summary: '将二维标量数组转为 CSV，按需引用双引号、逗号与换行。仅做文本编码，表格软件打开前需另行处理不可信公式。',
    example: 'toCsv([["a,b", 0], [null, false]])', criteria: ['含逗号的字段整体加引号，内部双引号翻倍。', '行间使用 CRLF，空值留空，保留 0 和 false。'] },
  { fn: singleFlight, name: '合并同键并发请求', tags: ['异步', '去重', 'JavaScript'],
    summary: '相同键共享正在执行的 Promise，结算后清除。键须包含影响读取结果的全部上下文。',
    example: 'const get = singleFlight(async key => key.toUpperCase());\nconsole.log(get("a") === get("a"));',
    criteria: ['同时读取同一键只调用一次加载函数。', '不同键独立，失败后可重试，成功结果不缓存。'] },
  { fn: mapLimit, name: '限并发批处理', tags: ['并发', '批处理', 'JavaScript'],
    summary: '限制同时运行的异步任务数，按输入顺序返回结果。首个失败会停止派发新任务，已启动的任务继续运行。',
    example: 'mapLimit([3, 1, 2], 2, async n => n * 2).then(console.log);',
    criteria: ['并发数不超过指定正整数。', '完成顺序不同仍返回原顺序，空输入返回空数组。'] },
  { fn: paginate, name: '内存列表分页', tags: ['分页', '列表', 'JavaScript'],
    summary: '按从 1 开始的页码提取数组切片，同时返回总页数与下一页标记。',
    example: 'paginate(["a", "b", "c"], 2, 2)', criteria: ['尾页只含剩余元素，越界页为空。', '页码和页长拒绝零、负数和小数。'] },
  { fn: mergeById, name: '按 ID 合并增量列表', tags: ['增量', '去重', 'JavaScript'],
    summary: '按 id 整条替换记录并保留首次出现顺序，返回新数组。字符串和整数键分别匹配，记录对象仍与输入共享。',
    example: 'mergeById([{id: 1, v: 0}], [{id: 1, v: 2}, {id: 3}])',
    criteria: ['重复 id 采用最后一条记录，新增 id 追加到末尾。', '缺失 id 时抛错，原数组不变。'] },
];
