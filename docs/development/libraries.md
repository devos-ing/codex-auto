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
