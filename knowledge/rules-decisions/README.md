# Rules and decisions (规则决策)

- **Rule:** a standing instruction for a scope ("always run the tests before a handoff"). **Decision:** the answer to one question
  ("deployment.os = Linux"), usually from the owner's card answer.
- Stored: `KnowledgeStore.add(kind='rule'|'decision')` → `knowledge_entries` (append-only audit in `knowledge_audit`).
- Status: `draft` (no effect), `confirmed` (in effect), `rejected`. The reuse check and the decision gate read **confirmed** entries
  only; a change to confirmed rules invalidates a pending preflight run.
- Written by: the owner's verified answers (`PlanningAnswers`), or a person through trusted code. Free text from an answer is stored
  as knowledge `draft`, never as a confirmed decision.
- Record: `schema.json`; synthetic example: `example.json`.
