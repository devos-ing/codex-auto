# Benchmark Status JSON Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a strict, machine-readable JSON representation to only `codex-auto benchmark status <benchmark-id>` while preserving every existing text and command behavior.

**Architecture:** Keep the response contract and rendering in the app-layer benchmark CLI module. Build a narrow Zod-validated DTO from the existing benchmark ledger, serialize it once through the injected `Terminal`, and leave domain, ledger, SQLite, scheduling, and orchestration code untouched.

**Tech Stack:** Bun, TypeScript, Zod, `bun:test`, injected `Terminal` test seam.

---

## Baseline and file map

Execute candidate work from a clean, user-approved commit containing the design and the repository's current development workflow, including the required `bun run format` script. The main checkout currently has unrelated uncommitted changes in both target files and does not satisfy this precondition. Do not stash, discard, copy, or commit those edits as part of this feature; pause execution until the user resolves or explicitly authorizes a clean benchmark baseline.

- Modify `src/app/benchmark-cli.ts`: own the status output schema, strict status-format parsing, DTO construction, and text/JSON rendering.
- Modify `tests/app/benchmark-cli.test.ts`: prove the existing text contract, exact JSON contract, ordering, and malformed-argument behavior through the injected `Terminal`.
- Reference `docs/superpowers/specs/2026-08-21-benchmark-status-json-design.md`: authoritative scope and acceptance contract; do not modify it during implementation.

No other source, test, schema, migration, or documentation file is in scope.

### Task 1: Implement the status JSON contract with TDD

**Files:**
- Modify: `src/app/benchmark-cli.ts:1-73`
- Modify: `tests/app/benchmark-cli.test.ts:1-82`
- Test: `tests/app/benchmark-cli.test.ts`

- [ ] **Step 1: Add the failing status fixtures and contract tests**

Change the test import to include the not-yet-created schema:

```typescript
import {
  BenchmarkStatusOutputSchema,
  runBenchmarkCli,
} from "../../src/app/benchmark-cli.ts";
```

Add this fixture before `describe("benchmark CLI", ...)`:

```typescript
function createStatusFixture() {
  const run: BenchmarkRun = {
    id: "bench-status",
    task: "task",
    repoPath: "/repo",
    baseCommit: "abc",
    mode: "trial",
    repetitionCount: 1,
    orderSeed: 7,
    controllerVersion: "0.1",
    controllerCommit: "commit",
    codexVersion: "codex",
    baseline: { model: "model", effort: "high" },
    acceptanceCommands: ["check"],
    keepWorktrees: false,
    status: "running",
    createdAt: "2026-08-21T00:00:00.000Z",
    updatedAt: "2026-08-21T00:00:01.000Z",
  };
  const trials: BenchmarkTrial[] = [
    {
      id: "normal-0",
      benchmarkId: run.id,
      variant: "normal",
      repetition: 0,
      orderIndex: 1,
      status: "scheduled",
      autoRunId: null,
      attempts: [],
      participantMetrics: null,
      verification: null,
      quality: null,
      evaluatorMetrics: null,
      diffPatch: "",
      error: null,
      startedAt: null,
      completedAt: null,
    },
    {
      id: "auto-0",
      benchmarkId: run.id,
      variant: "auto",
      repetition: 0,
      orderIndex: 0,
      status: "running",
      autoRunId: "run-auto",
      attempts: [],
      participantMetrics: null,
      verification: null,
      quality: null,
      evaluatorMetrics: null,
      diffPatch: "",
      error: null,
      startedAt: "2026-08-21T00:00:00.000Z",
      completedAt: null,
    },
  ];
  const lines: string[] = [];
  const errors: string[] = [];
  const coordinator = {
    create: async (): Promise<BenchmarkRun> => run,
    approve: async (): Promise<BenchmarkRun> => run,
    resume: async (): Promise<BenchmarkRun> => run,
  };
  const ledger: Pick<BenchmarkLedger, "getBenchmark" | "listTrials"> = {
    getBenchmark: () => run,
    listTrials: () => trials,
  };
  return {
    run,
    lines,
    errors,
    dependencies: {
      coordinator,
      ledger,
      terminal: {
        write: (line: string) => lines.push(line),
        writeError: (line: string) => errors.push(line),
      },
    },
  };
}
```

Add these tests inside the existing `describe` block:

```typescript
test("preserves the benchmark status text output", async () => {
  const fixture = createStatusFixture();

  expect(
    await runBenchmarkCli(
      ["status", fixture.run.id],
      fixture.dependencies,
    ),
  ).toBe(0);
  expect(fixture.errors).toEqual([]);
  expect(fixture.lines).toEqual([
    "Benchmark bench-status: running",
    "normal repetition 0: scheduled",
    "auto repetition 0: running",
  ]);
});

test("renders an ordered, validated benchmark status JSON document", async () => {
  const fixture = createStatusFixture();

  expect(
    await runBenchmarkCli(
      ["status", fixture.run.id, "--format", "json"],
      fixture.dependencies,
    ),
  ).toBe(0);
  expect(fixture.errors).toEqual([]);
  expect(fixture.lines).toHaveLength(1);
  expect(fixture.lines[0]).toBe(
    JSON.stringify({
      id: "bench-status",
      status: "running",
      trials: [
        { variant: "normal", repetition: 0, status: "scheduled" },
        { variant: "auto", repetition: 0, status: "running" },
      ],
    }),
  );
  expect(
    BenchmarkStatusOutputSchema.parse(JSON.parse(fixture.lines[0]!)),
  ).toEqual({
    id: "bench-status",
    status: "running",
    trials: [
      { variant: "normal", repetition: 0, status: "scheduled" },
      { variant: "auto", repetition: 0, status: "running" },
    ],
  });
});

test("rejects malformed benchmark status format arguments", async () => {
  const invalidArguments = [
    ["--format"],
    ["--format", "yaml"],
    ["extra"],
    ["--format", "json", "extra"],
  ];

  for (const suffix of invalidArguments) {
    const fixture = createStatusFixture();
    expect(
      await runBenchmarkCli(
        ["status", fixture.run.id, ...suffix],
        fixture.dependencies,
      ),
    ).toBe(1);
    expect(fixture.lines).toEqual([]);
    expect(fixture.errors).toEqual([
      "Benchmark command failed. Run with --help to inspect supported usage.",
    ]);
  }
});
```

- [ ] **Step 2: Run the focused test and verify the red state**

Run:

```bash
rtk bun test tests/app/benchmark-cli.test.ts
```

Expected: FAIL because `BenchmarkStatusOutputSchema` is not exported and the current status branch ignores format arguments.

- [ ] **Step 3: Add the minimal CLI-local schemas and strict parser**

Expand the import from `../features/benchmark/benchmark.ts` to include these runtime schemas while retaining the existing imports:

```typescript
import {
  BenchmarkEffortSchema,
  BenchmarkModeSchema,
  BenchmarkRunSchema,
  BenchmarkStatusSchema,
  BenchmarkTrialStatusSchema,
  BenchmarkVariantSchema,
  type BenchmarkEffort,
  type BenchmarkMode,
} from "../features/benchmark/benchmark.ts";
```

Add these definitions immediately after `BenchmarkCliDependencies`:

```typescript
const BenchmarkStatusFormatSchema = z.enum(["text", "json"]);
type BenchmarkStatusFormat = z.infer<typeof BenchmarkStatusFormatSchema>;

const BenchmarkStatusTrialOutputSchema = z
  .object({
    variant: BenchmarkVariantSchema,
    repetition: z.number().int().min(0),
    status: BenchmarkTrialStatusSchema,
  })
  .strict();

export const BenchmarkStatusOutputSchema = z
  .object({
    id: z.string().min(1),
    status: BenchmarkStatusSchema,
    trials: z.array(BenchmarkStatusTrialOutputSchema),
  })
  .strict();

function parseStatusFormat(argv: string[]): BenchmarkStatusFormat {
  if (argv.length === 0) return BenchmarkStatusFormatSchema.parse("text");
  if (argv.length === 2 && argv[0] === "--format" && argv[1] === "json") {
    return BenchmarkStatusFormatSchema.parse(argv[1]);
  }
  throw new Error("Unsupported benchmark status format arguments.");
}
```

Replace `printStatus` with this implementation:

```typescript
function printStatus(
  id: string,
  dependencies: BenchmarkCliDependencies,
  format: BenchmarkStatusFormat,
): void {
  const run = dependencies.ledger.getBenchmark(id);
  if (run === null) throw new Error(`Benchmark not found: ${id}`);
  const output = BenchmarkStatusOutputSchema.parse({
    id: run.id,
    status: run.status,
    trials: dependencies.ledger.listTrials(id).map((trial) => ({
      variant: trial.variant,
      repetition: trial.repetition,
      status: trial.status,
    })),
  });
  if (format === "json") {
    dependencies.terminal.write(JSON.stringify(output));
    return;
  }
  dependencies.terminal.write(`Benchmark ${output.id}: ${output.status}`);
  for (const trial of output.trials) {
    dependencies.terminal.write(
      `${trial.variant} repetition ${trial.repetition}: ${trial.status}`,
    );
  }
}
```

Update only the approve, resume, and status branches of `runBenchmarkCli`:

```typescript
if (command === "approve") {
  await dependencies.coordinator.approve(id);
  printStatus(id, dependencies, "text");
  return 0;
}
if (command === "resume") {
  await dependencies.coordinator.resume(id);
  printStatus(id, dependencies, "text");
  return 0;
}
if (command === "status") {
  printStatus(id, dependencies, parseStatusFormat(argv.slice(2)));
  return 0;
}
```

Do not change `task`, `report`, coordinator, ledger, domain schemas, or SQLite code.

- [ ] **Step 4: Format the two touched files**

Run:

```bash
rtk bun run format
```

Expected: exit code `0`. In the isolated clean worktree, formatting changes only the intended feature files or leaves them unchanged.

- [ ] **Step 5: Run the focused test and verify the green state**

Run:

```bash
rtk bun test tests/app/benchmark-cli.test.ts
```

Expected: all benchmark CLI tests PASS, including the three new status tests.

- [ ] **Step 6: Verify source policy and types before committing**

Run:

```bash
rtk bun run lint
rtk bun run typecheck
```

Expected: source type policy passes, TypeScript reports no errors, and no `any` or `unknown` is introduced.

- [ ] **Step 7: Confirm scope and commit the feature**

Run:

```bash
rtk git status --short
rtk git diff --check
rtk git diff --name-only
```

Expected changed files:

```text
src/app/benchmark-cli.ts
tests/app/benchmark-cli.test.ts
```

Commit:

```bash
rtk git add src/app/benchmark-cli.ts tests/app/benchmark-cli.test.ts
rtk git commit -m "feat: add JSON benchmark status output"
```

### Task 2: Run the complete acceptance gate

**Files:**
- Verify: `src/app/benchmark-cli.ts`
- Verify: `tests/app/benchmark-cli.test.ts`
- Acceptance: repository-wide checks

- [ ] **Step 1: Run the full project verification**

Run:

```bash
rtk bun run check
```

Expected: formatting check, source policy, TypeScript, and the complete Bun test suite all pass with zero failures.

- [ ] **Step 2: Verify the implementation worktree is clean**

Run:

```bash
rtk git status --short
```

Expected: no output. If formatting or verification changed a file, inspect it, keep changes limited to the two scoped files, rerun `rtk bun run check`, and amend the feature commit only after the gate passes.

## Paired benchmark protocol

The implementation plan above is the acceptance oracle; do not provide it to either participant. Give Auto and Normal only the verbatim benchmark task from the approved spec so planning quality remains part of the measurement.

Because the globally linked `codex-auto` loads the main checkout, first require `rtk git status --short` to produce no output. After the user-approved baseline is clean, create a clean detached controller/target worktree from `HEAD`, run the controller from that clean path, use it as `--repo`, and do not use `--keep-worktrees`.

The task prompt is:

> Add machine-readable JSON output to `codex-auto benchmark status <benchmark-id>` through a new `--format json` option. Preserve the current default text output and all other benchmark subcommands. The JSON contract contains only the benchmark `id`, benchmark `status`, and ordered trial entries with `variant`, `repetition`, and `status`. Define and validate the response with Zod, reject unsupported or malformed status arguments, keep output behind the injected `Terminal`, add focused CLI tests, and do not change domain, ledger, SQLite, scheduling, or orchestration behavior. Do not use `any` or `unknown`.

Create the clean controller/target worktree:

```bash
benchmark_controller_dir="$(rtk mktemp -d /tmp/codex-auto-status-json.XXXXXX)"
rtk git worktree add --detach "$benchmark_controller_dir" HEAD
```

Create the approval-gated trial with:

```bash
rtk bun "$benchmark_controller_dir/src/cli.ts" benchmark task 'Add machine-readable JSON output to `codex-auto benchmark status <benchmark-id>` through a new `--format json` option. Preserve the current default text output and all other benchmark subcommands. The JSON contract contains only the benchmark `id`, benchmark `status`, and ordered trial entries with `variant`, `repetition`, and `status`. Define and validate the response with Zod, reject unsupported or malformed status arguments, keep output behind the injected `Terminal`, add focused CLI tests, and do not change domain, ledger, SQLite, scheduling, or orchestration behavior. Do not use `any` or `unknown`.' --repo "$benchmark_controller_dir" --base HEAD --verify "bun run check" --mode trial
```

Record the durable benchmark ID, request explicit approval, then run `benchmark approve`. Completion evidence must include participant/evaluator tokens, execution time, verification output, quality dimensions, invalid trials, and the exact controller/base commit.
