import tempfile
import unittest
from pathlib import Path

from super_agent.knowledge import AccessContext, AccessDenied, EntryNotFound, KnowledgeStore, Scope


class KnowledgeTests(unittest.TestCase):
    def setUp(self):
        self.store = KnowledgeStore()
        self.addCleanup(self.store.close)
        self.project = Scope("project", "p1")
        self.other = Scope("project", "p2")
        self.client = Scope("client", "p1")
        self.glob = Scope("global")
        self.context = AccessContext("tenant-a", "alice", {self.project, self.other, self.client, self.glob})

    def add(self, scope=None, context=None, **changes):
        args = dict(kind="decision", title="Storage", content="Use SQLite", source="meeting:42", status="confirmed")
        args.update(changes)
        return self.store.add(context or self.context, scope or self.project, **args)

    def test_deny_by_default_and_missing_context(self):
        denied = AccessContext("tenant-a", "alice")
        for context in (denied, None):
            with self.assertRaises(AccessDenied):
                self.store.list_entries(context, self.project)
            with self.assertRaises(AccessDenied):
                self.store.add(context, self.project, kind="knowledge", title="t", content="c", source="s")

    def test_exact_scope_isolation(self):
        entry = self.add()
        for scope in (self.other, self.client, self.glob):
            self.assertEqual([], self.store.list_entries(self.context, scope))
            self.assertEqual([], self.store.audit(self.context, scope))
            with self.assertRaises(EntryNotFound):
                self.store.get(self.context, scope, entry["id"])
        global_only = AccessContext("tenant-a", "alice", {self.glob})
        with self.assertRaises(AccessDenied):
            self.store.list_entries(global_only, self.project)

    def test_tenants_cannot_read_or_replace_other_tenant(self):
        entry = self.add(self.glob)
        other = AccessContext("tenant-b", "bob", {self.glob})
        self.assertEqual([], self.store.list_entries(other, self.glob))
        self.assertEqual([], self.store.audit(other, self.glob))
        for operation in (lambda: self.store.get(other, self.glob, entry["id"]),
                          lambda: self.store.history(other, self.glob, entry["id"]),
                          lambda: self.store.supersede(other, self.glob, entry["id"], content="Replace", source="s")):
            with self.assertRaises(EntryNotFound):
                operation()
        self.assertEqual(1, len(self.store.list_entries(self.context, self.glob)))

    def test_versions_retain_original_and_source(self):
        first = self.add()
        second = self.store.supersede(self.context, self.project, first["id"], content="Use PostgreSQL", source="meeting:43")
        original = self.store.get(self.context, self.project, first["id"])
        self.assertEqual("Use SQLite", original["content"])
        self.assertEqual("confirmed", original["status"])
        self.assertTrue(original["is_superseded"])
        self.assertEqual(first["id"], second["supersedes_id"])
        self.assertEqual([1, 2], [e["version"] for e in self.store.history(self.context, self.project, second["id"])])
        self.assertEqual([second], self.store.list_entries(self.context, self.project))
        self.assertEqual(2, len(self.store.list_entries(self.context, self.project, include_superseded=True)))
        events = self.store.audit(self.context, self.project)
        self.assertEqual(["create", "supersede"], [e["action"] for e in events])
        self.assertEqual("meeting:43", events[1]["source"])
        self.assertEqual("alice", events[1]["actor_id"])
        with self.assertRaises(ValueError):
            self.store.supersede(self.context, self.project, first["id"], content="Fork", source="s")

    def test_invalid_replacement_rolls_back(self):
        first = self.add()
        with self.assertRaises(ValueError):
            self.store.supersede(self.context, self.project, first["id"], content="", source="s")
        self.assertFalse(self.store.get(self.context, self.project, first["id"])["is_superseded"])
        self.assertEqual(1, len(self.store.audit(self.context, self.project)))
        self.add(content="Later write still works")

    def test_reject_common_credentials_before_storage(self):
        for secret in ("password=hunter2", '"api_key": "secret"', "密码：abc", "Bearer abc.def", "-----BEGIN PRIVATE KEY-----"):
            for field in ("title", "content", "source"):
                with self.assertRaises(ValueError):
                    self.add(**{field: secret})
        self.assertEqual([], self.store.audit(self.context, self.project))

    def test_validation_and_injection_is_literal(self):
        for changes in ({"source": ""}, {"status": "approved"}, {"kind": "password"}):
            with self.assertRaises(ValueError):
                self.add(**changes)
        for args in (("global", "id"), ("project", ""), ("unknown", "id")):
            with self.assertRaises(ValueError):
                Scope(*args)
        entry = self.add(content="'; DROP TABLE knowledge_entries; --")
        self.assertEqual(entry, self.store.get(self.context, self.project, entry["id"]))

    def test_persists_across_reopen(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "knowledge.sqlite"
            with KnowledgeStore(path) as store:
                entry = store.add(self.context, self.project, kind="knowledge", title="t", content="c", source="s")
            with KnowledgeStore(path) as store:
                self.assertEqual(entry, store.get(self.context, self.project, entry["id"]))
                self.assertEqual(1, len(store.audit(self.context, self.project)))


if __name__ == "__main__":
    unittest.main()

class KnowledgeSearchTests(unittest.TestCase):
    def test_search_returns_current_confirmed_in_explicit_scope_only(self):
        from super_agent.knowledge import KnowledgeStore,Scope,AccessContext,AccessDenied
        db=KnowledgeStore(); a=Scope('client','a'); b=Scope('client','b')
        ctx=AccessContext('tenant','owner',frozenset({a})); other=AccessContext('tenant','owner',frozenset({b}))
        try:
            db.add(ctx,a,kind='decision',title='询问范围',content='普通小问题自行决定',source='user:1',status='confirmed')
            db.add(ctx,a,kind='knowledge',title='待确认',content='普通事项',source='source:2',status='draft')
            db.add(other,b,kind='decision',title='客户 B',content='普通内容',source='user:3',status='confirmed')
            result=db.search(ctx,a,'普通');self.assertEqual(len(result),1);self.assertEqual(result[0]['source'],'user:1')
            with self.assertRaises(AccessDenied):db.search(ctx,b,'普通')
            self.assertEqual(len(db.search(ctx,a,'普通',confirmed_only=False)),2)
        finally:db.close()
    def test_draft_cannot_silently_displace_confirmed_decision(self):
        from super_agent.knowledge import KnowledgeStore,Scope,AccessContext
        db=KnowledgeStore(); scope=Scope('global'); ctx=AccessContext('tenant','owner',frozenset({scope}))
        try:
            e=db.add(ctx,scope,kind='decision',title='批准规则',content='保持既有决定',source='user:1',status='confirmed')
            with self.assertRaises(ValueError):db.supersede(ctx,scope,e['id'],content='草案',source='draft:1',status='draft')
            self.assertEqual(db.search(ctx,scope,'既有')[0]['id'],e['id'])
        finally:db.close()
