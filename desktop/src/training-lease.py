"""Enforce the approved duration on a rented Unix machine, even while the desktop sleeps."""
import os
import signal
import subprocess
import sys
import time
from pathlib import Path


def main():
    job = Path(__file__).resolve().parent
    payload = job / "run.sh"
    started = time.monotonic()
    process = subprocess.Popen(["sh", str(payload)], start_new_session=True)
    try:
        process.wait(timeout=float(sys.argv[1]))
    except subprocess.TimeoutExpired:
        try:
            os.killpg(process.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
        process.wait()
        (job / "expired").touch()
    finally:
        (job / "elapsed").write_text(str(round((time.monotonic() - started) * 1000)))
        (job / "done").touch()


if __name__ == "__main__":
    main()
