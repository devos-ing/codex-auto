# Agent and Contributor Guidance Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Create a short root `AGENTS.md` that routes agents and contributors to focused maintenance, library, and coding-standard guidance.

**Architecture:** Keep domain language and system architecture in their existing authoritative files. Add three single-purpose documents under `docs/development/`, then make `AGENTS.md` a concise navigation and non-negotiables layer that preserves the existing Deliver Code block and workflow requirements.

**Tech Stack:** Markdown, Bun, TypeScript, Zod, Citty, Chalk, Prettier, `bun:test`

---

### Task 1: Document the maintenance model

**Files:**
- Create: `docs/development/maintenance.md`

- [ ] **Step 1: Create the maintenance guide**

Create `docs/development/maintenance.md` with exactly this content:

```markdown
# Maintaining Codex Auto

Codex Auto is a Bun/TypeScript modular monolith. Keep changes inside the existing dependency direction:

`CLI and app composition → features → ports ← infrastructure`

Read [`../../CONTEXT.md`](../../CONTEXT.md) for domain language and [`../architecture.md`](../architecture.md) for the current component map before changing cross-module behavior.

## Where changes belong

- `src/features/` owns domain rules, state transitions, schemas, and infrastructure-independent ports.
- `src/infrastructure/` implements feature ports for Codex, SQLite, Git, and the local system.
- `src/app/` parses input, renders output, adapts ports, and wires concrete dependencies.
- `src/cli.ts` is the executable composition root; keep business decisions out of it.
- `tests/` mirrors the source boundaries and exercises behavior through public contracts.

Feature modules must not import SQLite adapters, process runners, or other concrete infrastructure. Introduce or extend a feature-owned port when domain behavior needs a new external capability, implement it in infrastructure, and wire it in `src/app/` or `src/cli.ts`.

## Stable seams

Preserve these seams when maintaining behavior:

- CLI behavior goes through the injected `Terminal` and command handlers.
- Run persistence goes through `RunLedger`; tests do not reach into raw SQL.
- Stage execution goes through `StageExecutor` and `CodexProcessRunner`.
- Doctor checks go through `DoctorProbe`.
- Benchmark orchestration depends on the ports in `src/features/benchmark/ports.ts`.

New external effects should follow the same pattern: define the smallest feature-facing contract, inject it, and test feature decisions with a fake or stub.

## Change workflow

1. Read the relevant specification, design, ADR, and architecture section.
2. Identify the feature contract and observable behavior before editing infrastructure.
3. Change schemas and ports first when a boundary changes.
4. Implement the feature rule, then its infrastructure adapter and composition wiring.
5. Add or update focused tests in the matching `tests/` area.
6. Run `bun run format`, then `bun run check`.

For process and filesystem work, pass argument arrays rather than interpolated shell commands, propagate `AbortSignal`, clean temporary resources, and keep runtime state outside the target repository unless an explicit override requests otherwise.

For run or benchmark lifecycle changes, preserve transactional ownership, lease renewal, owner-token fencing, resumability, and durable event ordering. Add tests for interrupted, stale-owner, and partial-evidence behavior when those paths are affected.

## Keep documentation current

Update guidance in the same change that invalidates it:

- Domain vocabulary: `CONTEXT.md`
- Component boundaries or data flow: `docs/architecture.md`
- Durable architectural decisions: `docs/adr/`
- Bounded implementation designs: `docs/design/`
- Approved behavior: `docs/specs/`
- Tool or dependency roles: `docs/development/libraries.md`
- Repository-wide implementation rules: `docs/development/coding-standards.md`
- Maintenance workflow or test seams: this file

Link to an authoritative section instead of copying it. Configuration files remain authoritative when prose and executable policy disagree.
```

- [ ] **Step 2: Verify the guide has the required boundaries and workflows**

Run:

```bash
rtk rg -n "dependency direction|Where changes belong|Stable seams|Change workflow|Keep documentation current" docs/development/maintenance.md
```

Expected: one match for each required section or concept, with no missing heading.

- [ ] **Step 3: Commit the maintenance guide**

```bash
rtk git add docs/development/maintenance.md
rtk git commit -m "docs: add maintenance guidance"
```

Expected: the commit contains only `docs/development/maintenance.md`.

### Task 2: Document the library policy

**Files:**
- Create: `docs/development/libraries.md`

- [ ] **Step 1: Create the library guide**

Create `docs/development/libraries.md` with exactly this content:

```markdown
# Libraries and tools

[`../../package.json`](../../package.json) is the source of truth for dependency versions and scripts. [`../../bun.lock`](../../bun.lock) locks the installed dependency graph; do not maintain version numbers in this guide.

## Runtime and language

### Bun

Bun is the runtime, package manager, test runner, and source CLI launcher. Use `bun install` for dependencies, `bun run` for scripts, and `bun test` for tests. Bun-specific APIs belong in infrastructure or composition code when they perform external effects.

### TypeScript

All source, tests, and repository scripts use TypeScript in ESM mode. The project uses strict compiler options; preserve `.ts` import extensions and let `tsconfig.json` define the exact policy.

## Runtime dependencies

### Zod

Use Zod for trust boundaries: CLI input, Codex JSONL and structured output, persisted records, configuration, and packets passed between stages. Export a schema and infer its TypeScript type with `z.infer` when the runtime and static contracts represent the same value.

Do not add schema parsing to already-validated internal values merely for ceremony. Parse when data enters a boundary or when persisted or external data is reconstructed.

### Citty

Use Citty for CLI argument parsing in the app layer. Convert parsed arguments into a Zod-validated application input before invoking feature behavior. Routing and domain decisions do not belong in Citty handlers.

### Chalk

Use Chalk only for terminal presentation. Domain and infrastructure modules return structured values or errors and do not produce colored output.

## Development dependencies

### Prettier

Prettier owns mechanical formatting. Run `bun run format` before verification; do not hand-format against `.prettierrc.json`.

### `bun:test`

Use `describe`, `test`, and `expect` from `bun:test`. Prefer behavior-focused tests through public ports and injected dependencies. Use temporary directories for filesystem and SQLite tests, and remove them after each test.

## Standard library first

Prefer platform APIs from `node:*` or Bun before adding a package for a small capability. Keep filesystem, process, path, crypto, and temporary-directory operations behind infrastructure or injected seams when feature tests need isolation.

## Adding or replacing a dependency

Before adding a dependency:

1. Confirm the standard library and current dependencies cannot meet the need clearly.
2. Keep the dependency in the narrowest layer that requires it.
3. Add it to `dependencies` only when production code imports it; otherwise use `devDependencies`.
4. Commit the resulting `bun.lock` change.
5. Update this guide if the dependency establishes a project-wide convention.
6. Run `bun run check`.
```

- [ ] **Step 2: Verify every current direct tool and dependency is covered**

Run:

```bash
rtk rg -n "Bun|TypeScript|Zod|Citty|Chalk|Prettier|bun:test" docs/development/libraries.md
```

Expected: every listed runtime or development tool has a dedicated section or policy statement.

- [ ] **Step 3: Commit the library guide**

```bash
rtk git add docs/development/libraries.md
rtk git commit -m "docs: describe library policy"
```

Expected: the commit contains only `docs/development/libraries.md`.

### Task 3: Document the coding standards

**Files:**
- Create: `docs/development/coding-standards.md`

- [ ] **Step 1: Create the coding-standard guide**

Create `docs/development/coding-standards.md` with exactly this content:

```markdown
# Coding standards

The executable policies in [`../../tsconfig.json`](../../tsconfig.json), [`../../.prettierrc.json`](../../.prettierrc.json), and [`../../scripts/check-source.ts`](../../scripts/check-source.ts) take precedence over this summary.

## TypeScript

- Keep strict TypeScript enabled and satisfy all current compiler checks.
- Do not use the `any` or `unknown` types; the source checker rejects both tokens in TypeScript files.
- Prefer Zod schemas plus `z.infer` for values that cross runtime boundaries.
- Use explicit discriminated unions and exhaustive control flow for state and outcome variants.
- Use `import type` when an import exists only for type checking.
- Preserve ESM imports with explicit `.ts` extensions.
- Avoid broad type assertions. Narrow through schemas, control flow, or small typed test fakes.

## Boundaries and dependencies

- Keep domain rules and state transitions in `src/features/`.
- Let features declare ports; concrete adapters in `src/infrastructure/` implement them.
- Wire concrete dependencies only in `src/app/` and the `src/cli.ts` composition root.
- Pass compact, validated Context Packets between stages; do not replay full transcripts.
- Keep automatic routing deterministic and explainable through route receipts.

Use constructor or function injection for clocks, IDs, terminals, process runners, ledgers, probes, and other effects that tests must control. Keep contracts focused on the behavior the feature needs rather than the full concrete implementation.

## Validation and persistence

Parse untrusted input at the edge where it enters the system. This includes CLI arguments, environment-backed configuration, Codex protocol events, structured model output, and values loaded from SQLite.

Keep migrations and SQL inside SQLite adapters. Tests should exercise the public ledger API. When changing persisted state, update schema validation, migrations, reads, and writes together and cover reopen or resume behavior.

## Processes, failures, and cleanup

- Spawn processes with argument arrays; never interpolate task text into a shell command.
- Propagate `AbortSignal` through long-running operations.
- Record validated JSONL events before surfacing process failure when partial evidence is required.
- Throw errors with actionable internal context at the failing boundary.
- Keep CLI failure output stable and avoid exposing credentials, prompts, or unvalidated process output.
- Release claims, timers, subscriptions, worktrees, and temporary files in `finally` blocks or equivalent guaranteed cleanup paths.

## Tests

- Mirror source areas under `tests/` and name files `*.test.ts`.
- Test observable behavior through exported functions, classes, schemas, and ports.
- Inject lightweight fakes for feature tests; use real SQLite or filesystem adapters only when testing those adapters.
- Cover success, validation failure, interruption, and recovery when the changed behavior supports those outcomes.
- Assert route receipts, state transitions, persisted evidence, terminal output, and exit codes where they are part of the contract.
- Keep tests deterministic with injected clocks, IDs, temporary paths, or controlled process runners.

## Formatting and verification

Run:

```bash
bun run format
bun run check
```

`bun run check` is the handoff gate: formatting check, source policy, strict type checking, and the full test suite must pass.
```

- [ ] **Step 2: Verify the hard policies appear in the guide**

Run:

```bash
rtk rg -n "any|unknown|Zod|argument arrays|AbortSignal|bun run check" docs/development/coding-standards.md
```

Expected: the strict type, validation, process safety, cancellation, and verification policies are all present.

- [ ] **Step 3: Commit the coding standards**

```bash
rtk git add docs/development/coding-standards.md
rtk git commit -m "docs: add coding standards"
```

Expected: the commit contains only `docs/development/coding-standards.md`.

### Task 4: Turn `AGENTS.md` into the routing index

**Files:**
- Modify: `AGENTS.md`

- [ ] **Step 1: Replace `AGENTS.md` with the concise routing index**

Preserve the Deliver Code marker block and replace the complete file with this content:

```markdown
<!-- deliver-code:start -->
## Deliver Code navigation

- Domain language: `CONTEXT.md`
- Current architecture: `docs/architecture.md`
- Durable decisions: `docs/adr/`
- Bounded designs: `docs/design/`
- Approved specifications: `docs/specs/`
- Local tickets and resume state: `.scratch/deliver-code/`
- Heavy research and source material: `/Users/roy/Documents/ChatGPT/codex-auto.knowledge`
<!-- deliver-code:end -->

## Start here

Read only the guidance relevant to the change:

- Domain terminology: [`CONTEXT.md`](CONTEXT.md)
- Architecture and dependency direction: [`docs/architecture.md`](docs/architecture.md)
- Maintenance workflow and test seams: [`docs/development/maintenance.md`](docs/development/maintenance.md)
- Approved libraries and dependency policy: [`docs/development/libraries.md`](docs/development/libraries.md)
- Coding and testing standards: [`docs/development/coding-standards.md`](docs/development/coding-standards.md)

## Non-negotiables

- Keep feature code independent of concrete infrastructure; wire adapters in the app or CLI composition root.
- Validate external, persisted, and cross-stage data with Zod schemas.
- Preserve CLI behavior through the injected `Terminal` and command-handler test seams.
- Do not use `any` or `unknown` in TypeScript source.

## Development workflow

- Run `bun run format` before verification; CI enforces `format:check`.
- Run `bun run check` before handoff.
- Update the focused guidance document when a change invalidates it; do not duplicate context in this file.
```

- [ ] **Step 2: Verify the index is concise and all focused guides are linked**

Run:

```bash
rtk wc -l AGENTS.md
rtk rg -n "docs/development/(maintenance|libraries|coding-standards)\.md" AGENTS.md
```

Expected: `AGENTS.md` is 40 lines or fewer and contains one link to each focused guide.

- [ ] **Step 3: Review the diff for preservation of existing guidance**

Run:

```bash
rtk git diff -- AGENTS.md
```

Expected: the Deliver Code block, `bun run format`, `bun run check`, and the `Terminal` test seam remain present; the new content adds navigation without embedding the full project context.

- [ ] **Step 4: Commit the routing index**

```bash
rtk git add AGENTS.md
rtk git commit -m "docs: structure agent guidance"
```

Expected: the commit contains only `AGENTS.md`.

### Task 5: Verify the complete documentation structure

**Files:**
- Verify: `AGENTS.md`
- Verify: `docs/development/maintenance.md`
- Verify: `docs/development/libraries.md`
- Verify: `docs/development/coding-standards.md`

- [ ] **Step 1: Confirm every referenced local document exists**

Run:

```bash
rtk ls CONTEXT.md docs/architecture.md docs/development/maintenance.md docs/development/libraries.md docs/development/coding-standards.md
```

Expected: all five paths are listed and the command exits successfully.

- [ ] **Step 2: Scan the new guidance for unfinished placeholders**

Run:

```bash
rtk rg -n "T[B]D|TO[D]O|FIX[M]E|PLACE[H]OLDER" AGENTS.md docs/development
```

Expected: no matches; `rg` exits with status 1 because nothing was found.

- [ ] **Step 3: Format and run the full handoff gate**

Run:

```bash
rtk bun run format
rtk bun run check
```

Expected: formatting, source policy, TypeScript type checking, and all Bun tests pass.

- [ ] **Step 4: Confirm the final commits and worktree scope**

Run:

```bash
rtk git log -5 --oneline
rtk git status --short
```

Expected: the four documentation commits are visible. Pre-existing user changes may remain, but there are no uncommitted changes to `AGENTS.md` or `docs/development/` from this plan.
