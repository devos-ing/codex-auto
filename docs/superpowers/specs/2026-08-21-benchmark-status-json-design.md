# Benchmark status JSON output

## Status

Approved for implementation planning.

## Context

`codex-auto benchmark status <benchmark-id>` currently prints a short human-readable summary through the injected `Terminal`. Automation cannot consume that output through a stable, validated contract. The existing benchmark report command supports JSON, but it exposes much more evidence than a caller needs for status polling.

This feature adds one machine-readable representation to the explicit `status` command. It does not broaden the behavior of any other benchmark command.

## Goal

Support this command:

```bash
codex-auto benchmark status <benchmark-id> --format json
```

It writes one JSON document containing the benchmark identity, current benchmark status, and the ordered status of each trial.

## Non-goals

- Do not change `benchmark approve`, `benchmark resume`, `benchmark task`, or `benchmark report`.
- Do not include metrics, token usage, quality scores, paths, timestamps, patches, or error details.
- Do not change SQLite schemas, ledger behavior, orchestration, scheduling, or benchmark state transitions.
- Do not change the existing text output of `benchmark status <benchmark-id>`.
- Do not introduce a shared output-format framework for unrelated CLI commands.

## Command contract

### Existing text form

```bash
codex-auto benchmark status bench-123
```

The existing output remains unchanged:

```text
Benchmark bench-123: running
auto repetition 0: running
normal repetition 0: scheduled
```

### JSON form

```bash
codex-auto benchmark status bench-123 --format json
```

The command writes a single-line JSON document through `Terminal.write`:

```json
{"id":"bench-123","status":"running","trials":[{"variant":"auto","repetition":0,"status":"running"},{"variant":"normal","repetition":0,"status":"scheduled"}]}
```

The `trials` array preserves the order returned by `BenchmarkLedger.listTrials`. Consumers must not rely on object key order.

The only accepted status format value is `json`. A missing value, unsupported value, or extra positional argument follows the existing benchmark CLI error contract: exit code `1` and the generic benchmark command error on stderr.

## Output schema

The app layer defines a narrow Zod schema colocated with the benchmark CLI handler:

```typescript
const BenchmarkStatusOutputSchema = z.object({
  id: z.string().min(1),
  status: BenchmarkStatusSchema,
  trials: z.array(
    z.object({
      variant: BenchmarkVariantSchema,
      repetition: z.number().int().min(0),
      status: BenchmarkTrialStatusSchema,
    }),
  ),
});
```

The schema is a public CLI response contract, not a serialization of the complete benchmark domain objects. Building it explicitly prevents later domain fields from leaking into JSON output. TypeScript types are inferred from Zod; the implementation introduces neither `any` nor `unknown`.

## Design

`runBenchmarkCli` parses the optional status arguments after the benchmark ID. The default path calls the existing text renderer. The JSON path builds a validated status DTO from `BenchmarkLedger.getBenchmark` and `BenchmarkLedger.listTrials`, serializes it with `JSON.stringify`, and writes it once through the injected `Terminal`.

The implementation remains in `src/app/benchmark-cli.ts` because this is presentation behavior. Domain and infrastructure layers remain unchanged. A small private builder or renderer may be extracted inside that module when it makes the command branch easier to read; no new feature module is needed.

## Error handling

- A missing benchmark continues to fail through the existing command-level error boundary.
- `--format` without a value fails validation.
- Any format other than `json` fails validation.
- Extra status arguments are rejected rather than ignored.
- No partial JSON is written when validation or ledger lookup fails.

## Tests

Update the injected-terminal tests in `tests/app/benchmark-cli.test.ts` to prove:

1. Default status output is byte-for-byte unchanged.
2. `--format json` writes exactly one line that parses successfully.
3. Parsed JSON contains only `id`, `status`, and ordered `trials` entries with `variant`, `repetition`, and `status`.
4. Trial order matches `listTrials` order.
5. Missing, unsupported, and extra format arguments return exit code `1` and write no stdout JSON.
6. Existing approve, resume, report, and task tests continue to pass unchanged.

## Acceptance criteria

- `codex-auto benchmark status <id>` retains its current text output.
- `codex-auto benchmark status <id> --format json` satisfies the documented Zod contract.
- Only the explicit status command accepts the new option.
- No domain, ledger, database, or orchestration behavior changes.
- Source remains free of `any` and `unknown`.
- `bun run check` passes.

## Benchmark task

Use the following task verbatim for the next Auto-versus-Normal trial:

> Add machine-readable JSON output to `codex-auto benchmark status <benchmark-id>` through a new `--format json` option. Preserve the current default text output and all other benchmark subcommands. The JSON contract contains only the benchmark `id`, benchmark `status`, and ordered trial entries with `variant`, `repetition`, and `status`. Define and validate the response with Zod, reject unsupported or malformed status arguments, keep output behind the injected `Terminal`, add focused CLI tests, and do not change domain, ledger, SQLite, scheduling, or orchestration behavior. Do not use `any` or `unknown`.

The benchmark acceptance command is:

```bash
bun run check
```
