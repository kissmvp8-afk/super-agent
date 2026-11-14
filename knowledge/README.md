# Knowledge: six logical categories

The system's knowledge lives in SQLite stores on the server. This directory **does not hold that data**: it defines, for each of
the six logical categories, what a record is (`schema.json`, JSON Schema 2020-12), where it is stored, and the rules around it
(`README.md`). Five categories also have a synthetic `example.json`. Customer material has a structure only, and its directory refuses
everything else (`.gitignore`, and a test).

| Category | Directory | Stored in (code) | Status values |
| --- | --- | --- | --- |
| Rules and decisions (规则决策) | `rules-decisions/` | `KnowledgeStore`, kinds `rule` and `decision` (`knowledge_entries`) | draft, confirmed, rejected |
| Mature modules (成熟模块) | `mature-modules/` | `ModuleCatalog` (`module_plans`, `planned_modules`, `module_versions`) | candidate, verified, retired |
| Project tasks (项目任务) | `project-tasks/` | `CommandInbox` (`command_intents`), `PlanningIntake` (`planning_intake`), delivery ledger | inbox: pending, claimed, accepted, uncertain; intake: awaiting_planning, planning_claimed |
| Customer material (客户资料) | `customer-data/` | client-scoped `KnowledgeStore` entries; Heracles quarantine | structure only |
| Knowledge and experience (知识经验) | `knowledge-experience/` | `KnowledgeStore`, kind `knowledge` | draft, confirmed, rejected |
| Open-source resources (开源资源) | `open-source-resources/` | `ResourceCatalog` (`resource_candidates`) | pending, selected, rejected, deferred |

## Scope (applies to every category)

Every record belongs to one tenant and one scope: `global`, `project:<id>` or `client:<id>` (`super_agent/knowledge.py`). A project
sees its own scope; global lookups need an explicit grant; one client's material is never visible to another client or promoted
to global automatically.

## Rules

- Only `confirmed` rules and decisions take effect. A model's or a collector's output enters as draft or pending, never as confirmed.
- Real customer material, credentials, receipts and production databases are never committed to this repository.
- The schemas describe the logical record. The databases are the authority; `tests/test_knowledge_layout.py` keeps the enums here
  equal to the values the code enforces.
