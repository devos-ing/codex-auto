# Architecture

Codex Auto is a single-package modular monolith. Feature modules depend on shared contracts; infrastructure implements those contracts. The CLI composition root is the only place that wires concrete infrastructure.

## Components

- `features/routing`: Zod task classification, deterministic route policy, and route receipts.
- `features/runs`: Zod run model and public ledger operations.
- `features/orchestration`: conditional state machine, stage prompts, Context Packets, approval, resume, and escalation.
- `features/doctor`: local dependency diagnostics and installation guidance.
- `infrastructure/sqlite`: Bun SQLite implementation of the run ledger and migrations.
- `infrastructure/codex`: argument-safe `codex exec --json` adapter and structured output files.
- `infrastructure/system`: concrete dependency probes used by `doctor`.
- `app`: CLI parsing, output formatting, and dependency composition.

## Dependency direction

`cli → features → shared contracts ← infrastructure`

Features do not import Bun SQLite or spawn processes. No stage sees another stage's transcript; the orchestrator passes validated Context Packets and route receipts only.

## Data flow

Task → classification packet → deterministic route → fresh stage processes → validated packets → SQLite ledger → status/explain output.

Implementation receives workspace-write access. Classification, discovery, planning, escalation advice, and review are read-only. Sol xhigh is not present in the automatic policy.

## Operational constraints

- Bun is the runtime and package manager.
- Codex CLI, CodeGraph, and Matt Pocock skills are external prerequisites checked by `doctor`.
- SQLite defaults to the user's application-data directory; `CODEX_AUTO_HOME` overrides it for automation and tests.
- SQLite WAL plus a transactional run claim prevents concurrent owners.
- Active owners renew a lease. Reclaiming an expired lease marks unfinished attempts interrupted and records a recovery event before resuming. Owner-token fencing prevents stale workers from writing late stage or run results, and a lost heartbeat aborts the active Codex process.
- Codex JSONL activity is forwarded through an injected event sink into the run ledger before process failures are raised.
- Runtime data is never written into the target repository unless the override points there.
