"""The desktop app's backend: JSON lines over the stdio pipes of the app process that started it (docs/desktop.md).

    python -m super_agent.local_backend --data-dir DIR

One request per line on stdin, {"id": <int>, "method": <name>, "params": {...}}; one reply per line on stdout, {"id": ..., "result": ...}
or {"id": ..., "error": {"message": <plain Chinese>}}. Nothing else is ever written to stdout. There is no port, socket or file to
send requests to, so only the process holding the pipes (the desktop app) can make a request. The backend exits when stdin closes.

Methods (all of them record or read; none runs an AI, claims, sends or writes a control document; the app runs the planning AI):
    hello                          -> {"version", "data_dir"}
    status                         -> the control state in plain words (always paused while the code gates are off)
    request.submit {folder, text}  -> records one development request as pending in the command inbox
    request.list   {folder}        -> the requests of that project folder, oldest first, each with its outline status
    outline.state  {folder, request}                      -> latest outline version, version count, second opinion, approval
    outline.prompt {folder, request, kind[, note]}        -> the prompt for the planning AI (kind: draft, revise, critique)
    outline.store  {folder, request, kind, provider, output} -> parse the AI's answer; a new version, or a second opinion
    outline.edit   {folder, request, outline}             -> the user's own edit as a new version
    outline.approve {folder, request, version, digest}    -> freeze exactly that version (docs/desktop-planning-design.md)
"""
import argparse
import json
import sys

from . import __version__
from . import local_planner
from .local_channel import LocalChannel, LocalChannelError
from .outline_plans import OutlineError, OutlineLedger

MAX_LINE = 256 * 1024
GENERIC_ERROR = '出了点问题，请重试；如果一直这样，请重启软件'


def handle(channel, request):
    """One request (already parsed) -> the reply dict."""
    if type(request) is not dict or type(request.get('id')) is not int or type(request.get('method')) is not str:
        return {'id': None, 'error': {'message': '请求格式不对'}}
    ident, method, params = request['id'], request['method'], request.get('params', {})
    if type(params) is not dict:
        return {'id': ident, 'error': {'message': '请求格式不对'}}
    try:
        if method == 'hello':
            result = {'version': __version__, 'data_dir': str(channel.data_dir)}
        elif method == 'status':
            result = channel.status()
        elif method == 'request.submit':
            result = channel.submit(params.get('folder'), params.get('text'))
        elif method == 'request.list':
            result = channel.requests(params.get('folder'))
            with _ledger(channel) as ledger:
                for item in result:
                    latest = ledger.version(item['id'])
                    item['outline'] = {'versions': latest['version'] if latest else 0, 'approved': ledger.approval(item['id']) is not None}
        elif method.startswith('outline.'):
            result = _outline(channel, method, params)
        else:
            return {'id': ident, 'error': {'message': '不支持的操作'}}
    except (LocalChannelError, OutlineError) as error:
        return {'id': ident, 'error': {'message': str(error)}}
    except Exception as error:   # never a traceback or private text on stdout; the type only, on stderr
        print('local_backend: %s in %s' % (type(error).__name__, method), file=sys.stderr, flush=True)
        return {'id': ident, 'error': {'message': GENERIC_ERROR}}
    return {'id': ident, 'result': result}


class _ledger:
    """The outline ledger next to the inbox, opened per request (one connection per call; SQLite serializes writers)."""

    def __init__(self, channel):
        self.ledger = OutlineLedger(channel.data_dir / 'outlines.sqlite')

    def __enter__(self):
        return self.ledger

    def __exit__(self, *exc):
        self.ledger.close()


def _outline(channel, method, params):
    folder = params.get('folder')
    request = channel.request(folder, params.get('request'))
    with _ledger(channel) as ledger:
        if method == 'outline.state':
            return ledger.summary(request['id'])
        if method == 'outline.prompt':
            kind = params.get('kind')
            if kind == 'draft':
                return {'prompt': local_planner.draft_prompt(request['text'], folder)}
            latest = ledger.version(request['id'])
            if latest is None:
                raise OutlineError('还没有大纲')
            if kind == 'revise':
                note = params.get('note') or ''
                if type(note) is not str or len(note) > 2000:
                    raise OutlineError('补充的话太长了（最多 2000 个字）')
                return {'prompt': local_planner.revise_prompt(request['text'], folder, latest['outline'], note), 'version': latest['version']}
            if kind == 'critique':
                return {'prompt': local_planner.critique_prompt(request['text'], latest['outline']), 'version': latest['version']}
            raise OutlineError('不支持的操作')
        if method == 'outline.store':
            kind, provider, output = params.get('kind'), params.get('provider'), params.get('output')
            if type(provider) is not str or not provider or len(provider) > 32:
                raise OutlineError('不支持的操作')
            if kind in ('draft', 'revise'):
                return ledger.add_version(request['id'], local_planner.parse_outline(output), author='ai', provider=provider)
            if kind == 'critique':
                version = params.get('version')
                if type(version) is not int:
                    raise OutlineError('不支持的操作')
                return ledger.add_critique(request['id'], version, local_planner.parse_suggestions(output), provider=provider)
            raise OutlineError('不支持的操作')
        if method == 'outline.edit':
            return ledger.add_version(request['id'], params.get('outline'), author='user')
        if method == 'outline.approve':
            version, digest = params.get('version'), params.get('digest')
            if type(version) is not int or type(digest) is not str:
                raise OutlineError('不支持的操作')
            return ledger.approve(request['id'], version, digest)
    raise OutlineError('不支持的操作')


def serve(channel, stdin, stdout):
    while True:
        line = stdin.readline(MAX_LINE + 1)
        if not line:
            return 0
        if len(line) > MAX_LINE:
            reply = {'id': None, 'error': {'message': '内容太长了'}}
            while line and not line.endswith('\n'):   # discard the rest of the over-long line
                line = stdin.readline(MAX_LINE + 1)
        elif not line.strip():
            continue
        else:
            try:
                reply = handle(channel, json.loads(line))
            except ValueError:
                reply = {'id': None, 'error': {'message': '请求格式不对'}}
        stdout.write(json.dumps(reply, ensure_ascii=False) + '\n')
        stdout.flush()


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    parser.add_argument('--data-dir', required=True)
    arguments = parser.parse_args(argv)
    try:
        channel = LocalChannel(arguments.data_dir)
    except LocalChannelError as error:
        print('local_backend: ' + str(error), file=sys.stderr)
        return 2
    stdin = open(sys.stdin.fileno(), 'r', encoding='utf-8', errors='replace', newline='\n', closefd=False)
    stdout = open(sys.stdout.fileno(), 'w', encoding='utf-8', newline='\n', closefd=False)
    return serve(channel, stdin, stdout)


if __name__ == '__main__':
    sys.exit(main())
