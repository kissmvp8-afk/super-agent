"""Floor templates on the backend's side (docs/desktop-floors-research.md "模板").

A template is a small JSON file in super_agent/templates/: the steps of one kind of work, whether each step does ("do"), checks
("check") or waits for something outside ("wait"), and what each step tells the AI. The words live there, not in the code; the code
adds the fixed parts itself: the safety rules (only this folder, no git commits, read-only checks) and the exact output format its
parser reads. The build template is run by the work ledger (local_work.py) and the planner (local_planner.py); the desktop app runs
its own templates (desktop/src/templates/).
"""
import json
from pathlib import Path

KINDS = ('do', 'check', 'wait')
_DIR = Path(__file__).resolve().parent / 'templates'
_CACHE = {}


class TemplateError(ValueError):
    pass


def load(template_id):
    if template_id not in _CACHE:
        if not isinstance(template_id, str) or not template_id.isalpha() or not template_id.islower():
            raise TemplateError('没有这种模板')
        value = json.loads((_DIR / (template_id + '.json')).read_text(encoding='utf-8'))
        steps = value.get('steps') if isinstance(value, dict) else None
        if value.get('id') != template_id or type(steps) is not list or not steps:
            raise TemplateError('模板写得不对')
        ids = [s.get('id') for s in steps]
        for s in steps:
            if s.get('kind') not in KINDS or type(s.get('say')) is not dict:
                raise TemplateError('模板的步骤写得不对')
            if s['kind'] == 'check' and s.get('of') not in ids:
                raise TemplateError('模板的「查」步骤没有对应的「做」')
        _CACHE[template_id] = value
    return _CACHE[template_id]


def words(template_id, step_id, key):
    """One piece of what a step tells the AI."""
    for s in load(template_id)['steps']:
        if s['id'] == step_id:
            value = s['say'].get(key)
            if not isinstance(value, str):
                raise TemplateError('模板里没有这段话：%s.%s' % (step_id, key))
            return value
    raise TemplateError('模板里没有这一步：%s' % step_id)
