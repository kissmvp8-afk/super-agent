"""The desktop app's backend: JSON lines over the stdio pipes of the app process that started it (docs/desktop.md).

    python -m super_agent.local_backend --data-dir DIR

One request per line on stdin, {"id": <int>, "method": <name>, "params": {...}}; one reply per line on stdout, {"id": ..., "result": ...}
or {"id": ..., "error": {"message": <plain Chinese>}}. Nothing else is ever written to stdout. There is no port, socket or file to
send requests to, so only the process holding the pipes (the desktop app) can make a request. The backend exits when stdin closes.

Methods (all of them record or read; none claims, plans, sends or writes a control document):
    hello                          -> {"version", "data_dir"}
    status                         -> the control state in plain words (always paused while the code gates are off)
    request.submit {folder, text}  -> records one development request as pending in the command inbox
    request.list   {folder}        -> the requests of that project folder, oldest first
"""
import argparse
import json
import sys

from . import __version__
from .local_channel import LocalChannel, LocalChannelError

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
        else:
            return {'id': ident, 'error': {'message': '不支持的操作'}}
    except LocalChannelError as error:
        return {'id': ident, 'error': {'message': str(error)}}
    except Exception as error:   # never a traceback or private text on stdout; the type only, on stderr
        print('local_backend: %s in %s' % (type(error).__name__, method), file=sys.stderr, flush=True)
        return {'id': ident, 'error': {'message': GENERIC_ERROR}}
    return {'id': ident, 'result': result}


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
