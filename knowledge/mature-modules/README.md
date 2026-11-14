# Mature modules (成熟模块)

- A module that can be reused: declared in a plan, pinned to a fixed revision, with a maturity history.
- Stored: `ModuleCatalog` (`super_agent/modules.py`): `module_plans`, `planned_modules`, `module_versions` (append-only).
- Maturity: `candidate` → `verified` (with evidence and a fixed revision) → `retired`; or `candidate` → `retired`. Search returns
  verified modules only. Evidence is the caller's declaration; the catalog does not prove it.
- Searched first by the pre-planning reuse check (`docs/preplanning-reuse-check.md`).
- Record: `schema.json`; synthetic example: `example.json`.
