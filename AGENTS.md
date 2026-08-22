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
