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
