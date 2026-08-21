# Project Context

## Terms

### Auto

The orchestration policy and CLI that selects a Codex stage, skill, model role, and reasoning effort. Auto owns routing; selected skills own methodology.

### Model role

A stable capability class (`luna`, `terra`, or `sol`) resolved to a configurable Codex model identifier at process launch.

### Stage

One fresh Codex execution with a single responsibility, explicit access level, selected skill, and structured output contract.

### Context Packet

The validated, compact output passed between stages instead of replaying full transcripts.

### Run ledger

The durable SQLite record of a task, its classification, selected stages, events, outputs, and current state.

### Escalation

A structured request emitted when a stage cannot continue without a different role or a human decision. Evidence, not additional effort alone, determines the route.

### Route receipt

The explainable record of which policy rule selected a stage, skill, model role, and reasoning effort.

### Benchmark

A durable paired Auto-versus-Normal experiment rooted at one immutable commit.

### Trial and variant

A trial is one isolated candidate worktree. Its variant is either the full Auto route or one ordinary direct Codex run.

### Participant metrics and evaluator metrics

Participant metrics measure the candidate run. Evaluator metrics measure the separate blind review and never count toward either candidate.

### Invalid trial

A trial with no valid quality observation because infrastructure, authentication, network, or process startup failed.
