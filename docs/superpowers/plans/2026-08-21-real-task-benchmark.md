# Real-task Benchmark Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (- [ ]) syntax for tracking.

**Goal:** Build a durable paired benchmark that develops one real task with Codex Auto and one normal direct Codex run, then compares verified quality, token usage, and elapsed time.

**Architecture:** Add a feature-owned benchmark state machine and Zod contracts. Inject Git worktree, Codex participant, verification, evaluation, and SQLite adapters from the CLI composition root so feature code never touches the filesystem, Bun SQLite, or process spawning. Run participants sequentially from the same commit, evaluate unlabeled patches, and store all evidence for resumable Markdown and JSON reports.

**Tech Stack:** Bun 1.2+, TypeScript 5.9 strict mode, Zod 4, bun:sqlite, Codex CLI JSONL, Git worktrees, bun:test.

**Design:** docs/design/2026-08-21-real-task-benchmark.md

---

## Execution prerequisite

The repository currently has no commit and all project files are untracked. Git worktrees and the frequent commits below require a real baseline. Do not run a broad git add without reviewing the file list.

### Task 0: Establish the approved repository baseline

**Files:**
- Modify: .gitignore
- Commit: existing project source, tests, documentation, configuration, and generated CodeGraph rules
- Exclude: .scratch/ and CodeGraph database files

- [ ] **Step 1: Inspect the exact untracked set**

Run:

~~~bash
rtk git status --short
~~~

Expected: project files are untracked; no existing commit is reported by rtk git log -1.

- [ ] **Step 2: Ignore local delivery scratch state**

Add this line to .gitignore:

~~~gitignore
.scratch/
~~~

- [ ] **Step 3: Run the current baseline verification**

Run:

~~~bash
rtk bun run check
~~~

Expected: source policy, TypeScript, and all current tests pass.

- [ ] **Step 4: Stage only the reviewed baseline**

Run:

~~~bash
rtk git add .gitignore .codegraph/.gitignore .cursor/rules/codegraph.mdc AGENTS.md CONTEXT.md LICENSE README.md bun.lock docs package.json scripts skills src tests tsconfig.json
rtk git status --short
~~~

Expected: .scratch is absent; no SQLite database or runtime WAL file is staged.

- [ ] **Step 5: Commit the baseline**

Run:

~~~bash
rtk git commit -m "chore: establish codex-auto baseline"
~~~

Expected: HEAD exists and rtk bun run check remains green.

### Task 1: Define benchmark domain schemas and paired scheduling

**Files:**
- Create: src/features/benchmark/benchmark.ts
- Create: src/features/benchmark/schedule.ts
- Create: tests/benchmark/benchmark.test.ts

- [ ] **Step 1: Write failing schema and schedule tests**

Create tests/benchmark/benchmark.test.ts with these core cases:

~~~typescript
import { describe, expect, test } from "bun:test";
import {
  BenchmarkTrialSchema,
} from "../../src/features/benchmark/benchmark.ts";
import {
  buildTrialSchedule,
  resolveRepetitionCount,
} from "../../src/features/benchmark/schedule.ts";

describe("benchmark domain", () => {
  test("alternates Auto and Normal order across repetitions", () => {
    expect(buildTrialSchedule(2, 0)).toEqual([
      { variant: "auto", repetition: 0, orderIndex: 0 },
      { variant: "normal", repetition: 0, orderIndex: 1 },
      { variant: "normal", repetition: 1, orderIndex: 2 },
      { variant: "auto", repetition: 1, orderIndex: 3 },
    ]);
  });

  test("defaults trial and publish modes to one and three repetitions", () => {
    expect(resolveRepetitionCount("trial", null)).toBe(1);
    expect(resolveRepetitionCount("publish", null)).toBe(3);
    expect(resolveRepetitionCount("publish", 5)).toBe(5);
  });

  test("rejects a terminal trial without verification evidence", () => {
    expect(() =>
      BenchmarkTrialSchema.parse({
        id: "trial-1",
        benchmarkId: "bench-1",
        variant: "auto",
        repetition: 0,
        orderIndex: 0,
        status: "passed",
        autoRunId: "run-1",
        attempts: [],
        participantMetrics: null,
        verification: null,
        quality: null,
        evaluatorMetrics: null,
        diffPatch: "",
        error: null,
        startedAt: null,
        completedAt: null,
      }),
    ).toThrow();
  });
});
~~~

- [ ] **Step 2: Run the focused test and confirm the red state**

Run:

~~~bash
rtk bun test tests/benchmark/benchmark.test.ts
~~~

Expected: FAIL because the feature files do not exist.

- [ ] **Step 3: Add the complete Zod domain**

In src/features/benchmark/benchmark.ts define and export:

~~~typescript
export const BenchmarkModeSchema = z.enum(["trial", "publish"]);
export const BenchmarkVariantSchema = z.enum(["auto", "normal"]);
export const BenchmarkStatusSchema = z.enum([
  "awaiting_approval",
  "created",
  "running",
  "completed",
  "completed_with_invalid_trials",
  "failed",
]);
export const BenchmarkTrialStatusSchema = z.enum([
  "scheduled",
  "running",
  "ready_for_evaluation",
  "passed",
  "failed",
  "invalid",
  "interrupted",
]);
export const BenchmarkBaselineSchema = z.object({
  model: z.string().min(1),
  effort: z.enum(["low", "medium", "high", "xhigh"]),
});
export const TokenMetricsSchema = z.object({
  inputTokens: z.number().int().min(0),
  cachedInputTokens: z.number().int().min(0),
  uncachedInputTokens: z.number().int().min(0),
  outputTokens: z.number().int().min(0),
  reasoningOutputTokens: z.number().int().min(0),
});
export const ParticipantMetricsSchema = z.object({
  tokens: TokenMetricsSchema,
  invocationCount: z.number().int().min(0),
  reconnectCount: z.number().int().min(0),
  executionMs: z.number().min(0),
});
export const VerificationCommandResultSchema = z.object({
  command: z.string().min(1),
  exitCode: z.number().int(),
  stdout: z.string(),
  stderr: z.string(),
  truncated: z.boolean(),
  durationMs: z.number().min(0),
});
export const VerificationResultSchema = z.object({
  passed: z.boolean(),
  durationMs: z.number().min(0),
  commands: z.array(VerificationCommandResultSchema).min(1),
});
export const QualityEvaluationSchema = z.object({
  correctness: z.number().int().min(0).max(4),
  scopeDiscipline: z.number().int().min(0).max(4),
  maintainability: z.number().int().min(0).max(4),
  rationale: z.string().min(1),
  blockingDefect: z.string().nullable(),
});
~~~

Add BenchmarkAttemptSchema, BenchmarkTrialSchema, BenchmarkRunSchema, and BenchmarkCreateSchema. Use superRefine so passed and failed trials require participant metrics plus verification, while invalid trials require an error. Infer all exported TypeScript types with z.infer.

In src/features/benchmark/schedule.ts implement:

~~~typescript
export function resolveRepetitionCount(
  mode: BenchmarkMode,
  override: number | null,
): number {
  if (override !== null) return z.number().int().positive().parse(override);
  return mode === "publish" ? 3 : 1;
}

export function buildTrialSchedule(
  repetitionCount: number,
  orderSeed: number,
): TrialScheduleItem[] {
  const count = z.number().int().positive().parse(repetitionCount);
  const seed = z.number().int().min(0).parse(orderSeed);
  return Array.from({ length: count }, (_, repetition) => {
    const autoFirst = (seed + repetition) % 2 === 0;
    const variants: BenchmarkVariant[] = autoFirst
      ? ["auto", "normal"]
      : ["normal", "auto"];
    return variants.map((variant, pairIndex) => ({
      variant,
      repetition,
      orderIndex: repetition * 2 + pairIndex,
    }));
  }).flat();
}
~~~

- [ ] **Step 4: Run domain tests**

Run:

~~~bash
rtk bun test tests/benchmark/benchmark.test.ts
rtk bun run typecheck
~~~

Expected: PASS.

- [ ] **Step 5: Commit the domain**

~~~bash
rtk git add src/features/benchmark/benchmark.ts src/features/benchmark/schedule.ts tests/benchmark/benchmark.test.ts
rtk git commit -m "feat: define benchmark domain"
~~~

### Task 2: Aggregate Codex token usage and benchmark statistics

**Files:**
- Create: src/features/benchmark/metrics.ts
- Create: tests/benchmark/metrics.test.ts

- [ ] **Step 1: Write failing token aggregation tests**

~~~typescript
import { describe, expect, test } from "bun:test";
import {
  aggregateParticipantMetrics,
  median,
} from "../../src/features/benchmark/metrics.ts";

describe("benchmark metrics", () => {
  test("sums usage across every Auto stage", () => {
    const metrics = aggregateParticipantMetrics(
      [
        JSON.stringify({
          type: "turn.completed",
          usage: {
            input_tokens: 100,
            cached_input_tokens: 40,
            output_tokens: 10,
            reasoning_output_tokens: 3,
          },
        }),
        JSON.stringify({ type: "error", message: "Reconnecting... 2/5" }),
        JSON.stringify({
          type: "turn.completed",
          usage: {
            input_tokens: 80,
            cached_input_tokens: 20,
            output_tokens: 5,
            reasoning_output_tokens: 2,
          },
        }),
      ],
      2,
      1500,
    );

    expect(metrics).toEqual({
      tokens: {
        inputTokens: 180,
        cachedInputTokens: 60,
        uncachedInputTokens: 120,
        outputTokens: 15,
        reasoningOutputTokens: 5,
      },
      invocationCount: 2,
      reconnectCount: 1,
      executionMs: 1500,
    });
  });

  test("calculates medians without mutating input", () => {
    const values = [9, 1, 5, 3];
    expect(median(values)).toBe(4);
    expect(values).toEqual([9, 1, 5, 3]);
  });
});
~~~

- [ ] **Step 2: Verify the tests fail**

Run:

~~~bash
rtk bun test tests/benchmark/metrics.test.ts
~~~

Expected: FAIL because metrics.ts does not exist.

- [ ] **Step 3: Implement strict event parsing and aggregation**

Define private UsageEventSchema and ReconnectEventSchema using Zod field names from Codex JSONL. Ignore unrelated valid event types, but let malformed JSON fail loudly because persisted event payloads must be valid JSON.

Implement:

~~~typescript
export function aggregateParticipantMetrics(
  eventPayloads: string[],
  invocationCount: number,
  executionMs: number,
): ParticipantMetrics {
  const totals = {
    inputTokens: 0,
    cachedInputTokens: 0,
    outputTokens: 0,
    reasoningOutputTokens: 0,
  };
  let reconnectCount = 0;

  for (const payload of eventPayloads) {
    const parsed = JSON.parse(payload);
    const usage = UsageEventSchema.safeParse(parsed);
    if (usage.success) {
      totals.inputTokens += usage.data.usage.input_tokens;
      totals.cachedInputTokens += usage.data.usage.cached_input_tokens;
      totals.outputTokens += usage.data.usage.output_tokens;
      totals.reasoningOutputTokens += usage.data.usage.reasoning_output_tokens;
    }
    const reconnect = ReconnectEventSchema.safeParse(parsed);
    if (reconnect.success && reconnect.data.message.startsWith("Reconnecting...")) {
      reconnectCount += 1;
    }
  }

  return ParticipantMetricsSchema.parse({
    tokens: {
      ...totals,
      uncachedInputTokens: totals.inputTokens - totals.cachedInputTokens,
    },
    invocationCount,
    reconnectCount,
    executionMs,
  });
}
~~~

Implement median by sorting a copied array and returning 0 for an empty input.

- [ ] **Step 4: Run metrics tests and source policy**

~~~bash
rtk bun test tests/benchmark/metrics.test.ts
rtk bun run lint
rtk bun run typecheck
~~~

Expected: PASS with no banned top types.

- [ ] **Step 5: Commit**

~~~bash
rtk git add src/features/benchmark/metrics.ts tests/benchmark/metrics.test.ts
rtk git commit -m "feat: aggregate benchmark metrics"
~~~

### Task 3: Define benchmark ports and implement the coordinator with fakes

**Files:**
- Create: src/features/benchmark/benchmark-ledger.ts
- Create: src/features/benchmark/ports.ts
- Create: src/features/benchmark/benchmark-coordinator.ts
- Create: tests/benchmark/benchmark-coordinator.test.ts

- [ ] **Step 1: Define feature-owned contracts**

In benchmark-ledger.ts export a BenchmarkLedger type with exact operations:

~~~typescript
export type BenchmarkLedger = {
  createBenchmark(input: BenchmarkCreate, schedule: TrialScheduleItem[]): BenchmarkRun;
  getBenchmark(id: string): BenchmarkRun | null;
  listTrials(benchmarkId: string): BenchmarkTrial[];
  approveBenchmark(id: string): void;
  claimBenchmark(id: string, ownerToken: string, leaseExpiresAt: string): boolean;
  renewBenchmarkClaim(id: string, ownerToken: string, leaseExpiresAt: string): boolean;
  releaseBenchmark(id: string, ownerToken: string): void;
  startTrial(trialId: string, ownerToken: string, attemptId: string, startedAt: string): boolean;
  finishParticipant(input: FinishParticipant): boolean;
  completeEvaluation(input: CompleteEvaluation): boolean;
  invalidateTrial(input: InvalidateTrial): boolean;
  appendTrialEvent(input: AppendTrialEvent): void;
  listTrialEvents(trialId: string): BenchmarkEvent[];
  finishBenchmark(id: string, ownerToken: string, status: BenchmarkStatus): boolean;
};
~~~

Define FinishParticipantSchema, CompleteEvaluationSchema, InvalidateTrialSchema, AppendTrialEventSchema, and inferred types in benchmark.ts.

In ports.ts export:

~~~typescript
export type WorktreePort = {
  resolveCleanBase(repoPath: string, baseRef: string): Promise<string>;
  create(repoPath: string, baseCommit: string, trialId: string): Promise<WorktreeHandle>;
  capturePatch(worktreePath: string): Promise<string>;
  remove(repoPath: string, worktreePath: string): Promise<void>;
};

export type BenchmarkParticipant = {
  run(
    input: ParticipantInput,
    emitEvent: (event: ParticipantEvent) => void,
    signal?: AbortSignal,
  ): Promise<ParticipantResult>;
};

export type VerificationPort = {
  verify(worktreePath: string, commands: string[], signal?: AbortSignal): Promise<VerificationResult>;
};

export type EvaluationPort = {
  evaluate(
    input: EvaluationInput,
    emitEvent: (event: ParticipantEvent) => void,
    signal?: AbortSignal,
  ): Promise<QualityEvaluation>;
};
~~~

Also define EnvironmentProbePort, WorktreeHandle, ParticipantInput, ParticipantEvent, ParticipantResult, and EvaluationInput with Zod schemas in ports.ts.

- [ ] **Step 2: Write the fake-driven coordinator test**

The test must create in-memory fake ports and prove:

- the base commit is resolved once;
- Auto and Normal receive different fresh worktree paths but the same task and base commit;
- execution order follows buildTrialSchedule;
- both participant event streams are persisted;
- verification runs before evaluation;
- evaluator input contains task, verification, and patch but no variant label;
- both worktrees are removed in finally;
- a completed trial is not executed again on resume.

Use an event-order array and assert this exact prefix:

~~~typescript
expect(order).toEqual([
  "create:auto:0",
  "run:auto:0",
  "verify:auto:0",
  "patch:auto:0",
  "remove:auto:0",
  "create:normal:0",
  "run:normal:0",
  "verify:normal:0",
  "patch:normal:0",
  "remove:normal:0",
  "evaluate:auto:0",
  "evaluate:normal:0",
]);
~~~

- [ ] **Step 3: Verify the coordinator test fails**

~~~bash
rtk bun test tests/benchmark/benchmark-coordinator.test.ts
~~~

Expected: FAIL because BenchmarkCoordinator is missing.

- [ ] **Step 4: Implement the state machine**

BenchmarkCoordinator must expose:

~~~typescript
export class BenchmarkCoordinator {
  async create(input: BenchmarkRequest): Promise<BenchmarkRun>;
  async approve(id: string): Promise<BenchmarkRun>;
  async resume(id: string): Promise<BenchmarkRun>;
}
~~~

create resolves the clean base, probes immutable versions, derives repetition count, creates scheduled trials, and returns immediately when approved=false. approve flips the durable approval and calls resume.

resume must:

1. claim the benchmark with an owner token and heartbeat;
2. process scheduled or interrupted participant trials in order;
3. create a fresh worktree for every new attempt;
4. stream participant events to appendTrialEvent;
5. persist participant metrics, verification, and patch as ready_for_evaluation;
6. clean the worktree in finally;
7. evaluate both unlabeled trials only after the pair reaches ready_for_evaluation;
8. mark each trial passed or failed from deterministic verification;
9. mark thrown participant or evaluator infrastructure failures invalid;
10. finish as completed or completed_with_invalid_trials;
11. release the claim in finally.

Use the existing Orchestrator lease defaults: five-minute lease and one-minute heartbeat. A lost heartbeat aborts the active port call.

- [ ] **Step 5: Run coordinator and feature tests**

~~~bash
rtk bun test tests/benchmark/benchmark-coordinator.test.ts tests/benchmark/benchmark.test.ts tests/benchmark/metrics.test.ts
rtk bun run typecheck
~~~

Expected: PASS.

- [ ] **Step 6: Commit**

~~~bash
rtk git add src/features/benchmark tests/benchmark
rtk git commit -m "feat: orchestrate paired benchmark trials"
~~~

### Task 4: Persist benchmarks in SQLite migration V3

**Files:**
- Create: src/infrastructure/sqlite/sqlite-benchmark-ledger.ts
- Create: tests/benchmark/sqlite-benchmark-ledger.test.ts

- [ ] **Step 1: Write migration and durability tests**

Create a V2 database containing schema_migrations versions 1 and 2, open SqliteBenchmarkLedger, and assert:

~~~typescript
expect(
  database.query<{ version: number }, []>(
    "SELECT MAX(version) AS version FROM schema_migrations",
  ).get()?.version,
).toBe(3);
~~~

Then create a benchmark with a two-item schedule, close, reopen, and assert every BenchmarkRun and BenchmarkTrial field round-trips through its Zod schema.

Add tests for:

- UNIQUE(benchmark_id, variant, repetition);
- one live owner at a time;
- stale claim marks a running trial interrupted and appends benchmark.recovered;
- a stale owner cannot finish a trial;
- completed trials remain terminal after reopen;
- trial JSONL events preserve insertion order.

- [ ] **Step 2: Verify the tests fail**

~~~bash
rtk bun test tests/benchmark/sqlite-benchmark-ledger.test.ts
~~~

Expected: FAIL because SqliteBenchmarkLedger is missing.

- [ ] **Step 3: Add the V3 tables**

SqliteBenchmarkLedger opens the same runs.sqlite path with WAL and foreign keys enabled. Its migration transaction creates:

~~~sql
CREATE TABLE IF NOT EXISTS benchmark_runs (
  id TEXT PRIMARY KEY,
  task TEXT NOT NULL,
  repo_path TEXT NOT NULL,
  base_commit TEXT NOT NULL,
  mode TEXT NOT NULL,
  repetition_count INTEGER NOT NULL,
  order_seed INTEGER NOT NULL,
  controller_version TEXT NOT NULL,
  controller_commit TEXT NOT NULL,
  codex_version TEXT NOT NULL,
  baseline_json TEXT NOT NULL,
  acceptance_json TEXT NOT NULL,
  status TEXT NOT NULL,
  owner_token TEXT,
  lease_expires_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS benchmark_trials (
  id TEXT PRIMARY KEY,
  benchmark_id TEXT NOT NULL REFERENCES benchmark_runs(id) ON DELETE CASCADE,
  variant TEXT NOT NULL,
  repetition INTEGER NOT NULL,
  order_index INTEGER NOT NULL,
  status TEXT NOT NULL,
  auto_run_id TEXT,
  attempt_json TEXT NOT NULL,
  participant_metrics_json TEXT,
  verification_json TEXT,
  quality_json TEXT,
  evaluator_metrics_json TEXT,
  diff_patch TEXT NOT NULL DEFAULT '',
  error TEXT,
  started_at TEXT,
  completed_at TEXT,
  UNIQUE(benchmark_id, variant, repetition)
);

CREATE TABLE IF NOT EXISTS benchmark_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  benchmark_id TEXT NOT NULL REFERENCES benchmark_runs(id) ON DELETE CASCADE,
  trial_id TEXT NOT NULL REFERENCES benchmark_trials(id) ON DELETE CASCADE,
  event_type TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);
~~~

Insert schema_migrations version 3 only after all tables succeed.

- [ ] **Step 4: Implement every BenchmarkLedger operation**

Use row schemas at the file boundary, parse all JSON columns with feature schemas, and fence start, finish, evaluation, invalidation, and final benchmark writes by owner_token. claimBenchmark must run in an immediate transaction. On a stale lease it appends a new interrupted attempt record instead of replacing prior attempt evidence.

Do not add benchmark methods to SqliteRunLedger; keep this adapter focused and open a second WAL connection to the same database path.

- [ ] **Step 5: Run persistence tests**

~~~bash
rtk bun test tests/benchmark/sqlite-benchmark-ledger.test.ts tests/runs/sqlite-run-ledger.test.ts
rtk bun run typecheck
~~~

Expected: both V1-to-V2 run recovery and V2-to-V3 benchmark migration pass.

- [ ] **Step 6: Commit**

~~~bash
rtk git add src/infrastructure/sqlite/sqlite-benchmark-ledger.ts tests/benchmark/sqlite-benchmark-ledger.test.ts
rtk git commit -m "feat: persist benchmark runs"
~~~

### Task 5: Isolate candidate changes with Git worktrees

**Files:**
- Create: src/infrastructure/git/git-worktree-manager.ts
- Create: tests/benchmark/git-worktree-manager.test.ts

- [ ] **Step 1: Write the integration test against a temporary Git repository**

The test initializes a repository, configures local test identity, commits fixture.txt, then asserts:

~~~typescript
const baseCommit = await manager.resolveCleanBase(repoPath, "HEAD");
const worktree = await manager.create(repoPath, baseCommit, "trial-auto-0");
await writeFile(join(worktree.path, "fixture.txt"), "changed\n", "utf8");
await writeFile(join(worktree.path, "new-file.txt"), "new\n", "utf8");

const patch = await manager.capturePatch(worktree.path);
expect(patch).toContain("fixture.txt");
expect(patch).toContain("new-file.txt");

await manager.remove(repoPath, worktree.path);
expect(await pathExists(worktree.path)).toBe(false);
~~~

Also assert resolveCleanBase rejects a dirty repository and an invalid base ref.

- [ ] **Step 2: Verify the test fails**

~~~bash
rtk bun test tests/benchmark/git-worktree-manager.test.ts
~~~

Expected: FAIL because the adapter does not exist.

- [ ] **Step 3: Implement argument-safe Git operations**

GitWorktreeManager must use Bun.spawn arrays, never interpolate shell commands:

~~~typescript
await runGit(["-C", repoPath, "worktree", "add", "--detach", path, baseCommit]);
~~~

resolveCleanBase runs status --porcelain and rev-parse --verify with the requested ref plus the commit suffix. create uses mkdtemp beneath the configured benchmark worktree root. capturePatch first runs git add -N -- . inside the disposable worktree so untracked files appear, then returns git diff --binary HEAD. remove runs git worktree remove --force with the exact resolved path.

- [ ] **Step 4: Run worktree tests**

~~~bash
rtk bun test tests/benchmark/git-worktree-manager.test.ts
rtk bun run typecheck
~~~

Expected: PASS and no worktree remains in the temporary repository.

- [ ] **Step 5: Commit**

~~~bash
rtk git add src/infrastructure/git/git-worktree-manager.ts tests/benchmark/git-worktree-manager.test.ts
rtk git commit -m "feat: isolate benchmark worktrees"
~~~

### Task 6: Execute acceptance commands and preserve bounded evidence

**Files:**
- Create: src/infrastructure/system/system-verifier.ts
- Create: tests/benchmark/system-verifier.test.ts

- [ ] **Step 1: Write failing verifier tests**

Use three commands that pass, fail, and emit more than 64 KiB. Assert commands execute sequentially, each exit code is preserved, overall passed is false when one fails, and oversized stdout is truncated with truncated=true.

- [ ] **Step 2: Run the red test**

~~~bash
rtk bun test tests/benchmark/system-verifier.test.ts
~~~

Expected: FAIL because SystemVerifier is missing.

- [ ] **Step 3: Implement the infrastructure adapter**

For each user-approved command, spawn:

~~~typescript
const child = Bun.spawn(["/bin/zsh", "-lc", command], {
  cwd: worktreePath,
  stdout: "pipe",
  stderr: "pipe",
  ...(signal === undefined ? {} : { signal }),
});
~~~

Read exit code and streams concurrently. Cap each persisted stream at 65,536 UTF-8 characters and set truncated when either stream exceeds the cap. Run every acceptance command even after one failure so reports contain the complete requested evidence. Parse the final value with VerificationResultSchema.

- [ ] **Step 4: Run verifier tests**

~~~bash
rtk bun test tests/benchmark/system-verifier.test.ts
rtk bun run lint
rtk bun run typecheck
~~~

Expected: PASS.

- [ ] **Step 5: Commit**

~~~bash
rtk git add src/infrastructure/system/system-verifier.ts tests/benchmark/system-verifier.test.ts
rtk git commit -m "feat: verify benchmark candidates"
~~~

### Task 7: Support an ordinary direct Codex run

**Files:**
- Modify: src/infrastructure/codex/codex-process.ts
- Modify: tests/codex/codex-process.test.ts
- Create: src/infrastructure/codex/direct-benchmark-participant.ts
- Create: tests/benchmark/direct-benchmark-participant.test.ts

- [ ] **Step 1: Add a failing no-schema argument test**

Add:

~~~typescript
test("omits structured output flags for a normal direct run", () => {
  const args = buildCodexArgs({
    model: "gpt-5.6-terra",
    effort: "high",
    sandbox: "workspace-write",
    cwd: "/workspace/product",
    outputSchemaPath: null,
    outputPath: "/tmp/output.txt",
  });

  expect(args).not.toContain("--output-schema");
  expect(args).toContain("--output-last-message");
});
~~~

- [ ] **Step 2: Make structured output optional**

Change CodexProcessRequestSchema.outputSchemaJson and CodexArgumentInputSchema.outputSchemaPath to nullable strings. buildCodexArgs inserts the two output-schema arguments only when the path is non-null. BunCodexProcessRunner writes a schema file only when outputSchemaJson is non-null. Existing stage execution continues passing a schema and its original test must remain byte-for-byte green.

- [ ] **Step 3: Write the direct participant test**

Inject a fake CodexProcessRunner, call DirectBenchmarkParticipant.run, and assert the request contains:

- the exact real task as the prompt;
- workspace-write sandbox;
- configured baseline model and effort;
- the trial worktree path;
- outputSchemaJson=null.

Assert emitted Codex events are serialized into ParticipantEvent and the result reports invocationCount=1 and autoRunId=null.

- [ ] **Step 4: Implement DirectBenchmarkParticipant**

The adapter validates ParticipantInput, calls the injected runner once, forwards every event through the injected sink, and returns:

~~~typescript
return ParticipantResultSchema.parse({
  invocationCount: 1,
  autoRunId: null,
});
~~~

Do not prepend Auto stage instructions or a methodology skill to the task prompt.

- [ ] **Step 5: Run Codex adapter tests**

~~~bash
rtk bun test tests/codex/codex-process.test.ts tests/benchmark/direct-benchmark-participant.test.ts
rtk bun run typecheck
~~~

Expected: PASS.

- [ ] **Step 6: Commit**

~~~bash
rtk git add src/infrastructure/codex/codex-process.ts tests/codex/codex-process.test.ts src/infrastructure/codex/direct-benchmark-participant.ts tests/benchmark/direct-benchmark-participant.test.ts
rtk git commit -m "feat: add direct Codex benchmark participant"
~~~

### Task 8: Add the Auto participant and blind evaluator adapters

**Files:**
- Create: src/app/auto-benchmark-participant.ts
- Create: src/infrastructure/codex/codex-benchmark-evaluator.ts
- Create: tests/benchmark/auto-benchmark-participant.test.ts
- Create: tests/benchmark/codex-benchmark-evaluator.test.ts

- [ ] **Step 1: Write the Auto adapter test**

Use the real RunLedger interface with a temporary SqliteRunLedger and a fake StageExecutor. Assert AutoBenchmarkParticipant:

- creates a run with repoPath equal to the candidate worktree;
- sets autoApprove=true;
- completes every selected stage without an approval pause;
- returns the durable autoRunId;
- forwards every stored run event;
- reports invocationCount equal to the number of completed stage attempts.

- [ ] **Step 2: Implement AutoBenchmarkParticipant**

The app-layer adapter composes RunLedger and Orchestrator without spawning:

~~~typescript
const run = this.#ledger.createRun({
  task: value.task,
  repoPath: value.worktreePath,
  autoApprove: true,
});
const completed = await this.#orchestrator.process(run.id);
if (completed.status !== "completed") {
  throw new Error("Auto benchmark run did not complete: " + completed.status);
}
for (const event of this.#ledger.listEvents(run.id)) {
  emitEvent({ type: event.type, payload: event.payload });
}
return ParticipantResultSchema.parse({
  autoRunId: run.id,
  invocationCount: this.#ledger.listStageAttempts(run.id).length,
});
~~~

- [ ] **Step 3: Write the blind evaluator test**

The fake runner must receive read-only sandbox and a structured QualityEvaluationSchema. Assert the prompt contains task, patch, and verification but contains neither variant name nor participant model/route metadata.

- [ ] **Step 4: Implement CodexBenchmarkEvaluator**

Use the configured evaluator model and effort. Build a prompt with a fixed 0-to-4 rubric for correctness, scope discipline, and maintainability. Parse finalOutput through QualityEvaluationSchema. Forward evaluator events to the separate evaluator sink so their usage never enters participant metrics.

- [ ] **Step 5: Run adapter tests**

~~~bash
rtk bun test tests/benchmark/auto-benchmark-participant.test.ts tests/benchmark/codex-benchmark-evaluator.test.ts
rtk bun run typecheck
~~~

Expected: PASS.

- [ ] **Step 6: Commit**

~~~bash
rtk git add src/app/auto-benchmark-participant.ts src/infrastructure/codex/codex-benchmark-evaluator.ts tests/benchmark/auto-benchmark-participant.test.ts tests/benchmark/codex-benchmark-evaluator.test.ts
rtk git commit -m "feat: evaluate benchmark participants"
~~~

### Task 9: Render quality-first Markdown and JSON reports

**Files:**
- Create: src/features/benchmark/report.ts
- Create: tests/benchmark/report.test.ts

- [ ] **Step 1: Write failing report tests**

Build one passing Auto trial and one passing Normal trial. Assert the Markdown contains:

~~~typescript
expect(markdown).toContain("Base commit: abc123");
expect(markdown).toContain("| Auto |");
expect(markdown).toContain("| Normal |");
expect(markdown).toContain("Uncached input");
expect(markdown).toContain("Correctness");
expect(markdown).toContain("Evaluator cost");
expect(markdown).not.toContain("Overall score");
~~~

Add a publish-mode test with three repetitions and exact medians. Add a JSON test that parses the output back through BenchmarkReportSchema.

- [ ] **Step 2: Verify tests fail**

~~~bash
rtk bun test tests/benchmark/report.test.ts
~~~

Expected: FAIL because report.ts is missing.

- [ ] **Step 3: Implement the report model and renderers**

Export:

~~~typescript
export function buildBenchmarkReport(
  run: BenchmarkRun,
  trials: BenchmarkTrial[],
): BenchmarkReport;

export function renderBenchmarkMarkdown(report: BenchmarkReport): string;

export function renderBenchmarkJson(report: BenchmarkReport): string;
~~~

The summary order is pass rate, three blind quality dimensions, passing-trial token medians, passing-trial execution-time median, then invalid and reconnect counts. Display evaluator metrics in a separate section. Include per-trial patch text in JSON and a collapsed or fenced section in Markdown. If quality dimensions conflict, state that the report has no universal winner.

- [ ] **Step 4: Run report tests**

~~~bash
rtk bun test tests/benchmark/report.test.ts
rtk bun run typecheck
~~~

Expected: PASS.

- [ ] **Step 5: Commit**

~~~bash
rtk git add src/features/benchmark/report.ts tests/benchmark/report.test.ts
rtk git commit -m "feat: render benchmark reports"
~~~

### Task 10: Add benchmark CLI commands

**Files:**
- Create: src/app/benchmark-cli.ts
- Create: tests/app/benchmark-cli.test.ts
- Modify: src/app/cli-app.ts
- Modify: tests/app/cli-app.test.ts

- [ ] **Step 1: Write benchmark CLI parser tests**

Cover:

- benchmark task parses task, repo, base, repeated --verify, trial/publish, repeat, baseline model/effort, and --yes;
- task without --verify fails;
- task without --yes persists awaiting_approval and prints benchmark approve;
- approve starts the durable benchmark;
- status prints both variants;
- resume skips completed trials;
- report supports markdown and json;
- unsupported benchmark subcommands return generic CLI failure without leaking internals.

- [ ] **Step 2: Verify the tests fail**

~~~bash
rtk bun test tests/app/benchmark-cli.test.ts
~~~

Expected: FAIL because benchmark-cli.ts does not exist.

- [ ] **Step 3: Implement the isolated benchmark command handler**

Export:

~~~typescript
export async function runBenchmarkCli(
  argv: string[],
  dependencies: BenchmarkCliDependencies,
): Promise<number>;
~~~

Supported forms:

~~~text
codex-auto benchmark task "TASK" --repo PATH --base REF --verify COMMAND [--verify COMMAND] [--mode trial|publish] [--repeat N] [--model MODEL] [--effort EFFORT] [--yes]
codex-auto benchmark approve BENCHMARK_ID
codex-auto benchmark status BENCHMARK_ID
codex-auto benchmark resume BENCHMARK_ID
codex-auto benchmark report BENCHMARK_ID [--format markdown|json]
~~~

Use Zod for the final parsed command. Default base to HEAD, mode to trial, model to gpt-5.6-terra, effort to high, and orderSeed to a generated non-negative integer. --repeat overrides the mode default but must be positive.

- [ ] **Step 4: Route benchmark without enlarging the main command branch**

Add to CliDependencies:

~~~typescript
benchmark: (argv: string[]) => Promise<number>;
~~~

In runCli, route command=benchmark before ordinary run parsing:

~~~typescript
if (command === "benchmark") {
  return dependencies.benchmark(argv.slice(1));
}
~~~

Add benchmark usage lines to printHelp. Update existing CLI tests with a benchmark stub so ordinary run behavior remains unchanged.

- [ ] **Step 5: Run CLI tests**

~~~bash
rtk bun test tests/app/benchmark-cli.test.ts tests/app/cli-app.test.ts
rtk bun run typecheck
~~~

Expected: PASS.

- [ ] **Step 6: Commit**

~~~bash
rtk git add src/app/benchmark-cli.ts src/app/cli-app.ts tests/app/benchmark-cli.test.ts tests/app/cli-app.test.ts
rtk git commit -m "feat: expose benchmark CLI"
~~~

### Task 11: Wire concrete infrastructure and immutable environment probing

**Files:**
- Create: src/infrastructure/system/system-benchmark-environment.ts
- Create: tests/benchmark/system-benchmark-environment.test.ts
- Modify: src/cli.ts

- [ ] **Step 1: Write the environment probe test**

Inject a process runner and package reader. Assert the probe returns:

- Codex version from codex --version;
- controller Git commit from git -C CONTROLLER_ROOT rev-parse HEAD;
- package version from package.json;
- exact strings trimmed and validated.

Assert a missing controller commit fails before any benchmark is created.

- [ ] **Step 2: Implement SystemBenchmarkEnvironment**

Keep all process and file access in infrastructure/system. Use argument arrays, a configured controller root, and a reader function for package.json. Return BenchmarkEnvironmentSchema.parse with controllerVersion, controllerCommit, and codexVersion.

- [ ] **Step 3: Wire the composition root**

In src/cli.ts:

1. keep one SqliteRunLedger for ordinary Auto runs;
2. open SqliteBenchmarkLedger on the same runs.sqlite path;
3. instantiate GitWorktreeManager under applicationHome/benchmarks/worktrees;
4. instantiate SystemVerifier;
5. instantiate DirectBenchmarkParticipant and CodexBenchmarkEvaluator with the existing BunCodexProcessRunner;
6. instantiate AutoBenchmarkParticipant with the ordinary ledger and orchestrator;
7. instantiate BenchmarkCoordinator with all ports;
8. pass a benchmark closure that invokes runBenchmarkCli;
9. close both ledgers in finally.

Do not instantiate or spawn concrete infrastructure inside a feature module.

- [ ] **Step 4: Run composition verification**

~~~bash
rtk bun run lint
rtk bun run typecheck
rtk bun test
~~~

Expected: all tests pass without a live Codex call.

- [ ] **Step 5: Commit**

~~~bash
rtk git add src/infrastructure/system/system-benchmark-environment.ts tests/benchmark/system-benchmark-environment.test.ts src/cli.ts
rtk git commit -m "feat: compose benchmark runtime"
~~~

### Task 12: Report abandoned worktrees through doctor

**Files:**
- Modify: src/features/doctor/doctor.ts
- Modify: src/infrastructure/system/system-doctor-probe.ts
- Modify: tests/doctor/doctor.test.ts
- Modify: src/cli.ts

- [ ] **Step 1: Write a warning-status doctor test**

Extend DoctorCheckSchema.status with warning. Add DoctorProbe.listDirectories(path). Assert abandoned benchmark worktrees produce one warning containing exact paths, but DoctorReport.ok remains true when every dependency is present.

- [ ] **Step 2: Implement warning semantics**

DoctorReport.ok is false only when at least one check has status=missing. Add benchmarkWorktreeRoot to DoctorInput and append:

~~~typescript
{
  name: "benchmark-worktrees",
  status: abandoned.length === 0 ? "ok" : "warning",
  detail: abandoned.length === 0
    ? "No abandoned benchmark worktrees."
    : "Abandoned worktrees: " + abandoned.join(", "),
  action: abandoned.length === 0
    ? null
    : "Inspect and remove only the listed paths after confirming no benchmark is active.",
}
~~~

Update CLI rendering so ok uses a check mark, warning uses an exclamation mark, and missing uses a cross. Do not delete worktrees from doctor.

- [ ] **Step 3: Implement directory listing in systemDoctorProbe**

Use node:fs/promises readdir with withFileTypes=true and return only child directories. Missing benchmark root returns an empty list.

- [ ] **Step 4: Run doctor tests**

~~~bash
rtk bun test tests/doctor/doctor.test.ts tests/app/cli-app.test.ts
rtk bun run typecheck
~~~

Expected: warnings are visible but do not fail doctor.

- [ ] **Step 5: Commit**

~~~bash
rtk git add src/features/doctor/doctor.ts src/infrastructure/system/system-doctor-probe.ts tests/doctor/doctor.test.ts src/cli.ts
rtk git commit -m "feat: report abandoned benchmark worktrees"
~~~

### Task 13: Document and demonstrate the real-task workflow

**Files:**
- Modify: README.md
- Modify: CONTEXT.md
- Modify: docs/architecture.md
- Modify: docs/design/2026-08-21-real-task-benchmark.md
- Create: docs/benchmarking.md

- [ ] **Step 1: Add benchmark domain language**

Add concise definitions for Benchmark, Trial, Variant, Participant metrics, Evaluator metrics, and Invalid trial to CONTEXT.md.

- [ ] **Step 2: Update architecture boundaries**

Document features/benchmark plus infrastructure/git, the second SQLite adapter, direct participant, evaluator, and verification adapter. Preserve the rule that only the CLI composition root wires concrete infrastructure.

- [ ] **Step 3: Write operator documentation**

docs/benchmarking.md must include:

- prerequisite clean committed base;
- trial versus publish mode;
- exact task, approve, status, resume, and report commands;
- which token and time values count as participant cost;
- why evaluator cost is separate;
- passed, failed, invalid, and interrupted semantics;
- no automatic merge;
- expected disk and token cost warning;
- the first context-isolation ticket and its acceptance command.

- [ ] **Step 4: Add a help-level demonstration**

README.md should show:

~~~bash
codex-auto benchmark task \
  "Isolate each Codex stage's skills and plugin context" \
  --repo . \
  --base HEAD \
  --verify "bun run check"
~~~

Explain that the command first returns awaiting_approval; the user then runs benchmark approve with the durable ID.

- [ ] **Step 5: Reconcile the approved design**

Add benchmark approve to the design's user workflow and record ready_for_evaluation as the internal post-verification state. Do not change the approved goals, measurements, or comparison order.

- [ ] **Step 6: Run documentation-sensitive checks**

~~~bash
rtk bun run check
rtk codex-auto --help
~~~

Expected: checks pass and help shows all benchmark subcommands.

- [ ] **Step 7: Commit**

~~~bash
rtk git add README.md CONTEXT.md docs/architecture.md docs/design/2026-08-21-real-task-benchmark.md docs/benchmarking.md
rtk git commit -m "docs: explain real-task benchmarks"
~~~

### Task 14: Perform final offline acceptance and prepare the first live run

**Files:**
- No source changes expected
- Runtime output later: user application-data SQLite and temporary worktrees
- Future published artifact: docs/benchmarks/context-isolation-first-run.md

- [ ] **Step 1: Run the complete offline suite**

~~~bash
rtk bun run check
~~~

Expected: source policy passes, TypeScript passes, and every unit/integration test passes without invoking live Codex.

- [ ] **Step 2: Verify the complete fake CLI flow**

Run:

~~~bash
rtk bun test tests/app/benchmark-cli.test.ts -t "completes a durable fake benchmark"
~~~

Expected: task, approve, status, resume, Markdown report, and JSON report use the same durable ID and no duplicate trials appear.

- [ ] **Step 3: Inspect the final repository**

~~~bash
rtk git status --short
rtk git log --oneline --decorate -15
~~~

Expected: clean worktree and one focused commit per task.

- [ ] **Step 4: Prepare, but do not automatically launch, the live benchmark**

Print the exact first command:

~~~bash
rtk codex-auto benchmark task \
  "Isolate each Codex stage's skills and plugin context so it loads only the selected methodology skill and required MCP capabilities while preserving authentication, structured events, durable recovery, and current routing behavior." \
  --repo /Users/roy/Documents/ChatGPT/codex-auto \
  --base HEAD \
  --verify "bun run check" \
  --mode trial
~~~

Expected: the user sees estimated participant count and must explicitly approve before any live Codex process or candidate workspace write starts.

- [ ] **Step 5: Commit only if final verification required a fix**

If no fix was necessary, do not create an empty commit. If a verified fix was necessary, stage only its exact files and use:

~~~bash
rtk git commit -m "fix: complete benchmark acceptance"
~~~

## Completion criteria

- Auto and Normal begin from the same resolved commit in isolated worktrees.
- The normal arm is one ordinary direct Codex run with fixed model and effort.
- Auto cost includes classification and every routed stage.
- Participant, verification, evaluator, setup, and total wall time remain distinguishable.
- Tokens include input, cached input, uncached input, output, and reasoning output.
- Result quality includes deterministic acceptance evidence and blind 0-to-4 rubric dimensions.
- Invalid infrastructure runs do not count as task-quality failures.
- Resume never duplicates a completed trial and retains interrupted operational cost.
- Markdown and JSON reports expose the same validated result.
- Feature modules do not spawn processes or import concrete storage.
- TypeScript source contains neither banned top type.
- rtk bun run check passes before any live benchmark is proposed.
