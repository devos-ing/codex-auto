# Architecture

Codex Auto is a single-package modular monolith. Feature modules depend on shared contracts; infrastructure implements those contracts. The CLI composition root is the only place that wires concrete infrastructure.

## Components

- `features/routing`: Zod task classification, deterministic route policy, and route receipts.
- `features/runs`: Zod run model and public ledger operations.
- `features/context`: strict approved-plan, plan-reference, and target-specific Stage Context contracts plus the pure context assembler.
- `features/orchestration`: conditional state machine, stage prompts, Context Packets, approval, resume, and escalation.
- `features/doctor`: local dependency diagnostics and installation guidance.
- `features/benchmark`: durable paired scheduling, state transitions, metrics, comparison rules, and report rendering behind injected ports.
- `infrastructure/sqlite`: Bun SQLite implementation of the run ledger and migrations.
- `infrastructure/sqlite/sqlite-benchmark-ledger`: a separate SQLite benchmark adapter on the same WAL database.
- `infrastructure/codex`: argument-safe `codex exec --json` adapter and structured output files.
- `infrastructure/git`: isolated Git worktree creation, patch capture, and removal.
- `infrastructure/system`: acceptance-command verification, immutable environment probes, and doctor filesystem probes.
- `app/auto-benchmark-participant` and the direct participant/evaluator adapters translate the ordinary run ledger and Codex process boundary into benchmark ports.
- `app/run-event-relay` synchronously mirrors already-persisted Auto JSONL events into an active benchmark trial so crash recovery retains partial cost evidence.
- `infrastructure/system`: concrete dependency probes used by `doctor`.
- `app`: CLI parsing, output formatting, and dependency composition.

## Dependency direction

`cli → features → shared contracts ← infrastructure`

Features do not import Bun SQLite or spawn processes. Structured stage execution follows:

`SQLite RunLedger → Orchestrator → ContextAssembler → typed StageContext → StageExecutor`

The `ContextAssembler` is pure and SQLite-independent: the orchestrator loads durable records through `RunLedger`, validates and assembles the target projection, then invokes the executor. No stage sees another stage's transcript or generic packet history.

The CLI composition root wires Git worktrees, both SQLite ledgers, Auto and direct participants, the verifier, evaluator, and environment probe. Benchmark approval is carried into both candidate boundaries; the direct candidate receives explicit implementation and workspace-write authorization. Benchmark feature code owns the cleanup decision; Git infrastructure performs removal only when requested by the feature.

## Data flow

Task → classification packet → deterministic route → fresh stage processes → validated packets → SQLite ledger → status/explain output. Every executed stage receives a dedicated strict output schema; pre-plan stages expose only the common packet fields, so every advertised root property is required by the Codex structured-output boundary. Model-facing implementation, review, and escalation-result schemas exclude `planReference`; after parsing the model body, orchestration attaches the authoritative reference from the validated Stage Context and validates the complete durable packet. Investigation is consumed by planning once; after approval, downstream stages receive the approved-plan projection and incremental target state only. A review packet with P0/P1/P2 findings moves the durable cursor back to implementation; the latest completed review is authoritative, and a clean or P3-only packet advances to completion.

Approval persists an immutable v1 plan and its canonical SHA-256 reference in the shared global SQLite ledger through migration v4. Implementation reports cumulative, monotonic `completedStepIds`; stage attempt input and `context.assembled` events persist only compact context metadata (plan reference, serialized bytes, source count, included sections, and target stage). The assembled projection remains in memory, while the approved plan remains on the run record.

Implementation receives workspace-write access. Classification, discovery, planning, escalation advice, and review are read-only. Planning is an output-only boundary: selected methodology informs the Proposed Plan, while Auto owns persistence and approval; the stage neither publishes issues nor treats unavailable writes, tracker effects, or immediate user confirmation as escalation evidence. Sol xhigh is not present in the automatic policy.

## Operational constraints

- Bun is the runtime and package manager.
- Codex CLI, CodeGraph, and Matt Pocock skills are external prerequisites checked by `doctor`.
- SQLite defaults to the user's application-data directory; `CODEX_AUTO_HOME` overrides it for automation and tests.
- SQLite WAL plus a transactional run claim prevents concurrent owners.
- Active owners renew a lease. Reclaiming an expired lease marks unfinished attempts interrupted and records a recovery event before resuming. Owner-token fencing prevents stale workers from writing late stage or run results, and a lost heartbeat aborts the active Codex process.
- Codex JSONL activity is forwarded through an injected event sink into the run ledger before process failures are raised. Active Auto benchmarks receive the same validated event through the app relay only after that durable write.
- Benchmark quality evaluation is pair-scoped by repetition. If either Auto or Normal is invalid or missing, the ready peer retains its participant evidence but becomes invalid without an evaluator invocation; other repetitions remain independently evaluable.
- Runtime data is never written into the target repository unless the override points there.
- SQLite retains the complete attempt history. To keep repeated review cycles from growing model input without bound, assembly selects only the target's current approved-plan projection and bounded incremental state.
