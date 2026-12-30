"""Optional Linux SQLite VFS for rehearsal files opened through directory FDs.

SQLite's normal Unix xFullPathname resolves /proc/self/fd back to mutable names.
This VFS preserves the descriptor path; all other operations remain SQLite's
Unix implementation, including its O_NOFOLLOW opens of DB/journal/WAL/SHM files.
No library from a different SQLite instance is loaded and no VFS is made default.
Unsupported interpreters fail closed. Ordinary production paths use connect
unchanged. The caller must keep the directory FD alive until every DB is closed.

Private, installation-owned directories remain the trust boundary: this is not
a sandbox against another process with the same uid that can alter open inodes.
"""
import os
import re
import sqlite3
import stat
import sys
import threading

_NAME = 'super_agent_dirfd_v1'
_URI = re.compile(r'file:(/proc/self/fd/([0-9]+)/([A-Za-z0-9_.-]+))\?mode=(ro|rw|rwc)&vfs=' + _NAME + r'\Z')
_registration = None
_mutex = threading.Lock()


def require_vfs():
    """Register with the SQLite library actually used by this interpreter."""
    global _registration
    with _mutex:
        if _registration is not None:
            return
        import ctypes as C
        import _sqlite3
        try:
            if sys.platform != 'linux' or sqlite3.sqlite_version_info < (3, 31, 0):
                raise ValueError()
            # A statically bundled _sqlite3 may not expose these symbols. Never
            # load an unrelated system libsqlite3 and pretend it protects Python.
            library = C.CDLL(_sqlite3.__file__)
            class VFS(C.Structure):
                _fields_ = [('iVersion', C.c_int), ('szOsFile', C.c_int), ('mxPathname', C.c_int),
                            ('pNext', C.c_void_p), ('zName', C.c_char_p), ('pAppData', C.c_void_p)] + [
                    (name, C.c_void_p) for name in (
                        'xOpen', 'xDelete', 'xAccess', 'xFullPathname', 'xDlOpen', 'xDlError', 'xDlSym',
                        'xDlClose', 'xRandomness', 'xSleep', 'xCurrentTime', 'xGetLastError',
                        'xCurrentTimeInt64', 'xSetSystemCall', 'xGetSystemCall', 'xNextSystemCall')]
            library.sqlite3_vfs_find.argtypes = [C.c_char_p]
            library.sqlite3_vfs_find.restype = C.POINTER(VFS)
            library.sqlite3_vfs_register.argtypes = [C.POINTER(VFS), C.c_int]
            library.sqlite3_vfs_register.restype = C.c_int
            base = library.sqlite3_vfs_find(b'unix')
            if not base or base.contents.iVersion != 3:
                raise ValueError()
            vfs = VFS.from_buffer_copy(base.contents)
            name = C.create_string_buffer(_NAME.encode())
            vfs.pNext, vfs.zName = None, C.cast(name, C.c_char_p)
            callback_type = C.CFUNCTYPE(C.c_int, C.POINTER(VFS), C.c_char_p, C.c_int, C.c_void_p)

            @callback_type
            def full_path(_vfs, path, size, output):
                try:
                    if (not path or re.fullmatch(rb'/proc/self/fd/[0-9]+/[A-Za-z0-9_.-]+', path) is None
                            or path.rsplit(b'/', 1)[1] in (b'.', b'..') or len(path) + 1 > size):
                        return 14  # SQLITE_CANTOPEN
                    C.memmove(output, path + b'\0', len(path) + 1)
                    return 0
                except BaseException:
                    return 14

            vfs.xFullPathname = C.cast(full_path, C.c_void_p).value
            if library.sqlite3_vfs_register(C.byref(vfs), 0) != 0:
                raise ValueError()
            # C keeps pointers to both the struct and callback for process life.
            _registration = library, vfs, name, full_path
        except (AttributeError, OSError, ValueError):
            raise ValueError('rehearsal needs Linux /proc and dynamically linked SQLite 3.31+; no path fallback') from None


def _check_files(descriptor, filename):
    if not os.path.isdir('/proc/self/fd') or not stat.S_ISDIR(os.fstat(descriptor).st_mode):
        raise ValueError('live directory descriptor required')
    for suffix in ('', '-journal', '-wal', '-shm'):
        try:
            info = os.stat(filename + suffix, dir_fd=descriptor, follow_symlinks=False)
        except FileNotFoundError:
            continue
        if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_uid != os.geteuid():
            raise ValueError('SQLite file must be a regular owned file with one link')


def database_uri(descriptor, filename, *, readonly=False):
    require_vfs()
    if re.fullmatch(r'[A-Za-z0-9_.-]+', filename) is None or filename in ('.', '..'):
        raise ValueError('one SQLite filename required')
    _check_files(descriptor, filename)
    return 'file:/proc/self/fd/%d/%s?mode=%s&vfs=%s' % (
        descriptor, filename, 'ro' if readonly else 'rwc', _NAME)


def connect(path, **options):
    """Normal sqlite3.connect, or an explicitly generated confined URI."""
    match = _URI.fullmatch(str(path))
    if match is None:
        return sqlite3.connect(path, **options)
    require_vfs()
    _check_files(int(match[2]), match[3])
    database = sqlite3.connect(str(path), uri=True, **options)
    if database.execute('PRAGMA database_list').fetchone()[2] != match[1]:
        database.close()
        raise ValueError('SQLite did not preserve the directory descriptor')
    return database
