"""HOLD proof (docs/hold-proof.md): every planning claim is guarded in its own transaction, and nothing bypasses it.

Three kinds of evidence, all synthetic and read-only on the source tree:
  1. a pinned static inventory of every claim site, dynamic construct and entry point in the shipped code
     (a new one fails the test until a person reviews it and updates the pin);
  2. checks that the scanner and the structural check are not vacuous (synthetic bypasses are found);
  3. dynamic tests: each entry point, under HOLD, produces zero claims; and races.
"""
import ast
from collections import Counter
import contextlib
import io
import json
import os
from pathlib import Path
import sys
import tempfile
import threading
import time
import unittest
from unittest import mock

from tests.run_control import HOLD, run_document, write_control
sys.path.insert(0, str(Path(__file__).resolve().parent.parent / 'tools'))
import audit_planning_claims as audit

from super_agent import athena_planning_entry as athena
from super_agent import hermes_service
from super_agent.command_inbox import CommandInbox, Intent, Source, VerifiedIntent
from super_agent.first_module import PlanningClaimPaused, PlanningError, PlanningIntake
from super_agent.knowledge import Scope
from super_agent.planning_decisions import DecisionRequirement
from super_agent.planning_hub_worker import HubJobAnswers, PlanningHubWorker
from super_agent.planning_workbench import LocalPlanningWorkbench

ROOT = Path(__file__).resolve().parent.parent
NOW = 1_800_000_000.0
OWNER = Source('tenant', 'app', 'chat', 'owner')

# ---- the reviewed inventory (see docs/hold-proof.md for the reading of every entry) -----------------------------
SQL_WRITES = Counter({
    ('super_agent/first_module.py', 'PlanningIntake.accept_intent', 'INSERT'): 1,
    ('super_agent/first_module.py', 'PlanningIntake.claim_for_planning', 'UPDATE'): 1,
})
CLAIM_REFS = Counter({
    ('super_agent/athena_active_task.py', 'ScopedActiveTask.prepare', 'attribute'): 1,
    ('super_agent/planning_workbench.py', 'LocalPlanningWorkbench.receive_and_start', 'attribute'): 1,
})
STATE_LITERALS = Counter({
    ('super_agent/first_module.py', 'PlanningIntake.__init__'): 1,
    ('super_agent/first_module.py', 'PlanningIntake.claim_for_planning'): 3,
    ('super_agent/hermes_planning_handoff.py', 'HermesPlanningHandoff.transfer_one'): 1,
    ('super_agent/planning_decisions.py', 'PlanningDecisionGate._evidence'): 1,
    ('super_agent/planning_hub_worker.py', 'PlanningHubWorker._step_locked'): 1,
    ('super_agent/task_asset_requests.py', 'TaskAssetRequests.register'): 1,
})
DYNAMIC = Counter({
    ('tools/check_services.py', '<module>', 'compile'): 2,   # constant patterns: unit names and loopback URL text
    ('super_agent/sql_tokens.py', '<module>', 'compile'): 3,   # constant lexical patterns: space, word, number
    ('super_agent/asset_assessment.py', '<module>', 'compile'): 1,   # the constant pattern of an asset id
    ('runtimes/heracles/attachment_event.py', '<module>', 'compile'): 1,
    ('super_agent/action_preflight.py', 'ActionPreflight.__init__', 'getattr'): 1,
    ('tools/log_query.py', '<module>', 'compile'): 2,   # constant patterns: markers and journald unit names
    ('tools/build_release.py', '<module>', 'compile'): 1,   # the constant pattern of paths that must never be shipped
    ('tools/backup_restore.py', '<module>', 'compile'): 4,   # four constant patterns (names, set names, sha256, mode)
    ('super_agent/resource_intake.py', '<module>', 'compile'): 3,   # constant patterns of the batch format
    ('super_agent/artifacts.py', '<module>', 'compile'): 2,
    ('super_agent/confined_sqlite.py', '<module>', 'compile'): 1,
    ('super_agent/flow_stats.py', '<module>', 'compile'): 3,   # constant patterns: the ledger's own words for a format, time or quota failure
    ('super_agent/local_work.py', '<module>', 'compile'): 3,   # constant patterns: a git commit id, a file path in a report, 「没有」 as an answer
    ('super_agent/outline_plans.py', '<module>', 'compile'): 5,   # constant patterns: a model name, a module-library id, a module folder, a role id, a public lesson id
    ('super_agent/handoffs.py', 'HandoffQueue.ingest', 'getattr'): 1,
    ('super_agent/knowledge.py', '<module>', 'compile'): 1,
    ('super_agent/lark_sdk_decryptor.py', 'OfficialSDKDecryptor.__init__', 'import_module'): 1,
    ('super_agent/modules.py', '<module>', 'compile'): 1,
    ('super_agent/planning_hold.py', '<module>', 'compile'): 3,   # + the card_sha256 pattern (a constant regex)
    ('super_agent/planning_identity.py', 'PlanningIdentityBridge._verified', 'getattr'): 1,
    ('super_agent/resource_catalog.py', '<module>', 'compile'): 2,
    ('super_agent/resource_metadata.py', '<module>', 'compile'): 4,
    ('super_agent/revisions.py', '<module>', 'compile'): 1,
    ('super_agent/structured_log.py', '<module>', 'compile'): 5,   # + the emit timestamp format, for check_record
    ('super_agent/workflow.py', '<module>', 'compile'): 1,
    ('tools/server_inventory.py', '<module>', 'compile'): 6,
    ('tools/server_inventory.py', '_sha256', 'getattr'): 2,
})
DYNAMIC_SQL = Counter({
    ('runtimes/heracles/planning_assets.py', 'PlanningAssets.__init__', 'executescript'): 1,
    ('runtimes/heracles/receipt_audit.py', 'ReceiptAudit.__init__', 'executescript'): 1,
    ('runtimes/heracles/task_receiver.py', 'TaskReceiver.__init__', 'executescript'): 1,
    ('super_agent/action_preflight.py', 'ActionPreflight.__init__', 'execute'): 1,
    ('super_agent/asset_assessment.py', 'AssetAssessment.__init__', 'executescript'): 1,   # constant schema of its own private file
    ('super_agent/action_preflight.py', 'ActionPreflight.__init__', 'executescript'): 1,
    ('super_agent/asset_quarantine.py', 'AssetQuarantine.__init__', 'executescript'): 1,
    ('super_agent/bootstrap.py', 'ProjectBootstrap.__init__', 'executescript'): 1,
    ('super_agent/bootstrap.py', 'ProjectBootstrap._execute_schema', 'execute'): 1,
    ('super_agent/delivery_diagnostics.py', 'diagnose', 'execute'): 1,
    ('super_agent/demo.py', 'run_demo', 'execute'): 2,
    ('super_agent/executors.py', 'ExecutionAdapter.execute', 'execute'): 1,
    ('super_agent/first_module.py', 'PlanningIntake.__init__', 'executescript'): 1,
    ('super_agent/knowledge.py', 'KnowledgeStore.__init__', 'execute'): 1,
    ('super_agent/knowledge.py', 'KnowledgeStore.__init__', 'executescript'): 1,
    ('super_agent/knowledge.py', 'KnowledgeStore.list_entries', 'execute'): 1,
    ('super_agent/modules.py', 'ModuleCatalog.__init__', 'execute'): 1,
    ('super_agent/modules.py', 'ModuleCatalog.__init__', 'executescript'): 1,
    ('super_agent/offline_execution_queue.py', 'OfflineExecutionQueue.simulate', 'execute'): 1,
    ('super_agent/outline_plans.py', 'OutlineLedger.__init__', 'executescript'): 1,   # the outline ledger's constant schema (desktop planning)
    ('super_agent/local_work.py', 'WorkLedger.__init__', 'execute'): 2,   # schema probe and column migrations use only the fixed ledger declarations
    ('super_agent/local_work.py', 'WorkLedger.__init__', 'executescript'): 1,   # the work ledger's constant schema (desktop work)
    ('super_agent/local_work.py', 'WorkLedger._module', 'execute'): 1,   # column names only from the constant MODULE_FIELDS; values bound
    ('super_agent/phone_approvals.py', 'PhoneApprovals.__init__', 'executescript'): 1,
    ('super_agent/planning_hub_worker.py', 'PlanningHubWorker.__init__', 'execute'): 1,
    ('super_agent/planning_identity.py', 'PlanningIdentityBridge.__init__', 'executescript'): 1,
    ('super_agent/preflight_bindings.py', 'initialize_guards', 'execute'): 1,
    ('super_agent/resource_analysis.py', 'analyze', 'execute'): 1,
    ('super_agent/resource_analysis.py', 'ensure_schema', 'execute'): 2,
    ('super_agent/resource_catalog.py', 'ResourceCatalog.__init__', 'executescript'): 1,
    ('super_agent/resource_catalog_migration.py', 'migrate', 'execute'): 4,   # constants (table definition, column list), and the table's own index/trigger SQL from sqlite_master, recreated and compared
    ('super_agent/resource_intake.py', 'ReviewQueueSink.__init__', 'execute'): 2,   # the ledger table and its append-only triggers, from constants (IF NOT EXISTS added)
    ('super_agent/workflow.py', 'Workflow.__init__', 'executescript'): 1,
})
RAW_CONNECTIONS = Counter({
    ('super_agent/action_preflight.py', 'ResourceLibrarySource.__init__', 'connect'): 1,   # read-only (mode=ro) resource library
    ('runtimes/resource_review/rehearsal_support.py', 'Rehearsal.catalog_state', 'connect'): 1,
    ('runtimes/resource_review/rehearsal_support.py', 'Rehearsal.decisions', 'connect'): 1,
    ('runtimes/resource_review/rehearsal_support.py', 'Rehearsal.planning', 'connect'): 1,
    ('runtimes/resource_review/resource_review_commit.py', 'recover_commit', 'connect'): 1,
    ('runtimes/resource_review/resource_review_commit.py', 'recover_commit', 'connect_database'): 1,
    ('runtimes/resource_review/resource_review_runtime.py', 'Runtime.readonly_database', 'connect'): 1,
    ('runtimes/resource_review/resource_review_supervisor.py', 'readonly', 'connect'): 1,
    ('runtimes/resource_review/resource_review_supervisor.py', 'readonly', 'connect_database'): 1,
    ('super_agent/asset_assessment.py', 'AssetAssessment.__init__', 'connect'): 1,   # its own assessments.sqlite (0600) in the quarantine
    ('super_agent/asset_quarantine.py', 'AssetQuarantine.__init__', 'connect'): 1,
    ('super_agent/outline_plans.py', 'OutlineLedger.__init__', 'connect'): 1,   # the desktop app's own outlines.sqlite in its data folder
    ('super_agent/local_work.py', 'WorkLedger.__init__', 'connect'): 1,   # the desktop app's own work.sqlite in its data folder
    ('tools/backup_restore.py', '_copy_sqlite', 'connect'): 2,   # read-only source (mode=ro) and the private backup copy
    ('tools/backup_restore.py', 'verify', 'connect'): 1,   # read-only, immutable open of a backup copy
    ('super_agent/athena_planning_assembly.py', 'BoundChoiceForwarder.__call__', 'connect_database'): 1,
    ('super_agent/bootstrap.py', 'ProjectBootstrap._db', 'connect'): 1,
    ('super_agent/command_inbox.py', 'CommandInbox.__init__', 'connect'): 1,
    ('super_agent/athena_planning_assembly.py', 'AnswerAuthorizer.__call__', 'connect_database'): 1,   # read only: finds the card of a click
    ('super_agent/planning_card_digest.py', 'read_only_connection', 'connect'): 1,   # mode=ro, used by the read-only card preview
    ('super_agent/confined_sqlite.py', 'connect', 'connect'): 2,
    ('super_agent/delivery_diagnostics.py', '_open_readonly', 'connect'): 1,
    ('super_agent/first_module.py', 'PlanningIntake.__init__', 'connect_database'): 1,
    ('super_agent/handoffs.py', 'HandoffQueue._transaction', 'connect'): 1,
    ('super_agent/hermes_planning_handoff.py', '_read', 'connect'): 1,
    ('super_agent/knowledge.py', 'KnowledgeStore.__init__', 'connect_database'): 1,
    ('super_agent/lark_binding_evidence.py', 'LarkBindingEvidence.__init__', 'connect_database'): 1,
    ('super_agent/lark_choice_evidence.py', 'LarkChoiceEvidence.__init__', 'connect_database'): 1,
    ('super_agent/lineage.py', 'LineageLedger._transaction', 'connect'): 1,
    ('super_agent/modules.py', 'ModuleCatalog.__init__', 'connect'): 1,
    ('super_agent/offline_execution_queue.py', 'OfflineExecutionQueue.__init__', 'connect'): 1,
    ('super_agent/planning_decisions.py', 'PlanningDecisionGate.__init__', 'connect_database'): 1,
    ('super_agent/repositories.py', 'RepositoryRegistry._transaction', 'connect'): 1,
    ('super_agent/resource_catalog.py', 'ResourceCatalog.__init__', 'connect_database'): 1,
    ('super_agent/resource_catalog_migration.py', 'open_readonly', 'connect'): 1,   # the dry run: mode=ro (immutable without a writer)
    ('tools/migrate_resource_catalog.py', 'main', 'connect'): 1,   # the catalog named on the command line, for the review-status migration
    ('super_agent/resource_collector.py', 'backup_catalog', 'connect'): 1,
    ('super_agent/workflow.py', 'Workflow.__init__', 'connect'): 1,
})
NAME_REFS = Counter({
    ('super_agent/athena_active_task.py', 'ScopedActiveTask.publish_question', 'step'): 1,
    ('super_agent/athena_active_task.py', 'ScopedActiveTask.resume_once', 'step'): 1,
    ('super_agent/athena_planning_assembly.py', '<import>', 'PlanningHubWorker'): 1,
    ('super_agent/athena_planning_assembly.py', 'AthenaPlanningAssembly.__init__', 'PlanningHubWorker'): 1,
    ('super_agent/command_delivery.py', '<import>', 'PlanningIntake'): 1,
    ('super_agent/command_delivery.py', '_deliver', 'PlanningIntake'): 1,   # only after the HOLD gate (docs/hermes-delivery-hold.md)
    ('super_agent/command_delivery.py', '_recover', 'PlanningIntake'): 1,
    ('super_agent/planning_answers.py', 'PlanningAnswers.claim_resume', '_claim_resume_locked'): 1,
    ('super_agent/planning_decisions.py', '<import>', 'PlanningIntake'): 1,
    ('super_agent/planning_decisions.py', 'PlanningDecisionGate._evidence', 'PlanningIntake'): 1,
    ('super_agent/planning_hub_worker.py', 'PlanningHubWorker._step_locked', 'prepare_question'): 1,
    ('super_agent/planning_hub_worker.py', 'PlanningHubWorker._step_locked', 'resume_batch_from_hub'): 1,
    ('super_agent/planning_identity.py', 'PlanningIdentityBridge._claim_resume_locked', '_claim_resume_locked'): 1,
    ('super_agent/planning_identity.py', 'PlanningIdentityBridge.claim_resume', '_claim_resume_locked'): 1,
    ('super_agent/planning_identity_workbench.py', '<import>', 'LocalPlanningWorkbench'): 1,
    ('super_agent/planning_identity_workbench.py', '<import>', 'PlanningIdentityBridge'): 1,
    ('super_agent/planning_identity_workbench.py', 'IdentityBoundPlanningWorkbench', 'LocalPlanningWorkbench'): 1,
    ('super_agent/planning_identity_workbench.py', 'IdentityBoundPlanningWorkbench.__init__', 'PlanningIdentityBridge'): 1,
    ('super_agent/planning_identity_workbench.py', 'IdentityBoundPlanningWorkbench.resume_batch_from_hub', '_claim_resume_locked'): 1,
    ('super_agent/planning_workbench.py', '<import>', 'PlanningAnswers'): 1,
    ('super_agent/planning_workbench.py', '<import>', 'PlanningDecisionGate'): 1,
    ('super_agent/planning_workbench.py', '<import>', 'PlanningIntake'): 1,
    ('super_agent/planning_workbench.py', 'LocalPlanningWorkbench.__init__', 'PlanningAnswers'): 1,
    ('super_agent/planning_workbench.py', 'LocalPlanningWorkbench.__init__', 'PlanningDecisionGate'): 1,
    ('super_agent/planning_workbench.py', 'LocalPlanningWorkbench.__init__', 'PlanningIntake'): 1,
    ('super_agent/planning_workbench.py', 'LocalPlanningWorkbench.resume_batch_from_hub', '_claim_resume_locked'): 1,
    ('super_agent/planning_workbench.py', 'LocalPlanningWorkbench.resume_from_hub', 'resume_batch_from_hub'): 1,
    ('tools/verify_protected_runtime.py', '<import>', 'PlanningIntake'): 1,
    ('tools/verify_protected_runtime.py', '<module>', 'PlanningIntake'): 1,
})
# Present only once the delivery-outbox change is merged: its recovery builds the intake like the pump does.
# Present only once the structured-logging change is merged: four re.compile calls of constant patterns.
OPTIONAL_DYNAMIC = Counter()   # everything is pinned directly on the integrated tree
OPTIONAL_NAME_REFS = Counter()
ENTRY_POINTS = {'runtimes/heracles/service.py', 'runtimes/heracles/verify_receiver_baseline.py', 'runtimes/resource_review/resource_queue_card_review.py', 'runtimes/resource_review/resource_review_retire.py', 'runtimes/resource_review/resource_review_supervisor.py', 'super_agent/__main__.py', 'super_agent/athena_planning_entry.py', 'super_agent/athena_service.py', 'super_agent/delivery_diagnostics.py', 'super_agent/hermes_service.py', 'super_agent/lark_ws_runtime.py', 'super_agent/local_backend.py', 'super_agent/planning_card_preview.py', 'super_agent/planning_hold.py', 'tools/backup_restore.py', 'tools/build_release.py', 'tools/check_services.py', 'tools/collect_resource_candidates.py', 'tools/compare_inventory.py', 'tools/export_resource_index.py', 'tools/import_graph.py', 'tools/intake_resource_batch.py', 'tools/log_query.py', 'tools/migrate_resource_catalog.py', 'tools/release_provenance.py', 'tools/resource_catalog.py', 'tools/resource_weekly.py', 'tools/run_ci_tests.py', 'tools/run_preflight_regressions.py', 'tools/server_inventory.py', 'tools/upstream_smoke.py'}
# Modules from which a claim, or the steps after a claim, can proceed. Which entry points can import them is pinned below.
LATER_STAGE_MODULES = {'planning_workbench', 'planning_hub_worker', 'planning_identity_workbench'}
# Shipped files outside the package that import the assembly, the active task or the workbench.
# resource_queue_card_review.py is the one that claims (ScopedActiveTask.prepare) in production.
RUNTIME_WIRING = {'runtimes/resource_review/rehearsal_support.py', 'runtimes/resource_review/resource_card_selection.py',
                  'runtimes/resource_review/resource_queue_card_review.py', 'runtimes/resource_review/resource_review_commit.py',
                  'runtimes/resource_review/resource_review_supervisor.py', 'tools/verify_protected_runtime.py'}
DOC_FILES_MENTIONING_CLAIMS = {'docs/first-module-intake.md', 'docs/planning-hold-command-selection.md',
                               'docs/planning-run-protocol.md', 'docs/hold-proof.md', 'docs/preflight-entrypoint-integration.md',
                               # knowledge/: descriptions of the task states (a schema enum and prose), not code that writes them
                               'knowledge/README.md', 'knowledge/project-tasks/README.md', 'knowledge/project-tasks/schema.json',
                               'docs/preplanning-reuse-check.md', 'docs/release/storage-compatibility.md',
                               # the feature map's guide to the server planning bots names them too
                               'docs/modules/server-planning/agent.md'}


def shipped(items):
    """Shipped code: the package, the tools and the runtimes, not the tests and not the scanner itself."""
    return [item for item in items if item['file'].startswith(('super_agent/', 'tools/', 'runtimes/'))
            and item['file'] != 'tools/audit_planning_claims.py' and not item['file'].split('/')[-1].startswith('test_')]


def counted(items, *fields):
    return Counter(tuple(item[field] for field in fields) for item in shipped(items))


class StaticInventoryTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.report = audit.scan(ROOT)

    def test_every_python_file_parses(self):
        self.assertEqual(self.report['parse_errors'], [])
        self.assertGreater(self.report['python_files'], 80)

    def test_the_only_sql_that_writes_planning_intake_is_in_the_guarded_module(self):
        self.assertEqual(counted(self.report['sql_writes'], 'file', 'function', 'verb'), SQL_WRITES)

    def test_the_only_caller_of_claim_for_planning_is_the_workbench(self):
        self.assertEqual(counted(self.report['claim_refs'], 'file', 'function', 'kind'), CLAIM_REFS)

    def test_the_claimed_state_is_written_in_one_place_and_only_read_elsewhere(self):
        self.assertEqual(counted(self.report['state_literals'], 'file', 'function'), STATE_LITERALS)
        for relative in sorted({file for file, _ in STATE_LITERALS if file != 'super_agent/first_module.py'}):
            tree = ast.parse((ROOT / relative).read_text(encoding='utf-8'))
            for node in ast.walk(tree):
                if isinstance(node, ast.Constant) and node.value == 'planning_claimed':
                    self.assertFalse(any(isinstance(parent, ast.Call) and getattr(parent.func, 'attr', '') in ('execute', 'executemany', 'executescript')
                                         for parent in ast.walk(tree) if node in ast.iter_child_nodes(parent)), relative)

    def test_the_reviewed_dynamic_constructs_are_the_only_ones(self):
        actual = counted(self.report['dynamic'], 'file', 'function', 'call')
        for key in OPTIONAL_DYNAMIC:
            if key in actual:
                actual[key] -= OPTIONAL_DYNAMIC[key]
        self.assertEqual(+actual, DYNAMIC)

    def test_the_reviewed_dynamic_sql_is_the_only_dynamic_sql(self):
        self.assertEqual(counted(self.report['dynamic_sql'], 'file', 'function', 'call'), DYNAMIC_SQL)

    def test_the_reviewed_raw_database_connections_are_the_only_ones(self):
        self.assertEqual(counted(self.report['raw_connections'], 'file', 'function', 'call'), RAW_CONNECTIONS)

    def test_later_stage_entry_points_are_referenced_only_where_reviewed(self):
        actual = counted(self.report['name_refs'], 'file', 'function', 'name')
        for key in OPTIONAL_NAME_REFS:
            if key in actual:
                actual[key] -= OPTIONAL_NAME_REFS[key]
        self.assertEqual(+actual, NAME_REFS)

    def test_the_entry_points_are_the_reviewed_ones(self):
        entries = {path for path in self.report['entry_points'] if path.startswith(('super_agent/', 'tools/', 'runtimes/'))
                   and not path.split('/')[-1].startswith('test_')}
        self.assertEqual(entries - {'tools/audit_planning_claims.py'}, ENTRY_POINTS)

    def test_other_files_mentioning_the_claim_names_are_documents(self):
        self.assertEqual({item['file'] for item in self.report['other_files']}, DOC_FILES_MENTIONING_CLAIMS)

    def test_no_package_entry_point_can_import_a_later_stage_module(self):
        package = ROOT / 'super_agent'
        graph = {}
        for path in package.glob('*.py'):
            imports = set()
            for node in ast.walk(ast.parse(path.read_text(encoding='utf-8'))):
                if isinstance(node, ast.ImportFrom):
                    if node.level == 1 and node.module:
                        imports.add(node.module.split('.')[0])
                    elif node.level == 1:
                        imports.update(alias.name for alias in node.names)
                    elif node.module and node.module.startswith('super_agent'):
                        parts = node.module.split('.')
                        imports.update([parts[1]] if len(parts) > 1 else [alias.name for alias in node.names])
                elif isinstance(node, ast.Import):
                    for alias in node.names:
                        if alias.name.startswith('super_agent.'):
                            imports.add(alias.name.split('.')[1])
            graph[path.stem] = imports
        reaching = {}
        for entry in ('__main__', 'athena_planning_entry', 'athena_service', 'delivery_diagnostics', 'hermes_service', 'lark_ws_runtime', 'planning_hold'):
            reachable, pending = set(), [entry]
            while pending:
                module = pending.pop()
                if module in reachable:
                    continue
                reachable.add(module)
                pending.extend(graph.get(module, ()))
            reaching[entry] = reachable & LATER_STAGE_MODULES
        self.assertEqual({entry: modules for entry, modules in reaching.items() if modules}, {})

    def test_the_only_shipped_files_outside_the_package_that_wire_the_workbench_are_the_resource_review_runtime_and_one_harness(self):
        """On this tree the claim path is reached from the resource-review runtime (its driver claims) and a synthetic harness."""
        wiring = ('athena_planning_assembly', 'athena_active_task', 'athena_active_runtime', 'planning_workbench',
                  'AthenaPlanningAssembly', 'ScopedActiveTask', 'ProductionActiveRuntime')
        found = set()
        for directory in ('runtimes', 'tools'):
            for path in (ROOT / directory).rglob('*.py'):
                if path.name.startswith('test_'):
                    continue
                text = path.read_text(encoding='utf-8')
                if any(name in text for name in wiring):
                    found.add(str(path.relative_to(ROOT)))
        self.assertEqual(found, RUNTIME_WIRING)

    def test_the_planning_intake_is_built_without_a_control_directory_by_the_hermes_pump(self):
        tree = ast.parse((ROOT / 'super_agent/command_delivery.py').read_text(encoding='utf-8'))
        calls = [node for node in ast.walk(tree) if isinstance(node, ast.Call) and getattr(node.func, 'id', '') == 'PlanningIntake']
        functions = [node for node in ast.walk(tree) if isinstance(node, ast.FunctionDef) and node.name in ('_deliver', '_recover')]
        self.assertEqual(len(calls), len(functions))   # one per function that hands off, none elsewhere
        for call in calls:
            self.assertNotIn('control_dir', {keyword.arg for keyword in call.keywords})
            self.assertNotIn('run_protocol', {keyword.arg for keyword in call.keywords})


class ClaimStructureTests(unittest.TestCase):
    """The guard dominates the write, inside the same transaction (checked on the syntax tree)."""

    @classmethod
    def setUpClass(cls):
        tree = ast.parse((ROOT / 'super_agent/first_module.py').read_text(encoding='utf-8'))
        klass = next(node for node in tree.body if isinstance(node, ast.ClassDef) and node.name == 'PlanningIntake')
        cls.claim = next(node for node in klass.body if isinstance(node, ast.FunctionDef) and node.name == 'claim_for_planning')
        cls.klass = klass

    @staticmethod
    def source_of(node):
        return ast.unparse(node)

    def test_the_function_body_is_one_with_block_on_the_connection(self):
        withs = [node for node in self.claim.body if isinstance(node, ast.With)]
        self.assertEqual(len(withs), 1)
        self.assertEqual(self.source_of(withs[0].items[0].context_expr), 'self.db')

    def test_begin_immediate_then_the_guard_then_the_write_in_that_order(self):
        block = next(node for node in self.claim.body if isinstance(node, ast.With))
        positions = {}
        for index, statement in enumerate(block.body):
            text = self.source_of(statement)
            if "BEGIN IMMEDIATE" in text:
                positions.setdefault('begin', index)
            if 'require_planning_consumption' in text:
                positions.setdefault('guard', index)
            if "UPDATE planning_intake" in text or "planning_claimed" in text and 'execute' in text:
                positions.setdefault('write', index)
        self.assertEqual(sorted(positions), ['begin', 'guard', 'write'])
        self.assertLess(positions['begin'], positions['guard'])
        self.assertLess(positions['guard'], positions['write'])
        self.assertEqual(positions['begin'], 0)

    def test_the_guard_refusal_is_turned_into_a_pause_and_never_swallowed(self):
        block = next(node for node in self.claim.body if isinstance(node, ast.With))
        tries = [node for node in block.body if isinstance(node, ast.Try) and 'require_planning_consumption' in self.source_of(node)]
        self.assertEqual(len(tries), 1)
        handlers = tries[0].handlers
        self.assertEqual([self.source_of(handler.type) for handler in handlers], ['PlanningHoldDenied'])
        self.assertTrue(any(isinstance(node, ast.Raise) for node in ast.walk(handlers[0])))
        self.assertEqual(tries[0].orelse, [])
        self.assertEqual(tries[0].finalbody, [])

    def test_the_write_is_the_only_planning_claimed_update_in_the_class(self):
        updates = [node for node in ast.walk(self.klass) if isinstance(node, ast.Constant) and isinstance(node.value, str)
                   and 'UPDATE planning_intake' in node.value]
        self.assertEqual(len(updates), 1)
        deletes = [node for node in ast.walk(self.klass) if isinstance(node, ast.Constant) and isinstance(node.value, str)
                   and ('DELETE FROM planning_intake' in node.value or 'REPLACE INTO planning_intake' in node.value)]
        self.assertEqual(deletes, [])

    def test_nothing_in_the_claim_commits_or_changes_the_transaction_mode_itself(self):
        text = self.source_of(self.claim)
        for forbidden in ('.commit(', 'executescript', 'isolation_level', 'PRAGMA'):
            self.assertNotIn(forbidden, text)
        # An ambient-transaction precondition may refuse before the claim starts; it may not appear inside the with-block.
        block = next(node for node in self.claim.body if isinstance(node, ast.With))
        self.assertNotIn('in_transaction', self.source_of(block))

    def test_a_final_check_follows_the_write_before_the_block_ends(self):
        block = next(node for node in self.claim.body if isinstance(node, ast.With))
        text = self.source_of(block)
        self.assertLess(text.index("UPDATE planning_intake"), text.index('_recheck_authorization'))


class ScannerIsNotVacuousTests(unittest.TestCase):
    """The scanner and the pins catch the bypasses they exist for."""

    def scan(self, **files):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / 'super_agent').mkdir()
            for name, text in files.items():
                (root / 'super_agent' / (name + '.py')).write_text(text)
            return audit.scan(root)

    def test_a_direct_sql_claim_in_another_module_is_found(self):
        report = self.scan(sneaky="import sqlite3\ndef go(p):\n    sqlite3.connect(p).execute(\"UPDATE planning_intake SET state='planning_claimed'\")\n")
        self.assertEqual(len(report['sql_writes']), 1)
        self.assertEqual(len(report['state_literals']), 1)
        self.assertEqual(len(report['raw_connections']), 1)

    def test_an_fstring_claim_is_found(self):
        report = self.scan(sneaky="def go(db, s):\n    db.execute(f\"UPDATE planning_intake SET state='{s}'\")\n")
        self.assertEqual([item['form'] for item in report['sql_writes']], ['f-string'])
        self.assertEqual(len(report['dynamic_sql']), 1)

    def test_a_concatenated_claim_is_found_as_dynamic_sql(self):
        report = self.scan(sneaky="def go(db, t):\n    db.execute('UPDATE ' + t + ' SET state=1')\n")
        self.assertEqual(len(report['dynamic_sql']), 1)

    def test_an_aliased_or_unbound_call_is_found(self):
        report = self.scan(sneaky="def go(intake):\n    f = intake.claim_for_planning\n    f('c', claim_id='k')\n")
        self.assertEqual([item['kind'] for item in report['claim_refs']], ['attribute'])

    def test_an_import_alias_is_found(self):
        report = self.scan(sneaky="from super_agent.first_module import claim_for_planning as harmless\nfrom super_agent.first_module import PlanningIntake as Safe\n")
        self.assertEqual({item['kind'] for item in report['claim_refs']}, {'import'})
        self.assertEqual({item['name'] for item in report['name_refs']}, {'PlanningIntake'})

    def test_a_computed_attribute_name_is_found(self):
        report = self.scan(sneaky="def go(intake):\n    getattr(intake, 'claim_' + 'for_planning')('c', claim_id='k')\n    eval('1')\n    exec('1')\n    __import__('x')\n")
        self.assertEqual(sorted(item['call'] for item in report['dynamic']), ['__import__', 'eval', 'exec', 'getattr'])

    def test_a_string_reference_and_a_script_mentioning_the_names_are_found(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / 'run.sh').write_text('python -c "x.claim_for_planning(1)"\n')
            (root / 'a.py').write_text("NAME = 'claim_for_planning'\n")
            report = audit.scan(root)
        self.assertEqual([item['file'] for item in report['other_files']], ['run.sh'])
        self.assertEqual([item['kind'] for item in report['claim_refs']], ['string'])

    def test_a_file_that_does_not_parse_is_reported_not_skipped(self):
        report = self.scan(broken='def (:\n')
        self.assertEqual([item['file'] for item in report['parse_errors']], ['super_agent/broken.py'])

    def test_the_cli_is_read_only_and_exits_nonzero_on_a_parse_error(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / 'broken.py').write_text('def (:\n')
            before = sorted(path.name for path in root.iterdir())
            with contextlib.redirect_stdout(io.StringIO()):
                self.assertEqual(audit.main(['--root', str(root)]), 1)
            self.assertEqual(sorted(path.name for path in root.iterdir()), before)

    def test_the_pin_would_fail_for_each_kind_of_new_site(self):
        for source in ("def go(db):\n    db.execute(\"UPDATE planning_intake SET state='x'\")\n",
                       "def go(i):\n    i.claim_for_planning('c', claim_id='k')\n",
                       "def go(o, n):\n    getattr(o, n)()\n",
                       "def go(db, q):\n    db.execute(q)\n",
                       "import sqlite3\ndef go(p):\n    return sqlite3.connect(p)\n",
                       "def go(w):\n    return w.receive_and_start(1, claim_id='k')\n"):
            report = self.scan(**{'new_module': source})
            fresh = (counted(report['sql_writes'], 'file', 'function', 'verb') - Counter()
                     or counted(report['claim_refs'], 'file', 'function', 'kind')
                     or counted(report['dynamic'], 'file', 'function', 'call')
                     or counted(report['dynamic_sql'], 'file', 'function', 'call')
                     or counted(report['raw_connections'], 'file', 'function', 'call')
                     or counted(report['name_refs'], 'file', 'function', 'name'))
            with self.subTest(source=source):
                self.assertTrue(fresh, 'a new site in a new module must show up in the inventory')


# ---- dynamic: each entry under HOLD, and races ------------------------------------------------------------------
class Verifier:
    def __init__(self):
        self.command = object()

    def verify(self, envelope):
        if envelope is not self.command:
            raise ValueError('unauthenticated')
        return VerifiedIntent(OWNER, 'message-1', 'synthetic request')


class Entries(unittest.TestCase):
    def setUp(self):
        self.addCleanup(os.umask, os.umask(0o077))
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        os.chmod(self.root, 0o700)
        self.control = self.root / 'control'
        self.control.mkdir(mode=0o700)
        write_control(self.control, HOLD)
        self.database = self.root / 'planning.sqlite'

    def rows(self, database=None):
        import sqlite3
        with contextlib.closing(sqlite3.connect(database or self.database)) as db:
            return {table: db.execute('SELECT count(*) FROM ' + table).fetchone()[0]
                    for table in ('planning_intake', 'planning_intake_audit', 'planning_claim_authorizations')
                    if db.execute("SELECT 1 FROM sqlite_master WHERE name=?", (table,)).fetchone()}

    def assert_no_claim(self, database=None):
        import sqlite3
        with contextlib.closing(sqlite3.connect(database or self.database)) as db:
            self.assertEqual(db.execute("SELECT count(*) FROM planning_intake WHERE state='planning_claimed' OR claim_id IS NOT NULL").fetchone()[0], 0)
            self.assertEqual(db.execute("SELECT count(*) FROM planning_intake_audit WHERE event='planning_claimed'").fetchone()[0], 0)
            self.assertEqual(db.execute('SELECT count(*) FROM planning_claim_authorizations').fetchone()[0], 0)


class HoldEntryTests(Entries):
    def test_the_intake_under_hold_with_every_combination_of_gate_and_control(self):
        for run_protocol in (False, True):
            for control_dir in (self.control, None):
                database = self.root / ('i-%s-%s.sqlite' % (run_protocol, control_dir is None))
                intake = PlanningIntake(database, allowed_sources=[OWNER], control_dir=control_dir, run_protocol=run_protocol)
                self.addCleanup(intake.close)
                intake.accept_intent(Intent('c', OWNER, 'm', 'synthetic request'))
                with self.subTest(run_protocol=run_protocol, control=control_dir is not None):
                    with self.assertRaises(PlanningClaimPaused):
                        intake.claim_for_planning('c', claim_id='k')
                    self.assert_no_claim(database)

    def test_a_valid_run_document_without_the_code_gate_is_still_a_hold(self):
        write_control(self.control, run_document(['c'], [OWNER], granted_at=NOW - 60))
        intake = PlanningIntake(self.database, allowed_sources=[OWNER], control_dir=self.control, clock=lambda: NOW)
        self.addCleanup(intake.close)
        intake.accept_intent(Intent('c', OWNER, 'm', 'synthetic request'))
        with self.assertRaises(PlanningClaimPaused) as caught:
            intake.claim_for_planning('c', claim_id='k')
        self.assertEqual(caught.exception.reason, 'control_unavailable')
        self.assert_no_claim()

    def test_the_workbench_receive_and_start_under_hold_stops_after_the_hand_off(self):
        verifier = Verifier()
        spec = DecisionRequirement('os', Scope('project', 'p'), 'which system?', ('Windows', 'Linux'))
        bench = LocalPlanningWorkbench(self.database, owner=OWNER, command_verifier=verifier, hub_answers=HubJobAnswers(),
                                       requirements=[spec], askable_keys=['os'], decision_options={'os': {0, 1}},
                                       control_dir=self.control)
        self.addCleanup(bench.close)
        with self.assertRaises(PlanningClaimPaused) as caught:
            bench.receive_and_start(verifier.command, claim_id='planner')
        self.assertEqual(caught.exception.reason, 'hold')
        command_id = bench.inbox.receive(verifier.command).command_id
        self.assertEqual(bench.intake.get(command_id).state, 'awaiting_planning')
        # The later stages refuse a task that was never claimed, and write nothing.
        with self.assertRaises(PlanningError):
            bench.prepare_question(command_id, 'os')
        self.assertEqual(bench.gate.db.execute('SELECT count(*) FROM planning_questions').fetchone()[0], 0)
        self.assert_no_claim()

    def test_the_hub_worker_under_hold_takes_no_hub_lease_and_claims_nothing_locally(self):
        """The hub `work` lease needs a RUN authorization in force, so under HOLD no lease, no ledger row, no network call."""
        verifier = Verifier()
        spec = DecisionRequirement('os', Scope('project', 'p'), 'which system?', ('Windows', 'Linux'))
        source = HubJobAnswers()
        bench = LocalPlanningWorkbench(self.database, owner=OWNER, command_verifier=verifier, hub_answers=source,
                                       requirements=[spec], askable_keys=['os'], decision_options={'os': {0, 1}},
                                       control_dir=self.control)
        self.addCleanup(bench.close)
        intent = bench.inbox.receive(verifier.command)
        bench.inbox.dispatch(intent.command_id, bench.intake, enabled=True)
        task_id = bench.intake.get(intent.command_id).task_id

        class Client:
            calls = 0

            def work(self, **parameters):
                Client.calls += 1
                return {'job': {'run': 1, 'token': 'synthetic', 'rule': {'name': 'planner'},
                                'context': {'events': [{'subject': task_id, 'source': 'lab', 'type': 'planning.start'}], 'answers': []}},
                        'cancel': []}

            def result(self, *arguments):
                raise AssertionError('no receipt may be sent for a task that is not claimed')
        worker = PlanningHubWorker(bench, Client(), source, rule_name='planner', source_name='lab',
                                   initial_event_types=('planning.start',), enabled=True)
        with self.assertRaises(PlanningError):
            worker.step(claim_id='hub-claim-1')
        self.assertEqual(Client.calls, 0)   # no lease was taken
        self.assertEqual(bench.gate.db.execute('SELECT count(*) FROM planning_hub_runs').fetchone()[0], 0)
        self.assertEqual(bench.intake.get(intent.command_id).state, 'awaiting_planning')
        self.assert_no_claim()

    def test_the_hermes_pump_is_held_and_even_under_run_never_claims(self):
        from types import SimpleNamespace
        inbox_path = self.root / 'command-inbox.sqlite'

        class Pass:
            def verify(self, envelope):
                return envelope
        inbox = CommandInbox(inbox_path, verifier=Pass(), allowed_sources=[OWNER])
        command_id = inbox.receive(VerifiedIntent(OWNER, 'm1', 'synthetic request')).command_id
        inbox.close()
        config = SimpleNamespace(inbox_path=inbox_path, allowed_sources=[OWNER])
        intake_path = self.root / 'planning-intake.sqlite'

        def deliver(gate):
            with mock.patch.object(hermes_service, 'load_config', return_value={}), \
                    mock.patch.object(hermes_service.RuntimeConfig, 'from_environment', return_value=config), \
                    mock.patch.object(hermes_service, 'HANDOFF_RUN_PROTOCOL', gate), \
                    contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
                return hermes_service.main(['deliver-once', '--runtime-dir', str(self.root), '--enable-listener',
                                            '--control-dir', str(self.control), '--enable-delivery', '--command-id', command_id])
        # Under HOLD (setUp wrote it) the hand-off itself is refused, with the code gate on or off: no intake at all.
        self.assertEqual((deliver(False), deliver(True)), (1, 1))
        self.assertFalse(intake_path.exists())
        # A RUN naming the command, with the gate still off (as deployed): refused.
        write_control(self.control, run_document([command_id], [OWNER], granted_at=time.time() - 60))
        self.assertEqual(deliver(False), 1)
        self.assertFalse(intake_path.exists())
        # Only RUN and the code gate together hand it off, and the hand-off never claims planning.
        self.assertEqual(deliver(True), 0)
        self.assertEqual(self.rows(intake_path)['planning_intake'], 1)
        self.assert_no_claim(intake_path)

    def test_the_athena_entry_runs_under_hold_without_touching_any_intake(self):
        stop = threading.Event()
        status = self.control / 'status.json'

        def stop_after_the_first_cycle():
            for _ in range(200):
                if status.exists():
                    break
                stop.wait(0.05)
            stop.set()
        thread = threading.Thread(target=stop_after_the_first_cycle)
        thread.start()
        with contextlib.redirect_stdout(io.StringIO()):
            athena.run(self.control, stop, probe=lambda: True, interval=0.01)
        thread.join(30)
        self.assertEqual(json.loads(status.read_text())['consume_real_tasks'], False)
        self.assertEqual(sorted(path.name for path in self.root.glob('*.sqlite')), [])

    def test_no_database_connection_is_made_by_the_hold_checks(self):
        with mock.patch('sqlite3.connect', side_effect=AssertionError('the control check must not open a database')):
            self.assertEqual(athena.load_control(self.control), HOLD)
            from super_agent import planning_hold
            self.assertEqual(planning_hold.classify(self.control), 'hold')


class RaceTests(Entries):
    def test_forty_racing_claimers_under_hold_claim_nothing(self):
        intake = PlanningIntake(self.database, allowed_sources=[OWNER], control_dir=self.control, run_protocol=True)
        self.addCleanup(intake.close)
        for number in range(4):
            intake.accept_intent(Intent('c%d' % number, OWNER, 'm%d' % number, 'synthetic request'))
        results = []
        barrier = threading.Barrier(40)

        def work(index):
            module = PlanningIntake(self.database, allowed_sources=[OWNER], control_dir=self.control, run_protocol=True)
            try:
                barrier.wait(30)
                module.claim_for_planning('c%d' % (index % 4), claim_id='k%d' % index)
                results.append('claimed')
            except PlanningClaimPaused as error:
                results.append(error.reason)
            finally:
                module.close()
        threads = [threading.Thread(target=work, args=(index,)) for index in range(40)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join(60)
        self.assertEqual(Counter(results), Counter({'hold': 40}))
        self.assert_no_claim()

    def test_claimers_racing_a_control_file_that_flips_between_hold_and_run_stay_consistent(self):
        """Gate on, the control file toggling HOLD / valid RUN / garbage while 24 claimers run.

        Whatever interleaving happens, every claimed row has exactly one audit event and one ledger row naming the
        authorization, nothing outside the authorization is claimed, and no claimer is left in a transaction.
        """
        intake = PlanningIntake(self.database, allowed_sources=[OWNER], control_dir=self.control, run_protocol=True)
        self.addCleanup(intake.close)
        for number in range(6):
            intake.accept_intent(Intent('c%d' % number, OWNER, 'm%d' % number, 'synthetic request'))
        real_now = __import__('time').time()
        granted = run_document(['c0', 'c1', 'c2'], [OWNER], granted_at=real_now - 60, ttl=3600)
        stop = threading.Event()

        def flip():
            states = [HOLD, granted, None]
            index = 0
            while not stop.is_set():
                state = states[index % 3]
                index += 1
                if state is None:
                    (self.control / 'control.json').write_text('{garbage')
                    (self.control / 'control.json').chmod(0o600)
                else:
                    write_control(self.control, state)
        outcomes, barrier = [], threading.Barrier(24)

        def work(index):
            module = PlanningIntake(self.database, allowed_sources=[OWNER], control_dir=self.control, run_protocol=True)
            try:
                barrier.wait(30)
                for attempt in range(6):
                    command = 'c%d' % ((index + attempt) % 6)
                    try:
                        module.claim_for_planning(command, claim_id='k-%s' % command)
                        outcomes.append(('claimed', command))
                    except PlanningClaimPaused as error:
                        outcomes.append((error.reason, command))
                    except PlanningError:
                        outcomes.append(('refused', command))
                self.assertFalse(module.db.in_transaction)
            finally:
                module.close()
        flipper = threading.Thread(target=flip)
        flipper.start()
        threads = [threading.Thread(target=work, args=(index,)) for index in range(24)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join(120)
        stop.set()
        flipper.join(30)
        import sqlite3
        with contextlib.closing(sqlite3.connect(self.database)) as db:
            claimed = {row[0] for row in db.execute("SELECT command_id FROM planning_intake WHERE state='planning_claimed'")}
            self.assertTrue(claimed <= {'c0', 'c1', 'c2'}, claimed)
            audited = Counter(row[0] for row in db.execute(
                "SELECT command_id FROM planning_intake i JOIN planning_intake_audit a ON a.task_id=i.task_id WHERE a.event='planning_claimed'"))
            ledger = Counter(row[0] for row in db.execute('SELECT command_id FROM planning_claim_authorizations'))
            self.assertEqual(set(audited), claimed)
            self.assertEqual(set(ledger), claimed)
            self.assertTrue(all(count == 1 for count in audited.values()) and all(count == 1 for count in ledger.values()))
        self.assertEqual(len(outcomes), 24 * 6)
        self.assertTrue({kind for kind, _ in outcomes} <= {'claimed', 'hold', 'control_unavailable', 'revoked', 'refused', 'not_authorized'})


if __name__ == '__main__':
    unittest.main()
