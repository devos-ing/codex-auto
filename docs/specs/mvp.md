# Codex Auto MVP specification

Status: approved

## Goal

Provide a maintainable Bun/TypeScript CLI that runs software-engineering tasks as fresh Codex stages while deterministically selecting existing Matt Pocock skills, model roles, and reasoning effort from validated task properties.

Reliability is preferred over token efficiency, then speed, then maximum intelligence.

## Scope

- `codex-auto "task"` and `codex-auto run "task"` create and process a durable run.
- A Luna-medium classifier reports task properties; it never directly selects a model.
- Pure routing policy selects optional discovery stages, planning, implementation, review, and narrowly scoped escalation.
- Each stage runs in a fresh `codex exec --json` process and returns a Zod-validated Context Packet.
- Review returns structured P0-P3 findings. P0, P1, and P2 return the durable run to implementation; a clean or P3-only review completes normally.
- The SQLite run ledger lives outside the target repository by default and supports status, approval, and resume.
- `--explain` renders route receipts. `--dry-run` creates and displays a conservative plan without starting Codex.
- `doctor` checks Bun, Codex CLI, CodeGraph, repository CodeGraph initialization, and Matt Pocock skills before use.
- Source TypeScript may contain neither the `any` nor `unknown` type.

## Non-goals

- Reimplementing a selected skill's methodology.
- Using `@openai/agents` in the core.
- Recursive in-process agents, distributed orchestration, remote state, UI, or plugin packaging.
- Automatically selecting Sol xhigh. That route requires explicit human approval and is deferred.
- A numeric per-stage retry limit. Repeated work remains visible and resumable.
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

Only one process may claim an active run at a time. A stale active claim is returned to a resumable state rather than silently starting a duplicate stage.

Every review-to-implementation transition stores the implementation stage index before starting the revision. SQLite retains every attempt, while stage input includes only the latest completed Context Packet for each stage kind. Review cycles have no numeric attempt cap.

## Acceptance criteria

- AC1: deterministic routing produces the approved role/effort/skill and an explanation for representative classifications.
- AC2: the ledger persists runs, stage attempts, packets, receipts, and events and can reopen a run after process restart.
- AC3: orchestration pauses at approval, resumes after approval, and completes the selected conditional path using fresh stage executions.
- AC4: the process adapter passes model, effort, skill prompt, sandbox, schema, repository, and JSONL options without shell interpolation and validates output.
- AC5: `doctor` reports actionable install or initialization commands for missing dependencies.
- AC6: lint, strict type checking, and tests pass, with source TypeScript banning both prohibited top types.
- AC7: blocking review findings durably return to implementation with the findings in context; P3-only reviews complete, and repeated review cycles keep stage input bounded.
