"""The four decisions frozen with a professional outline, and the check of that exact contract."""
FIELDS = {'architecture': '架构', 'interfaces': '接口', 'data': '数据结构', 'stack': '技术选型'}

PLANNING = (
    '\n专业模式已开启。在大纲 JSON 中加入 professional 对象，恰好含 architecture、interfaces、data、stack 四个字符串。'
    '分别给出这个项目具体的架构、接口、数据结构、技术选型，每条决定单独一行。逐字保留用户指定的约束，'
    '由你补齐其他决定，写清可检查的结果。一项确实不涉及时写明原因。已有的用户决定不能改。'
)


REVIEW = ('在同一 REVIEW_JSON 中加入 constraints 数组，逐项给出 {id,result,evidence}。'
          '从当前固定版本的代码或实测核对每条约束，result 为 pass 或 fail。pass 必须附 file（相对路径）和 quote（文件中连续的原文，最多 600 字）。'
          '不属本模块写 outside，并给出 owner（负责模块的序号，从 1 开始）及理由。'
          '证据注明具体文件、接口字段、测试结果和理由。另给 report 对象，added、changed、removed 分别写接口新增、改动、删除；'
          'covered 和 uncovered 写已测和未测的范围。没有就明确写无；没有运行测试不能写已通过。')


MAX_TEXT, MAX_LINES, MAX_LINE = 6000, 12, 1200


def fitted(text):
    """An AI's own decisions made to fit: a line too long goes on in the next one, more than MAX_LINES lines share lines. Every word is
    kept as long as it fits in MAX_TEXT, since each line is checked later against the code."""
    lines = []
    for line in (line.strip() for line in text.splitlines()):
        while len(line) > MAX_LINE:
            at = max(line.rfind(mark, 0, MAX_LINE) for mark in '。；;，, ') + 1 or MAX_LINE
            lines.append(line[:at].strip())
            line = line[at:].strip()
        if line:
            lines.append(line)
    while len(lines) > MAX_LINES:   # the two neighbours that are shortest together become one line
        at = min(range(len(lines) - 1), key=lambda n: len(lines[n]) + len(lines[n + 1]))
        lines[at:at + 2] = [lines[at] + '；' + lines[at + 1]]
    return '\n'.join(line[:MAX_LINE] for line in lines)[:MAX_TEXT].strip()


def entry(text, source, label, error):
    if source not in ('ai', 'user') or not isinstance(text, str) or not text.strip():
        raise error(label + '需要写明决定')
    if len(text) > MAX_TEXT:
        raise error(label + '太长了（现在 %d 字，最多 %d 字）' % (len(text), MAX_TEXT))
    lines = [line.strip() for line in text.splitlines() if line.strip()]
    if len(lines) > MAX_LINES or any(len(line) > MAX_LINE for line in lines):
        raise error(label + '最多 %d 条，每条最多 %d 字' % (MAX_LINES, MAX_LINE))
    return {'text': '\n'.join(lines), 'source': source}


def authored(value, error):
    if not isinstance(value, dict) or set(value) - set(FIELDS):
        raise error('专业约束的栏目不对')
    return {key: entry(text, 'user', FIELDS[key], error) for key, text in value.items()}


def sections(value, error, *, planner=False, previous=None):
    supplied = {k for k, v in (previous or {}).items() if v.get('source') == 'user'} if planner else set()
    if not isinstance(value, dict) or set(value) - set(FIELDS) or (set(value) | supplied) != set(FIELDS):
        raise error('请让规划 AI 补齐架构、接口、数据结构和技术选型，再确认大纲')
    result = {}
    for key, label in FIELDS.items():
        prior = (previous or {}).get(key)
        if planner and prior and prior['source'] == 'user':
            result[key] = prior
            continue
        item = value[key]
        if planner:
            text = item.get('text') if isinstance(item, dict) else item
            text = fitted(text) if isinstance(text, str) else text
            source = 'ai'
        elif isinstance(item, dict) and set(item) == {'text', 'source'}:
            text, source = item['text'], item['source']
        else:
            raise error(label + '的内容不完整')
        result[key] = entry(text, source, label, error)
    return result


def constraints(outline):
    for key, section in outline.get('professional', {}).items():
        for n, text in enumerate(section['text'].splitlines(), 1):
            yield '%s.%d' % (key, n), '%s约束第 %d 条' % (FIELDS[key], n), text


def review(value, outline, idx):
    """Missing, duplicate or unsubstantiated verdicts go back to the writer like any other must-fix."""
    rows = value.get('constraints')
    rows = rows if isinstance(rows, list) else []
    problems, passed = [], []
    for key, label, text in constraints(outline):
        hits = [r for r in rows if isinstance(r, dict) and r.get('id') == key]
        row = hits[0] if len(hits) == 1 else {}
        evidence = row.get('evidence')
        evidence = evidence.strip()[:400] if isinstance(evidence, str) else ''
        verdict = row.get('result')
        if verdict == 'pass' and row.get('verified') is not True:
            verdict, evidence = 'fail', '引用的代码与本次检查的版本不符，请给出文件和可核对的原文'
        if verdict == 'outside':
            owner = row.get('owner')
            if type(owner) is not int or not 1 <= owner <= len(outline['modules']) or owner == idx + 1:
                verdict, evidence = 'fail', '请核对本模块，或指出具体由哪个其他模块实现'
        if verdict == 'pass' and evidence:
            passed.append(key)
        if verdict not in ('pass', 'outside') or not evidence:
            problems.append('%s「%s」：%s' % (label, text, evidence or '缺少本模块对应的复核证据'))
    report = value.get('report')
    fields = ('added', 'changed', 'removed', 'covered', 'uncovered')
    if not isinstance(report, dict) or any(not isinstance(report.get(k), str) or
                                            not report[k].strip() for k in fields):
        problems.append('专业汇报缺少接口新增、改动、删除或测试覆盖、未覆盖的说明')
        report = None
    else:
        report = {k: report[k].strip()[:1200] for k in fields}
        report['passed'] = passed
    return problems, report
