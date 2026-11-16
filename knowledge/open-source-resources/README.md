# Open-source resources (开源资源)

- A GitHub repository at a fixed revision, proposed by a person, the weekly collection or a collector batch
  (`docs/gemini-resource-intake.md`), and reviewed by the owner.
- Stored: `ResourceCatalog` (`super_agent/resource_catalog.py`) → `resource_candidates`, decisions in `resource_decisions`.
- Review status: `pending` 待审, `selected` 入库, `rejected` 拒绝, `deferred` 稍后看 (`docs/resource-review-status.md`).
  `selected` is not a license or code-safety approval.
- Published: only `selected` items, through `tools/export_resource_index.py` into the separate public index repository.
- Record: `schema.json`; synthetic example: `example.json`.
