#!/bin/bash
# CI (Linux): when a window test ends in 「Target crashed」, say where the page's process fell over.
#   crash-stack.sh keep   before the window tests: processes started from here on leave a core file in $CORES
#   crash-stack.sh show   after a failure: the stack of each core. Electron ships without symbols, so the frames are printed as offsets from
#                         where the program was loaded; look them up in electron-v<version>-linux-x64-symbols.zip (Electron's own release page).
CORES=${CORES:-/tmp/cores}
case $1 in
  keep)
    mkdir -p "$CORES"
    sudo sysctl -q -w "kernel.core_pattern=$CORES/core.%e.%p"
    sudo prlimit --core=unlimited --pid "$PPID"   # the runner itself: every later step inherits it
    ;;
  show)
    ls "$CORES"/core.* > /dev/null 2>&1 || { echo 'no process crashed'; exit 0; }
    command -v gdb > /dev/null || { sudo apt-get update -q; sudo apt-get install -y -q gdb; } > /dev/null 2>&1
    python3 - "$CORES" "${ELECTRON:-node_modules/electron/dist/electron}" << 'PY'
import glob, os, re, subprocess, sys
for core in sorted(glob.glob(sys.argv[1] + '/core.*')):
    print('==', core)
    out = subprocess.run(['gdb', '-q', '-batch', '-ex', 'info proc mappings', '-ex', 'bt 60', '-ex', 'x/512gx $sp', sys.argv[2], core],
                         capture_output=True, text=True, errors='replace').stdout
    maps = [(int(m[1], 16), int(m[2], 16)) for m in re.finditer(r'^\s*0x(\w+)\s+0x(\w+)\s.*/electron$', out, re.M)]
    if not maps: print(out[-4000:]); continue
    base, top = min(a for a, _ in maps), max(b for _, b in maps)
    inside = lambda text: ['0x%x' % (a - base) for a in (int(x, 16) for x in re.findall(r'0x([0-9a-f]+)', text)) if base <= a < top]
    print('\n'.join(l for l in out.splitlines() if re.match(r'Core was|Program terminated', l)))
    for l in out.splitlines():
        if l.startswith('#'): print(l, *['electron+' + a for a in inside(l)[:1]])
    print('on the stack:', *[a for l in out.splitlines() if re.match(r'0x[0-9a-f]+:', l) for a in inside(l.split(':', 1)[1])])
PY
    ;;
esac
