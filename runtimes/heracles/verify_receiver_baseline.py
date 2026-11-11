"""Read-only source-hash gate. Run with a specifically authorized release path."""
import argparse
import hashlib
import json
from pathlib import Path

FILES = (
    'service.py', 'task_receiver.py', 'task_assets_controller.py', 'planning_assets.py',
    'attachment_event.py', 'resource_stream.py',
    'vendor/super_agent/__init__.py', 'vendor/super_agent/asset_quarantine.py',
    'vendor/super_agent/command_inbox.py', 'vendor/super_agent/first_module.py',
    'vendor/super_agent/task_asset_requests.py',
)


def verify(release, manifest):
    expected = {}
    for line in manifest.read_text().splitlines():
        digest, name = line.split(maxsplit=1)
        expected[name.removeprefix('./')] = digest
    checks = []
    for name in FILES:
        path = release / name
        if path.is_symlink() or not path.is_file() or release.resolve() not in path.resolve().parents:
            checks.append({'file': name, 'state': 'missing_or_not_regular'})
            continue
        actual = hashlib.sha256(path.read_bytes()).hexdigest()
        checks.append({'file': name, 'state': 'match' if actual == expected.get(name) else 'mismatch',
                       'actual_sha256': actual, 'expected_sha256': expected.get(name)})
    return {'all_match': all(c['state'] == 'match' for c in checks), 'checks': checks}


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('release', type=Path)
    parser.add_argument('--manifest', type=Path, default=Path(__file__).with_name('baseline-sha256.txt'))
    args = parser.parse_args()
    result = verify(args.release, args.manifest)
    print(json.dumps(result, indent=2))
    raise SystemExit(0 if result['all_match'] else 1)
