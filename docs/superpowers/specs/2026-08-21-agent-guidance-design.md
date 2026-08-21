# Agent and contributor guidance design

Status: approved

## Goal

Give coding agents and human contributors accurate project guidance without turning `AGENTS.md` into a duplicate of the repository documentation.

## Documentation architecture

`AGENTS.md` remains a short entry point. It tells readers what to read for a given task, lists the essential verification commands, and links to authoritative documents. Detailed development guidance lives under `docs/development/`.

The resulting structure is:

```text
AGENTS.md
CONTEXT.md
docs/
├── architecture.md
└── development/
    ├── maintenance.md
    ├── libraries.md
    └── coding-standards.md
```

Existing documents retain their current ownership:

- `CONTEXT.md` defines domain terminology.
- `docs/architecture.md` describes the current system boundaries and data flow.
- `docs/adr/` records durable architectural decisions.
- `docs/design/` contains bounded designs.
- `docs/specs/` contains approved product specifications.

## File responsibilities

### `AGENTS.md`

The root file is a navigation and non-negotiables layer, not a project encyclopedia. It links to the domain, architecture, maintenance, libraries, and coding-standard documents; preserves the existing Deliver Code navigation block; and keeps the commands required before handing off a change.

### `docs/development/maintenance.md`

This file explains how to change the modular monolith safely. It covers dependency direction, placement of feature and infrastructure code, composition-root responsibilities, public ports and test seams, the expected change workflow, and which documentation must be updated when behavior or boundaries change.

### `docs/development/libraries.md`

This file explains the role of each first-party tool or direct dependency: Bun, TypeScript, Zod, Citty, Chalk, Prettier, and `bun:test`. It describes when each library should be used and points to `package.json` as the source of truth for versions. Adding a dependency requires a concrete need and an update to this document when the dependency introduces a new project-wide convention.

### `docs/development/coding-standards.md`

This file captures repository-wide implementation rules: strict TypeScript, the ban on `any` and `unknown`, Zod validation at trust boundaries, explicit dependency injection, feature-to-infrastructure dependency direction, safe process invocation, error-handling expectations, formatting, and mirrored test conventions.

## Maintenance model

Guidance should be updated at the same time as the code that invalidates it:

- Domain vocabulary changes update `CONTEXT.md`.
- System-boundary changes update `docs/architecture.md` and, when durable, an ADR.
- New or removed direct dependencies update `docs/development/libraries.md`.
- New repository-wide implementation rules update `docs/development/coding-standards.md`.
- Workflow or test-seam changes update `docs/development/maintenance.md`.

The focused documents may link to one another but must not copy whole sections. `package.json`, `tsconfig.json`, `.prettierrc.json`, and `scripts/check-source.ts` remain the executable sources of truth when prose and configuration disagree.

## Verification

Implementation will preserve the existing user changes in the dirty worktree. Verification consists of checking all new relative links and running `bun run check`. No new documentation tool or runtime dependency is introduced.

## Out of scope

- Adding scoped `AGENTS.md` files beneath source directories before area-specific rules exist.
- Rewriting the product specification, architecture document, or README.
- Duplicating dependency versions outside `package.json`.
- Adding a documentation generator or linter.
