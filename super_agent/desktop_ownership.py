"""Lifetime lock for the desktop's existing private directories and their writer processes.

The primary holds a RESERVED SQLite file lock. A delegated child pins its session
with a read transaction; the next primary needs EXCLUSIVE before it can start.
The lock database has no business data, lease expiry or work-step counters.
"""
from contextlib import contextmanager
import ctypes
import os
from pathlib import Path
import signal
import sqlite3
import subprocess
import sys
import time
import uuid


LOCK = '.desktop-owner.sqlite'
MARKS = '.desktop-writers'
CONTROLS = '.desktop-writer-control'
BUSY = '上一次写入还在收尾，完成后可以继续。'
UNCERTAIN = '上一次的写入程序异常退出，无法确认工作副本已空闲。请重启电脑后再打开，原有文件已保留。'


def boot_id():
    """Use kernel boot identities. A clock adjustment or PID reuse is not proof of a reboot."""
    if sys.platform.startswith('linux'):
        value = Path('/proc/sys/kernel/random/boot_id').read_text().strip()
    elif sys.platform == 'darwin':
        value = subprocess.check_output(['/usr/sbin/sysctl', '-n', 'kern.bootsessionuuid'], text=True).strip()
    elif os.name == 'nt':
        data = ctypes.create_string_buffer(64)
        used = ctypes.c_ulong()
        # SystemBootEnvironmentInformation begins with the current boot's GUID.
        status = ctypes.windll.ntdll.NtQuerySystemInformation(90, data, len(data), ctypes.byref(used))
        if status != 0 or used.value < 16:
            raise OSError('无法读取本次开机的标识')
        value = str(uuid.UUID(bytes_le=data.raw[:16]))
    else:
        raise OSError('无法读取本次开机的标识')
    return str(uuid.UUID(value))


def check_marks(root):
    folder = root / MARKS
    if folder.is_symlink():
        raise ValueError(UNCERTAIN)
    if not folder.exists():
        return
    boot = boot_id()
    for mark in folder.iterdir():
        # A truncated/unrecognized receipt is never automatic permission to reset.
        saved = mark.name.split('.')
        if (len(saved) != 2 or any(str(uuid.UUID(value)) != value for value in saved)
                or saved[0] == boot or not mark.is_file() or mark.is_symlink()):
            raise RuntimeError(UNCERTAIN)
        mark.unlink()  # only our own receipt, proven to belong to a previous OS boot


def legacy_cleared(root):
    marker = root / '.legacy-writer-boot'
    boot = boot_id()
    try:
        with marker.open('x', encoding='ascii') as saved:
            saved.write(boot)
    except FileExistsError:
        return not marker.is_symlink() and str(uuid.UUID(marker.read_text(encoding='ascii'))) != boot
    return False


@contextmanager
def connection(root, session=None):
    file = root / LOCK
    if file.is_symlink():
        raise ValueError('私有目录的所有权文件不能是链接')
    if session:
        db = sqlite3.connect(file.as_uri() + '?mode=ro', uri=True, timeout=0, isolation_level=None)
    else:
        db = sqlite3.connect(file, timeout=0, isolation_level=None)
    try:
        if db.execute('PRAGMA journal_mode').fetchone()[0] != 'delete':
            raise ValueError('私有目录的所有权记录无法核实')
        if session:
            db.execute('BEGIN')
            row = db.execute('SELECT id FROM desktop_session WHERE singleton=1').fetchone()
            if row != (session,):
                raise ValueError('工作副本的所有者已变化')
            # A saved id alone does not authorize a late child after the parent
            # has exited. Only the current desktop holds a RESERVED write lock.
            probe = sqlite3.connect(file, timeout=0, isolation_level=None)
            try:
                try:
                    probe.execute('BEGIN IMMEDIATE')
                except sqlite3.OperationalError as error:
                    if 'locked' not in str(error).lower():
                        raise
                else:
                    raise ValueError('工作副本的所有者已退出')
            finally:
                probe.close()
        else:
            db.execute('BEGIN EXCLUSIVE')
            check_marks(root)
            ledger_file = root / 'work.sqlite'
            prior = db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='desktop_session'").fetchone()
            if not prior and ledger_file.is_file():
                ledger = sqlite3.connect(ledger_file.as_uri() + '?mode=ro', uri=True, timeout=0)
                try:
                    steps = ledger.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='work_steps'").fetchone()
                    if steps and ledger.execute('SELECT 1 FROM work_steps WHERE outcome IS NULL LIMIT 1').fetchone() and not legacy_cleared(root):
                        raise ValueError(UNCERTAIN)
                finally:
                    ledger.close()
            # A direct local backend is also a known writer. Publish its session
            # before serving so its own interrupted steps are recoverable on restart.
            standalone = str(uuid.uuid4())
            db.execute('CREATE TABLE IF NOT EXISTS desktop_session (singleton INTEGER PRIMARY KEY CHECK(singleton=1), id TEXT NOT NULL)')
            db.execute('INSERT OR REPLACE INTO desktop_session VALUES (1, ?)', (standalone,))
            db.execute('COMMIT')
            db.execute('BEGIN EXCLUSIVE')
            if db.execute('SELECT id FROM desktop_session WHERE singleton=1').fetchone() != (standalone,):
                raise ValueError(BUSY)
        yield
    finally:
        db.close()


def windows_job():
    """Put the supervisor into a non-breakaway Job before it can create any writers."""
    from ctypes import wintypes as w
    kernel = ctypes.WinDLL('kernel32', use_last_error=True)
    kernel.CreateJobObjectW.argtypes = [w.LPVOID, w.LPCWSTR]
    kernel.CreateJobObjectW.restype = w.HANDLE
    kernel.GetCurrentProcess.restype = w.HANDLE
    kernel.AssignProcessToJobObject.argtypes = [w.HANDLE, w.HANDLE]
    kernel.QueryInformationJobObject.argtypes = [w.HANDLE, ctypes.c_int, w.LPVOID, w.DWORD, w.LPDWORD]
    job = kernel.CreateJobObjectW(None, None)
    if not job or not kernel.AssignProcessToJobObject(job, kernel.GetCurrentProcess()):
        raise ctypes.WinError(ctypes.get_last_error())

    class Accounts(ctypes.Structure):
        _fields_ = [('times', ctypes.c_longlong * 4), ('faults', w.DWORD), ('total', w.DWORD),
                    ('active', w.DWORD), ('terminated', w.DWORD)]

    kernel.OpenProcess.argtypes = [w.DWORD, w.BOOL, w.DWORD]
    kernel.OpenProcess.restype = w.HANDLE
    kernel.IsProcessInJob.argtypes = [w.HANDLE, w.HANDLE, ctypes.POINTER(w.BOOL)]
    kernel.TerminateProcess.argtypes = [w.HANDLE, w.UINT]
    kernel.CloseHandle.argtypes = [w.HANDLE]

    def stop_members():
        size = 1024
        while True:
            members = ctypes.create_string_buffer(size)
            if kernel.QueryInformationJobObject(job, 3, members, size, None):
                break
            if ctypes.get_last_error() != 234:  # ERROR_MORE_DATA
                raise ctypes.WinError(ctypes.get_last_error())
            size *= 2
        count = w.DWORD.from_buffer(members, 4).value
        for pid in (ctypes.c_size_t * count).from_buffer(members, 8):
            if pid == os.getpid():
                continue
            handle = kernel.OpenProcess(0x1001, False, pid)  # query and terminate this job member only
            if handle:
                try:
                    member = w.BOOL()
                    if kernel.IsProcessInJob(handle, job, ctypes.byref(member)) and member.value:
                        kernel.TerminateProcess(handle, 1)
                finally:
                    kernel.CloseHandle(handle)

    def drain(stopping):
        counts = Accounts()
        while True:
            if not kernel.QueryInformationJobObject(job, 1, ctypes.byref(counts), ctypes.sizeof(counts), None):
                raise ctypes.WinError(ctypes.get_last_error())
            if counts.active <= 1:  # only this supervisor remains
                return
            stopping()
            time.sleep(0.1)
    return drain, stop_members


def adopted_children():
    pid = os.getpid()
    try:
        return [int(value) for value in Path(f'/proc/self/task/{pid}/children').read_text().split()]
    except OSError:
        # Some kernels omit CONFIG_PROC_CHILDREN. waitpid still pins every
        # descendant; enumerate direct children only to deliver a cancellation.
        children = []
        for stat in Path('/proc').glob('[0-9]*/stat'):
            try:
                fields = stat.read_text().rsplit(')', 1)[1].split()
                if int(fields[1]) == pid:
                    children.append(int(stat.parent.name))
            except (OSError, IndexError, ValueError):
                continue
        return children


def guarded_run(root, session, command, shell, parent, ticket, notify):
    # The receipt/control filenames are generated by the desktop. No command,
    # directory from a project, prompt or provider credential is stored in them.
    ticket = str(uuid.UUID(ticket))
    control = root / CONTROLS
    with connection(root, session):
        linux = sys.platform.startswith('linux')
        if linux and ctypes.CDLL(None, use_errno=True).prctl(36, 1, 0, 0, 0) != 0:  # PR_SET_CHILD_SUBREAPER
            raise OSError('无法跟踪写入程序')
        job = windows_job() if os.name == 'nt' else None
        marks = root / MARKS
        if marks.is_symlink() or control.is_symlink():
            raise ValueError(UNCERTAIN)
        marks.mkdir(mode=0o700, exist_ok=True)
        control.mkdir(mode=0o700, exist_ok=True)
        stop_file = control / (ticket + '.stop')
        boot = boot_id()
        mark = marks / (boot + '.' + ticket)
        signalled = False

        def stop(_signum, _frame):
            nonlocal signalled
            signalled = True

        if os.name == 'posix':
            signal.signal(signal.SIGTERM, stop)
            signal.signal(signal.SIGHUP, stop)
        if signalled or stop_file.exists():
            return 1
        if sys.platform == 'darwin':
            # A command can detach descendants before its own group exits.
            # Only an orderly desktop shutdown with no open ledger step retires
            # the session receipt. An abrupt exit needs proof of a later boot.
            (marks / (boot + '.' + session)).touch(mode=0o600)
        mark.touch(mode=0o600, exist_ok=False)  # before spawn, even a hard-killed supervisor leaves evidence
        try:
            child = subprocess.Popen(command, shell=shell, start_new_session=os.name == 'posix')
        except OSError as error:
            mark.unlink()  # creation failed; no writer was started
            if isinstance(error, FileNotFoundError):
                (control / (ticket + '.missing')).touch(mode=0o600)
            raise
        if notify:
            (control / (ticket + '.ran')).touch(mode=0o600)
        stopping_at = None

        def stopping():
            nonlocal stopping_at
            if stopping_at is None and (signalled or stop_file.exists()):
                stopping_at = time.monotonic()
            if stopping_at is None:
                return False
            if job:
                job[1]()
            else:
                sig = signal.SIGKILL if time.monotonic() - stopping_at >= 1 else signal.SIGTERM
                try:
                    os.killpg(child.pid, sig)
                except ProcessLookupError:
                    pass
                if linux:
                    # Detached orphans belong to this subreaper even after leaving the group.
                    for pid in adopted_children():
                        try:
                            os.kill(pid, sig)
                        except ProcessLookupError:
                            pass
            return True

        while True:
            try:
                code = child.wait(timeout=0.25)
                break
            except subprocess.TimeoutExpired:
                stopping()
        if linux:
            while True:
                try:
                    pid, _status = os.waitpid(-1, os.WNOHANG)
                except ChildProcessError:
                    break
                if not pid:
                    stopping()
                    time.sleep(0.1)
        elif job:
            job[0](stopping)
        else:
            while True:
                try:
                    os.killpg(child.pid, 0)
                except ProcessLookupError:
                    break
                stopping()
                time.sleep(0.1)
            # Darwin has no subreaper. After a desktop crash we cannot disprove a
            # detached descendant by inspecting the direct PID or its group.
            if os.getppid() != parent:
                return code
        mark.unlink()
        return code if code >= 0 else 128 - code


def main(argv):
    mode, folder, *args = argv
    root = Path(folder)
    if mode == 'legacy':
        return 0 if legacy_cleared(root) else 1
    if mode == 'check':
        check_marks(root)
        return 0
    if mode != 'run' or len(args) < 6:
        raise ValueError('写入程序参数不对')
    session, parent, ticket, notify, shell, *command = args
    return guarded_run(root, session, command, shell == 'shell', int(parent), ticket, notify == 'notify')


if __name__ == '__main__':
    try:
        sys.exit(main(sys.argv[1:]))
    except FileNotFoundError:
        sys.exit(127)
    except (OSError, ValueError, RuntimeError, sqlite3.Error):
        print('无法确认写入程序的所有权，已保留工作副本。', file=sys.stderr)
        sys.exit(1)
