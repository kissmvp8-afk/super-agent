#!/usr/bin/env python3
"""Put one collector batch (e.g. Gemini's output file) into the resource review queue. Off unless --enable.

    python tools/intake_resource_batch.py --db catalog.sqlite --tenant T --file batch.json --enable

Every item becomes a pending candidate (待审) for the owner's review; nothing is decided, exported, published or deployed.
docs/gemini-resource-intake.md. Exit 0: accepted (or the same batch again); 1: refused, nothing written; 2: usage error.
"""
import argparse
import json
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from super_agent.knowledge import AccessContext, Scope   # noqa: E402
from super_agent.resource_catalog import ResourceCatalog   # noqa: E402
from super_agent.resource_intake import IntakeError, MAX_BATCH_BYTES, ResourceIntake, ReviewQueueSink   # noqa: E402


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    parser.add_argument('--db', required=True)
    parser.add_argument('--tenant', required=True)
    parser.add_argument('--project', default='super-agent')
    parser.add_argument('--file', required=True)
    parser.add_argument('--collector', default='gemini')
    parser.add_argument('--enable', action='store_true')
    arguments = parser.parse_args(argv)
    if not arguments.enable:
        print('resource intake disabled (pass --enable)', file=sys.stderr)
        return 2
    path = Path(arguments.file)
    if not path.is_file() or path.stat().st_size > MAX_BATCH_BYTES:
        print('batch file missing or too large', file=sys.stderr)
        return 2
    scope = Scope('project', arguments.project)
    context = AccessContext(arguments.tenant, 'resource-intake-' + arguments.collector, frozenset([scope]))
    catalog = ResourceCatalog(arguments.db)
    try:
        receipt = ResourceIntake(ReviewQueueSink(catalog, context, scope), collector=arguments.collector,
                                 enabled=True).submit(path.read_bytes())
    except IntakeError as error:
        print('refused: %s' % error, file=sys.stderr)
        return 1
    finally:
        catalog.close()
    print(json.dumps(receipt, ensure_ascii=False, sort_keys=True))
    return 0


if __name__ == '__main__':
    sys.exit(main())
