# Codex Auto MVP specification

Status: approved

## Goal

Provide a maintainable Bun/TypeScript CLI that runs software-engineering tasks as fresh Codex stages while deterministically selecting existing Matt Pocock skills, model roles, and reasoning effort from validated task properties.

Reliability is preferred over token efficiency, then speed, then maximum intelligence.

## Scope

- `codex-auto "task"` and `codex-auto run "task"` create and process a durable run.
- A Luna-medium classifier reports task properties; it never directly selects a model.
- Pure routing policy selects optional discovery stages, planning, implementation, review, and narrowly scoped escalation.
- Each stage runs in a fresh `codex exec --json` process and returns a Zod-validated Context Packet through a dedicated strict output schema. Pre-plan schemas advertise only common packet fields, and every advertised root property is required.
- The plan stage returns a structured Proposed Plan; approval pins its immutable v1 canonical JSON snapshot and SHA-256 Plan Reference before workspace-write execution. Downstream models never generate or copy this reference: orchestration attaches it from validated Stage Context after parsing each model result.
- Implementation, review, and escalation receive strict target-specific Stage Context rather than transcripts or generic packet history.
- Review returns structured P0-P3 findings. P0, P1, and P2 return the durable run to implementation; a clean or P3-only review completes normally.
- The SQLite run ledger lives outside the target repository by default and supports status, approval, and resume.
- `--explain` renders route receipts. `--dry-run` creates and displays a conservative plan without starting Codex.
- `doctor` checks Bun, Codex CLI, CodeGraph, repository CodeGraph initialization, and Matt Pocock skills before use.
- Real-task benchmark approval authorizes both Auto and Normal candidate writes. Quality evaluation runs only for comparable same-repetition pairs; skipped peers retain participant evidence and become invalid.
- Source TypeScript may contain neither the `any` nor `unknown` type.

## Non-goals

- Reimplementing a selected skill's methodology.
- Using `@openai/agents` in the core.
- Recursive in-process agents, distributed orchestration, remote state, UI, or plugin packaging.
- Automatically selecting Sol xhigh. That route requires explicit human approval and is deferred.
- A numeric per-stage retry limit. Repeated work remains visible and resumable.
- Runtime isolation of globally discovered skills and plugins. It remains a separate optimization from structured context.
- Creating commits, GitHub Issues, or modifying global Codex configuration.

## Public interfaces and test seams

1. CLI command/output/exit behavior through an injected terminal port.
2. Classification and pure route policy through Zod-validated values.
3. Run operations through the public run-ledger API, never raw SQL in tests.
4. Codex execution through a spawned-process port and JSONL/final-output protocol.
5. Orchestration through an injected stage executor and run-ledger API.

## Task classification

The classifier returns task type, scope, ambiguity and architecture risk from 0–10, repository-research need, and security/concurrency/irreversibility flags. Zod rejects extra or invalid fields.

## Routing policy

- Classification: Luna medium, no skill, read-only.
- Ambiguity at least 6: `grilling`, Terra high, read-only.
- Repository research: `founding-engineer`; Luna high for local/small work, otherwise Terra high; read-only.
- Architecture risk at least 7, or security/concurrency/irreversibility: `cto`, Sol high, read-only.
- Plan: `to-spec`, Terra high, read-only.
- Implementation: `tdd`; Luna high only for small, local, low-risk work, otherwise Terra high; workspace-write.
- Review: `code-review`, Terra high, read-only.
- Review findings include priority, summary, concrete evidence, and required change. A blocking review resumes the nearest preceding implementation stage without another approval prompt.
- An `ESCALATE` packet routes a narrow resolution to `cto`, Sol high, then resumes the interrupted stage. Auto never raises only the reasoning effort on the same model role.

## State and approval

Runs move conditionally through `created`, active stages, `awaiting_approval`, `needs_decision`, `failed`, and `completed`. Planning pauses for approval unless `--yes` was supplied. `approve` and `resume` continue the same run from the ledger.

Only one process may claim an active run at a time. A stale active claim is returned to a resumable state rather than silently starting a duplicate stage. The shared global SQLite migration v4 keeps legacy runs readable while adding the pinned plan fields.

Manual approval and `--yes` use the same atomic pinning operation: parse the proposed plan, canonicalize it, persist the v1 snapshot and digest, and record approval. A run missing its plan, a stored plan/digest mismatch, or a stale result reference enters `needs_decision` with an explanatory event; no plan is reconstructed or mutated.

Every review-to-implementation transition stores the implementation stage index before starting the revision. `completedStepIds` are cumulative and monotonic, and the latest completed review alone determines which blocking findings remain unresolved. Resolution advice is provided only to the target stage's first resumed completed attempt. Review cycles have no numeric attempt cap.

Prompts render in stable order: orchestration instruction, task, canonical plan or review projection, stage-specific incremental context, then stage instruction and selected skill. Planning is explicitly output-only: read-only is expected, Auto persists and approves the Proposed Plan, and unavailable workspace writes, issue-tracker publication, or immediate user confirmation do not justify escalation. Attempt inputs stay compact while `context.assembled` records the assembled context metadata.

## Acceptance criteria

- AC1: deterministic routing produces the approved role/effort/skill and an explanation for representative classifications.
- AC2: the ledger persists runs, stage attempts, packets, receipts, and events and can reopen a run after process restart.
- AC3: orchestration pauses at approval, resumes after approval, and completes the selected conditional path using fresh stage executions.
- AC4: the process adapter passes model, effort, skill prompt, sandbox, schema, repository, and JSONL options without shell interpolation and validates output.
- AC5: `doctor` reports actionable install or initialization commands for missing dependencies.
- AC6: lint, strict type checking, and tests pass, with source TypeScript banning both prohibited top types.
- AC7: blocking review findings durably return to implementation with the findings in context; P3-only reviews complete, and repeated review cycles keep stage input bounded.
- AC8: approval and resume preserve the immutable plan reference; downstream model schemas exclude it, orchestration attaches it from validated Stage Context, and missing, mismatched, and stale plan context becomes `needs_decision` before an unsafe stage runs.
- AC9: stage prompts use the stable ordering and bounded target projection; no stage receives a transcript or generic packet history.
- AC10: benchmark reports include Structured context bytes per stage and variant. Normal reporting `0` means no structured context was assembled, not that its prompt was empty.
- AC11: every stage structured-output schema is strict and accepted by the Codex boundary; pre-plan schemas contain no plan, implementation, or review sibling fields.
- AC12: benchmark approval reaches both candidate prompts, and an invalid or missing peer prevents evaluator spend for that repetition without discarding the ready participant's metrics, verification, or patch.
