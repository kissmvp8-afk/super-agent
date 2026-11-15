"""A control-document writer in a SEPARATE PROCESS, for tests of the control lock (super_agent/control_lock.py).

It reports every step on stdout, one word per line, so a test can synchronize on it instead of sleeping:
    started   the process runs and has imported the lock code
    blocked   a NON-BLOCKING attempt at the exclusive lock found it held (a fact, not a guess from timing)
    free      that attempt found it free (it released it again at once)
    waiting   it now waits for the exclusive lock (bounded by `timeout`)
    written   it held the lock and replaced the control document through the locked directory
    refused   the lock or the directory could not be used (the reason follows on the same line)
Every wait, in the child and in the test, is bounded; a probe that is still running at cleanup is killed.
"""
import json
import os
from pathlib import Path
import select
import subprocess
import sys
import time

REPOSITORY = Path(__file__).resolve().parents[1]
CHILD = r'''
import json, sys
from super_agent import control_lock, stable_lock
from super_agent.planning_hold import PlanningHoldDenied
from tests.run_control import write_control
directory, document, timeout = sys.argv[1], json.loads(sys.argv[2]), float(sys.argv[3])
print('started', flush=True)
try:
    with stable_lock.held(directory, purpose=control_lock.PURPOSE, exclusive=True, timeout=0, create=True):
        print('free', flush=True)
except stable_lock.LockUnavailable as error:
    print('blocked' if 'held by someone else' in str(error) else 'refused ' + str(error), flush=True)
print('waiting', flush=True)
try:
    write_control(directory, document, timeout=timeout)
    print('written', flush=True)
except PlanningHoldDenied as error:
    print('refused ' + str(error), flush=True)
'''


class Writer:
    def __init__(self, test, control_dir, document, *, timeout=20):
        self.lines = []
        self.process = subprocess.Popen(
            [sys.executable, '-c', CHILD, str(control_dir), json.dumps(document), str(timeout)],
            stdout=subprocess.PIPE, stderr=subprocess.PIPE, cwd=str(REPOSITORY),
            env=dict(os.environ, PYTHONPATH=str(REPOSITORY), PYTHONDONTWRITEBYTECODE='1'))
        self._fd, self._buffer = self.process.stdout.fileno(), b''
        test.addCleanup(self.close)

    def next_line(self, timeout):
        """The next reported word, or None if none arrives within `timeout` seconds (bounded; never waits longer)."""
        deadline = time.monotonic() + timeout
        while b'\n' not in self._buffer:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                return None
            ready, _, _ = select.select([self._fd], [], [], remaining)
            if not ready:
                return None
            chunk = os.read(self._fd, 4096)
            if not chunk:   # the process ended
                if not self._buffer:
                    return None
                self._buffer += b'\n'
            self._buffer += chunk
        line, self._buffer = self._buffer.split(b'\n', 1)
        line = line.decode('utf-8', 'replace').strip()
        if line:
            self.lines.append(line)
        return line or self.next_line(max(0.0, deadline - time.monotonic()))

    def expect(self, word, timeout=20):
        """Wait (bounded) until `word` is reported; fail with everything seen so far otherwise."""
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            line = self.next_line(max(0.0, deadline - time.monotonic()))
            if line is None:
                break
            if line.split()[0] == word:
                return line
        raise AssertionError('probe did not report %r within %ss; saw %r; stderr %r'
                             % (word, timeout, self.lines, self.stderr_so_far()))

    def silent_for(self, seconds):
        """True when nothing at all is reported for `seconds` (a bounded check that the writer is still blocked)."""
        return self.next_line(seconds) is None

    def finish(self, timeout=20):
        try:
            return self.process.wait(timeout)
        finally:
            self.close()

    def stderr_so_far(self):
        if self.process.poll() is None:
            return ''
        return self.process.stderr.read().decode('utf-8', 'replace')

    def close(self):
        if self.process.poll() is None:
            self.process.kill()
            self.process.wait(10)
        for stream in (self.process.stdout, self.process.stderr):
            if stream and not stream.closed:
                stream.close()


HOLDER = r'''
import sys
from super_agent import stable_lock
directory, purpose, timeout = sys.argv[1], sys.argv[2], float(sys.argv[3])
with stable_lock.held(directory, purpose=purpose, exclusive=True, timeout=timeout, create=True):
    print('held', flush=True)
    sys.stdin.readline()   # released when the test writes a line (or closes stdin)
print('released', flush=True)
'''


class Holder(Writer):
    """A separate process that holds the EXCLUSIVE lock of `directory` until release() is called; reports 'held' and 'released'."""

    def __init__(self, test, directory, *, purpose='control', timeout=20):
        self.lines = []
        self.process = subprocess.Popen(
            [sys.executable, '-c', HOLDER, str(directory), purpose, str(timeout)],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, cwd=str(REPOSITORY),
            env=dict(os.environ, PYTHONPATH=str(REPOSITORY), PYTHONDONTWRITEBYTECODE='1'))
        self._fd, self._buffer = self.process.stdout.fileno(), b''
        test.addCleanup(self.close)

    def release(self):
        self.process.stdin.write(b'go\n')
        self.process.stdin.flush()

    def close(self):
        if self.process.stdin and not self.process.stdin.closed:
            self.process.stdin.close()
        super().close()
