# Customer material (客户资料): structure only

**No real customer material belongs in this repository, ever.** This directory holds the structure (`schema.json`) and this file;
its `.gitignore` refuses anything else, and `tests/test_knowledge_layout.py` fails if any other file appears here.

- What it is on the server: knowledge entries in a `client:<id>` scope (requirements, decisions and rules that belong to one
  customer), and attachments in the Heracles quarantine (`super_agent/asset_quarantine.py`; quarantined only, never released
  automatically: `docs/quarantine-scan-release.md`).
- Isolation: one client's scope is invisible to other clients and is not promoted to global automatically.
- Backups that contain it stay private (`docs/ops-backup-restore.md`); logs never contain it (`docs/structured-logging.md`).
- There is deliberately no `example.json`: even a synthetic example here could be mistaken for a template to fill with real data.
