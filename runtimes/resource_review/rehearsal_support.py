"""Test support: a complete isolated rehearsal of the resource review queue.

Builds, inside a private temporary directory, everything the queue needs and
nothing it must not touch: a runtime root with its own pairing, configuration,
application secret and hub credentials; a resource catalog with synthetic
candidates; a throwaway hub (the pinned upstream kernel, on a loopback port of
its own, over a real SQLite file); and the in-process fake SDK. The drivers run
as real child processes through their real command lines.

Needs Node 24+ and git (for the pinned fixture and its provenance patch).
"""
import json
import os
from pathlib import Path
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import threading
import time

from super_agent.knowledge import AccessContext, Scope
from super_agent.resource_analysis import analyze
from super_agent.resource_catalog import ResourceCatalog

HERE = Path(__file__).resolve().parent
REPOSITORY = HERE.parents[1]
FIXTURE = REPOSITORY / 'tests/fixtures/agent_autoloop_22312e1'
PATCH = REPOSITORY / 'patches/agent-autoloop-22312e1-answer-provenance.patch'
HOST = REPOSITORY / 'tests/isolated_hub_host.mjs'
SCOPE = Scope('project', 'super-agent')
CONTEXT = AccessContext('owner-local', 'installation-owner', frozenset([SCOPE]))
OPERATOR = 'ou_decision_owner'
KEYS = {kind: 'rehearsal-%s-key' % kind for kind in ('source', 'worker', 'channel', 'owner')}


def node_ready():
    if not shutil.which('node') or not shutil.which('git'):
        return False
    version = subprocess.run(['node', '--version'], capture_output=True, text=True).stdout
    return int(version.strip().removeprefix('v').split('.')[0]) >= 24


def _analysis(command, **_):
    result = {'response': '完整分析', 'can_do': '在终端协助写代码', 'advantages': '开源，便于定制'}
    return subprocess.CompletedProcess(command, 0, json.dumps({'status': 'SUCCESS', 'structured_output': result}), '')


def public_metadata(repository, revision):
    """Stands in for GitHub: confirms a synthetic repository is public. No network."""
    return {'repository': {'private': False, 'visibility': 'public', 'full_name': repository}, 'readme': None, 'errors': []}


def write_private(path, text):
    descriptor = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(descriptor, 'w', encoding='utf-8') as stream:
        stream.write(text)


class Rehearsal:
    def __init__(self, test, *, candidates=1, hub=True, authorize_sends=True):
        self.test = test
        self.temporary = tempfile.TemporaryDirectory()
        test.addCleanup(self.temporary.cleanup)
        self.base = Path(self.temporary.name)
        self.root = self.base / 'runtime'
        self.catalog = self.base / 'catalog.sqlite'
        self.hub_home = self.base / 'hub-home'
        for directory in (self.root, self.root / 'state', self.root / 'hub', self.hub_home):
            directory.mkdir(mode=0o700)
        self.reviews = self.root / 'resource-reviews'
        self.sdk = self.root / 'fake-sdk'
        self._installation()
        self.candidates = self._candidates(candidates)
        self._control(self.candidates)
        self.written = []   # every control document this harness wrote (the drivers write none)
        if authorize_sends:
            self._start_operator()
        if hub:
            self._start_hub()
        else:   # layout only: nothing listens, so any attempt to reach the hub fails
            self.hub, self.port, self.hub_db = None, 1, self.hub_home / 'hub.db'

    # -- layout --------------------------------------------------------------
    def _installation(self):
        state = self.root / 'state'
        owner = {'tenant_id': 'tenant', 'app_id': 'hermes', 'conversation_id': 'chat', 'actor_id': 'ou_command_owner'}
        endpoint = {'hub_id': 'rehearsal-hub', 'channel_id': 'athena', 'tenant_id': 'tenant', 'app_id': 'rehearsal-app'}
        write_private(state / 'app-secret', 'rehearsal-secret-never-sent-anywhere')
        write_private(state / 'config.json', json.dumps({
            'app_id': 'rehearsal-app', 'tenant_key': 'tenant', 'owner_open_id': OPERATOR, 'chat_id': 'oc_owner',
            'excluded_cards': [9007199254740991], 'secret_path': str(state / 'app-secret'),
            'evidence_namespace': 'rehearsal-hub'}))
        write_private(state / 'owner-pairing.json', json.dumps({
            'kind': 'user_confirmed_installation', 'platform_cross_app_user_id_verified': False,
            'owner': owner, 'endpoint': endpoint, 'operator': OPERATOR, 'chat': 'oc_owner',
            'authority': 'rehearsal-authority', 'confirmation_reference': 'rehearsal', 'command_bot_open_id': 'ou_bot'}))
        self.roles = self.root / 'hub' / 'role-credentials.json'
        write_private(self.roles, json.dumps({
            'source': {'name': 'local', 'key': KEYS['source']}, 'worker': {'name': 'planning', 'key': KEYS['worker']},
            'channel': {'name': 'athena', 'key': KEYS['channel']}, 'owner': {'name': 'owner', 'key': KEYS['owner']}}))

    def _control(self, candidates):
        """The isolated control environment: a RUN authorization written here by the test helper, one command per candidate."""
        from super_agent.command_inbox import Source
        from tests.run_control import authorize
        self.control = self.root / 'control'
        owner = json.loads((self.root / 'state' / 'owner-pairing.json').read_text())['owner']
        authorize(self.control, ['resource-review-' + candidate for candidate in candidates], [Source(**owner)],
                  authorization_id='rehearsal-test')

    def _start_operator(self):
        """Plays the operator of docs/planning-run-protocol-v2.md: once a candidate's question is stored it previews it (read only,
        planning_card_preview) and replaces the control document with a RUN v3 document that names that card for the send and for the answer of the fixed operator. The
        drivers only wait for it and read it; they never write a control document."""
        from super_agent.command_inbox import Source
        from super_agent.planning_card_preview import preview
        from tests.run_control import answer_grant, authorize_v3, control_bytes, send_grant
        owner = Source(**json.loads((self.root / 'state' / 'owner-pairing.json').read_text())['owner'])
        commands = ['resource-review-' + candidate for candidate in self.candidates]
        grants, answers = {}, {}
        stop = threading.Event()

        def watch():
            while not stop.is_set():
                changed = False
                for candidate in self.candidates:
                    database = self.attempt(candidate) / 'planning.db'
                    if candidate in grants or not database.exists():
                        continue
                    try:
                        shown = preview(str(database), 'resource-review-' + candidate, 'resource-review:' + candidate)
                    except Exception:
                        continue   # the ledger is still being created
                    if shown is not None:
                        grants[candidate] = send_grant('resource-review-' + candidate, 'resource-review:' + candidate,
                                                       shown['card_sha256'], ('tenant', 'oc_owner', OPERATOR))
                        answers[candidate] = answer_grant('resource-review-' + candidate, 'resource-review:' + candidate,
                                                          shown['card_sha256'], ('tenant', 'oc_owner', OPERATOR))
                        changed = True
                if changed:
                    authorize_v3(self.control, commands, [owner], list(grants.values())[:5], list(answers.values())[:5], ttl=3600,
                                 authorization_id='rehearsal-test')
                    self.written.append(control_bytes(self.control))
                stop.wait(0.05)
        thread = threading.Thread(target=watch, daemon=True)
        thread.start()
        self.test.addCleanup(lambda: (stop.set(), thread.join(5)))

    def _candidates(self, count):
        catalog = ResourceCatalog(self.catalog, decision_verifier=lambda *_: True)
        identifiers = []
        try:
            for index in range(count):
                item = catalog.propose(CONTEXT, SCOPE, repository='rehearsal/project-%d' % index,
                                       revision='%040x' % (index + 1), summary='合成候选', category='tool',
                                       license_id='Apache-2.0')
                analyze(catalog, CONTEXT, SCOPE, item['id'], binary='agy', cwd=str(self.base), execute=_analysis,
                        fetch_metadata=public_metadata)
                identifiers.append(item['id'])
        finally:
            catalog.close()
        return sorted(identifiers)

    def _start_hub(self):
        fixture = self.base / 'fixture'
        shutil.copytree(FIXTURE, fixture)
        applied = subprocess.run(['git', 'apply', str(PATCH)], cwd=fixture, capture_output=True, text=True)
        self.test.assertEqual(applied.returncode, 0, applied.stderr)
        config = {'port': 0, 'operator': OPERATOR, 'source': 'local', 'rule': 'resource-catalog-review', 'keys': KEYS}
        self.hub = subprocess.Popen(['node', str(HOST), str(fixture), str(self.hub_home), json.dumps(config)],
                                    stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        self.test.addCleanup(self.stop_hub)
        line = self.hub.stdout.readline()
        if not line:
            self.test.fail('rehearsal hub did not start: ' + self.hub.stderr.read()[-2000:])
        ready = json.loads(line)
        self.port, self.hub_db = ready['port'], Path(ready['db'])

    def stop_hub(self):
        if self.hub is None:
            return
        if self.hub.poll() is None:
            self.hub.stdin.close()
            try:
                self.hub.wait(timeout=10)
            except subprocess.TimeoutExpired:
                self.hub.kill()
        for stream in (self.hub.stdout, self.hub.stderr):
            if stream and not stream.closed:
                stream.close()

    # -- running -------------------------------------------------------------
    def arguments(self, *, listen=2, fault=None, hub_db=True):
        arguments = ['--rehearsal', '--runtime-root', str(self.root), '--catalog', str(self.catalog),
                     '--hub-url', 'http://127.0.0.1:%d' % self.port, '--listen-seconds', str(listen),
                     '--control-dir', str(self.control)]
        if hub_db:
            arguments += ['--hub-db', str(self.hub_db)]
        if fault:
            arguments += ['--rehearsal-fault', fault]
        return arguments

    def environment(self):
        return {'PATH': os.environ.get('PATH', '/usr/bin:/bin'), 'PYTHONDONTWRITEBYTECODE': '1',
                'PYTHONPATH': os.pathsep.join([str(HERE), str(REPOSITORY)])}

    def driver(self, candidate, *mode, listen=2, fault=None, hub_db=True, timeout=90):
        command = [sys.executable, str(HERE / 'resource_queue_card_review.py'), '--candidate', candidate, *mode,
                   *self.arguments(listen=listen, fault=fault, hub_db=hub_db)]
        return subprocess.run(command, capture_output=True, text=True, timeout=timeout, env=self.environment(),
                              cwd=REPOSITORY)

    def spawn_driver(self, candidate, *mode, listen=30, fault=None):
        command = [sys.executable, str(HERE / 'resource_queue_card_review.py'), '--candidate', candidate, *mode,
                   *self.arguments(listen=listen, fault=fault)]
        return subprocess.Popen(command, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
                                env=self.environment(), cwd=REPOSITORY)

    def supervisor(self, *, cycles, interval=0.2, listen=2, fault=None, timeout=240):
        command = [sys.executable, str(HERE / 'resource_review_supervisor.py'), '--enabled', '--cycles', str(cycles),
                   '--interval', str(interval), *self.arguments(listen=listen, fault=fault)]
        return subprocess.run(command, capture_output=True, text=True, timeout=timeout, env=self.environment(),
                              cwd=REPOSITORY)

    def spawn_supervisor(self, *, cycles, interval=0.3, listen=1):
        command = [sys.executable, str(HERE / 'resource_review_supervisor.py'), '--enabled', '--cycles', str(cycles),
                   '--interval', str(interval), *self.arguments(listen=listen)]
        return subprocess.Popen(command, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
                                env=self.environment(), cwd=REPOSITORY)

    def retire(self, candidate, evidence='checked the rehearsal chat: no such card'):
        command = [sys.executable, str(HERE / 'resource_review_retire.py'), '--candidate', candidate,
                   '--operator', 'rehearsal operator', '--evidence', evidence,
                   *self.arguments(hub_db=False)]
        return subprocess.run(command, capture_output=True, text=True, timeout=60, env=self.environment(), cwd=REPOSITORY)

    # -- scripted owner and platform ----------------------------------------
    def _private_directories(self, *names):
        """The rehearsal's own folders, private like the ones the programs create."""
        directory = self.root
        for name in names:
            directory = directory / name
            directory.mkdir(mode=0o700, exist_ok=True)
        return directory

    def click(self, choice, name='click'):
        directory = self._private_directories('fake-sdk', 'clicks')
        (directory / (name + '.json')).write_text(json.dumps({'choice': choice, 'event_id': 'rehearsal-event-' + name}))

    def send_mode(self, mode):
        self._private_directories('fake-sdk')
        (self.sdk / 'send-mode.json').write_text(json.dumps({'mode': mode}))

    def sent(self):
        path = self.sdk / 'sent.jsonl'
        return [json.loads(line) for line in path.read_text().splitlines()] if path.exists() else []

    # -- ledgers -------------------------------------------------------------
    def attempt(self, candidate):
        return self.reviews / candidate

    def planning(self, candidate):
        database = sqlite3.connect(self.attempt(candidate) / 'planning.db')
        database.row_factory = sqlite3.Row
        return database

    def phase(self, candidate):
        database = self.planning(candidate)
        try:
            rows = database.execute('SELECT phase FROM athena_active_task').fetchall()
            return rows[0]['phase'] if len(rows) == 1 else None
        finally:
            database.close()

    def send_states(self, candidate):
        database = self.planning(candidate)
        try:
            return [row['state'] for row in database.execute('SELECT state FROM planning_card_send_attempts')]
        finally:
            database.close()

    def catalog_state(self, candidate):
        database = sqlite3.connect(self.catalog)
        try:
            return database.execute('SELECT state FROM resource_candidates WHERE id=?', (candidate,)).fetchone()[0]
        finally:
            database.close()

    def decisions(self, candidate):
        database = sqlite3.connect(self.catalog)
        try:
            return database.execute('SELECT decision FROM resource_decisions WHERE candidate_id=?', (candidate,)).fetchall()
        finally:
            database.close()

    def marker(self, candidate, name):
        path = self.attempt(candidate) / name
        return json.loads(path.read_text()) if path.exists() else None

    def read_classification(self, candidate):
        import resource_review_supervisor as supervisor
        return supervisor.classify(self.attempt(candidate), self.catalog_state(candidate))

    def global_next_calls(self):
        path = self.hub_home / 'global-next-calls'
        return int(path.read_text()) if path.exists() else 0


def wait_for(predicate, timeout=60, interval=0.05):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if predicate():
            return True
        time.sleep(interval)
    return False


def read_until(process, marker, timeout=60):
    """Read a running child's output until a marker line appears; return the lines so far."""
    lines = []
    deadline = time.monotonic() + timeout
    found = threading.Event()

    def reader():
        for line in process.stdout:
            lines.append(line.rstrip('\n'))
            if marker in line:
                found.set()
                return
    thread = threading.Thread(target=reader, daemon=True)
    thread.start()
    while not found.is_set() and process.poll() is None and time.monotonic() < deadline:
        found.wait(0.05)
    thread.join(timeout=5)
    return lines, found.is_set()


def finish(process, timeout=90):
    try:
        output, error = process.communicate(timeout=timeout)
    except subprocess.TimeoutExpired:
        process.kill()
        output, error = process.communicate()
        raise AssertionError('child did not finish: ' + error[-1500:])
    return process.returncode, output, error
