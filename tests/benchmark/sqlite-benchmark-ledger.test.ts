import { afterEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SqliteBenchmarkLedger } from "../../src/infrastructure/sqlite/sqlite-benchmark-ledger.ts";
import type { BenchmarkCreate } from "../../src/features/benchmark/benchmark.ts";
import { aggregateInterruptedMetrics } from "../../src/features/benchmark/metrics.ts";

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(directories.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

const benchmarkInput: BenchmarkCreate = {
  task: "task",
  repoPath: "/repo",
  baseCommit: "abc",
  mode: "trial",
  repetitionCount: 1,
  orderSeed: 0,
  controllerVersion: "0.1",
  controllerCommit: "commit",
  codexVersion: "codex",
  baseline: { model: "model", effort: "high" },
  acceptanceCommands: ["check"],
  keepWorktrees: false,
};

describe("SqliteBenchmarkLedger", () => {
  test("persists the durable cleanup policy and terminal trials across reopen", async () => {
    const directory = await mkdtemp(join(tmpdir(), "codex-auto-benchmark-"));
    directories.push(directory);
    const path = join(directory, "runs.sqlite");
    const options = {
      clock: () => "2026-08-21T00:00:00.000Z",
      createId: (() => {
        let id = 0;
        return () => `id-${++id}`;
      })(),
    };
    const first = new SqliteBenchmarkLedger(path, options);
    const benchmark = first.createBenchmark(
      {
        task: "task",
        repoPath: "/repo",
        baseCommit: "abc",
        mode: "trial",
        repetitionCount: 1,
        orderSeed: 0,
        controllerVersion: "0.1",
        controllerCommit: "commit",
        codexVersion: "codex",
        baseline: { model: "model", effort: "high" },
        acceptanceCommands: ["check"],
        keepWorktrees: true,
      },
      [{ variant: "auto", repetition: 0, orderIndex: 0 }],
    );
    expect(first.claimBenchmark(benchmark.id, "owner", "2026-08-21T00:05:00.000Z")).toBe(true);
    const trial = first.listTrials(benchmark.id)[0]!;
    expect(first.startTrial(trial.id, "owner", "attempt", "2026-08-21T00:00:00.000Z")).toBe(true);
    expect(
      first.finishParticipant({
        trialId: trial.id,
        ownerToken: "owner",
        autoRunId: null,
        attempt: {
          id: "attempt",
          worktreePath: "/repo/work",
          status: "completed",
          startedAt: "2026-08-21T00:00:00.000Z",
          participantStartedAt: "2026-08-21T00:00:00.000Z",
          completedAt: "2026-08-21T00:00:00.000Z",
          error: null,
          participantMetrics: {
            tokens: {
              inputTokens: 1,
              cachedInputTokens: 0,
              uncachedInputTokens: 1,
              outputTokens: 1,
              reasoningOutputTokens: 0,
            },
            invocationCount: 1,
            reconnectCount: 0,
            executionMs: 1,
          },
          verification: {
            passed: true,
            durationMs: 1,
            commands: [{ command: "check", exitCode: 0, stdout: "", stderr: "", truncated: false, durationMs: 1 }],
          },
          diffPatch: "patch",
          worktreeSetupMs: 1,
          worktreeCleanupMs: 0,
          totalWallMs: 3,
          stageMetrics: [],
        },
        participantMetrics: {
          tokens: {
            inputTokens: 1,
            cachedInputTokens: 0,
            uncachedInputTokens: 1,
            outputTokens: 1,
            reasoningOutputTokens: 0,
          },
          invocationCount: 1,
          reconnectCount: 0,
          executionMs: 1,
        },
        verification: {
          passed: true,
          durationMs: 1,
          commands: [{ command: "check", exitCode: 0, stdout: "", stderr: "", truncated: false, durationMs: 1 }],
        },
        diffPatch: "patch",
        completedAt: "2026-08-21T00:00:00.000Z",
      }),
    ).toBe(true);
    expect(
      first.completeEvaluation({
        trialId: trial.id,
        ownerToken: "owner",
        quality: { correctness: 4, scopeDiscipline: 4, maintainability: 4, rationale: "good", blockingDefect: null },
        evaluatorMetrics: null,
        completedAt: "2026-08-21T00:00:00.000Z",
      }),
    ).toBe(true);
    first.close();
    const reopened = new SqliteBenchmarkLedger(path, options);
    expect(reopened.getBenchmark(benchmark.id)?.keepWorktrees).toBe(true);
    expect(reopened.listTrials(benchmark.id)[0]?.status).toBe("passed");
    reopened.close();
  });

  test("marks the active attempt interrupted before a stale lease is reclaimed", async () => {
    const directory = await mkdtemp(join(tmpdir(), "codex-auto-benchmark-stale-"));
    directories.push(directory);
    let now = "2026-08-21T00:00:00.000Z";
    const ledger = new SqliteBenchmarkLedger(join(directory, "runs.sqlite"), {
      clock: () => now,
      createId: (() => {
        let id = 0;
        return () => `stale-${++id}`;
      })(),
      aggregateInterruptedMetrics,
    });
    const benchmark = ledger.createBenchmark(
      {
        task: "task",
        repoPath: "/repo",
        baseCommit: "abc",
        mode: "trial",
        repetitionCount: 1,
        orderSeed: 0,
        controllerVersion: "0.1",
        controllerCommit: "commit",
        codexVersion: "codex",
        baseline: { model: "model", effort: "high" },
        acceptanceCommands: ["check"],
        keepWorktrees: false,
      },
      [{ variant: "auto", repetition: 0, orderIndex: 0 }],
    );
    ledger.approveBenchmark(benchmark.id);
    expect(ledger.claimBenchmark(benchmark.id, "owner-a", "2026-08-21T00:00:01.000Z")).toBe(true);
    const trial = ledger.listTrials(benchmark.id)[0]!;
    expect(ledger.startTrial(trial.id, "owner-a", "attempt-a", now)).toBe(true);
    now = "2026-08-21T00:00:00.500Z";
    const participantAttempt = ledger.listTrials(benchmark.id)[0]!.attempts[0]!;
    expect(
      ledger.updateAttempt({
        trialId: trial.id,
        ownerToken: "owner-a",
        attempt: { ...participantAttempt, participantStartedAt: now },
      }),
    ).toBe(true);
    expect(
      ledger.appendTrialEvent({
        benchmarkId: benchmark.id,
        trialId: trial.id,
        ownerToken: "owner-a",
        type: "auto.run.started",
        payload: JSON.stringify({ autoRunId: "auto-partial" }),
      }),
    ).toBe(true);
    expect(
      ledger.appendTrialEvent({
        benchmarkId: benchmark.id,
        trialId: trial.id,
        ownerToken: "owner-a",
        type: "turn.completed",
        payload: JSON.stringify({
          type: "turn.completed",
          usage: { input_tokens: 2, cached_input_tokens: 1, output_tokens: 1, reasoning_output_tokens: 0 },
        }),
      }),
    ).toBe(true);
    now = "2026-08-21T00:00:02.000Z";

    expect(ledger.claimBenchmark(benchmark.id, "owner-b", "2026-08-21T00:05:00.000Z")).toBe(true);
    expect(
      ledger.appendTrialEvent({
        benchmarkId: benchmark.id,
        trialId: trial.id,
        ownerToken: "owner-a",
        type: "late",
        payload: "{}",
      }),
    ).toBe(false);
    const recovered = ledger.listTrials(benchmark.id)[0]!;
    expect(recovered.status).toBe("interrupted");
    expect(recovered.attempts).toHaveLength(1);
    expect(recovered.attempts[0]).toMatchObject({ id: "attempt-a", status: "interrupted", completedAt: now });
    expect(recovered.attempts[0]?.participantMetrics?.tokens.inputTokens).toBe(2);
    expect(recovered.attempts[0]?.participantMetrics?.executionMs).toBe(1500);
    expect(recovered.attempts[0]?.totalWallMs).toBe(2000);
    expect(recovered.participantMetrics?.tokens.cachedInputTokens).toBe(1);
    expect(recovered.autoRunId).toBe("auto-partial");
    expect(ledger.listTrialEvents(trial.id).map((event) => event.type)).toEqual([
      "auto.run.started",
      "turn.completed",
      "benchmark.recovered",
    ]);
    expect(ledger.startTrial(trial.id, "owner-b", "attempt-b", now)).toBe(true);
    expect(ledger.listTrials(benchmark.id)[0]?.attempts.map((attempt) => attempt.status)).toEqual([
      "interrupted",
      "running",
    ]);
    ledger.close();
  });

  for (const priorVersion of [1, 2]) {
    test(`migrates a V${priorVersion} database to benchmark schema V3`, async () => {
      const directory = await mkdtemp(join(tmpdir(), `codex-auto-benchmark-v${priorVersion}-`));
      directories.push(directory);
      const path = join(directory, "runs.sqlite");
      const seed = new Database(path, { create: true, strict: true });
      seed.exec("CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)");
      const insert = seed.query<void, [number]>(
        "INSERT INTO schema_migrations(version, applied_at) VALUES (?, '2026-08-21T00:00:00.000Z')",
      );
      for (let version = 1; version <= priorVersion; version += 1) insert.run(version);
      seed.close();

      const ledger = new SqliteBenchmarkLedger(path);
      ledger.close();
      const inspection = new Database(path, { readonly: true, strict: true });
      const migrated = inspection
        .query<{ version: number }, []>("SELECT MAX(version) AS version FROM schema_migrations")
        .get();
      expect(migrated?.version).toBe(3);
      inspection.close();
    });
  }

  test("enforces schedule uniqueness and one live benchmark owner", async () => {
    const directory = await mkdtemp(join(tmpdir(), "codex-auto-benchmark-constraints-"));
    directories.push(directory);
    const ledger = new SqliteBenchmarkLedger(join(directory, "runs.sqlite"));
    expect(() =>
      ledger.createBenchmark(benchmarkInput, [
        { variant: "auto", repetition: 0, orderIndex: 0 },
        { variant: "auto", repetition: 0, orderIndex: 1 },
      ]),
    ).toThrow();
    const benchmark = ledger.createBenchmark(benchmarkInput, [{ variant: "auto", repetition: 0, orderIndex: 0 }]);
    ledger.approveBenchmark(benchmark.id);
    expect(ledger.claimBenchmark(benchmark.id, "owner-a", "2099-08-21T00:05:00.000Z")).toBe(true);
    expect(ledger.claimBenchmark(benchmark.id, "owner-b", "2099-08-21T00:05:00.000Z")).toBe(false);
    ledger.close();
  });

  test("fences a stale owner and preserves trial event insertion order", async () => {
    const directory = await mkdtemp(join(tmpdir(), "codex-auto-benchmark-fencing-"));
    directories.push(directory);
    let now = "2026-08-21T00:00:00.000Z";
    const ledger = new SqliteBenchmarkLedger(join(directory, "runs.sqlite"), { clock: () => now });
    const benchmark = ledger.createBenchmark(benchmarkInput, [{ variant: "auto", repetition: 0, orderIndex: 0 }]);
    ledger.approveBenchmark(benchmark.id);
    expect(ledger.claimBenchmark(benchmark.id, "owner-a", "2026-08-21T00:00:01.000Z")).toBe(true);
    const trial = ledger.listTrials(benchmark.id)[0]!;
    expect(ledger.startTrial(trial.id, "owner-a", "attempt-a", now)).toBe(true);
    expect(
      ledger.appendTrialEvent({
        benchmarkId: benchmark.id,
        trialId: trial.id,
        ownerToken: "owner-a",
        type: "first",
        payload: JSON.stringify({ sequence: "one" }),
      }),
    ).toBe(true);
    expect(
      ledger.appendTrialEvent({
        benchmarkId: benchmark.id,
        trialId: trial.id,
        ownerToken: "owner-a",
        type: "second",
        payload: JSON.stringify({ sequence: "two" }),
      }),
    ).toBe(true);
    now = "2026-08-21T00:00:02.000Z";
    expect(ledger.claimBenchmark(benchmark.id, "owner-b", "2026-08-21T00:05:00.000Z")).toBe(true);
    expect(ledger.startTrial(trial.id, "owner-b", "attempt-b", now)).toBe(true);
    const runningAttempt = ledger.listTrials(benchmark.id)[0]!.attempts.at(-1)!;
    const metrics = {
      tokens: {
        inputTokens: 1,
        cachedInputTokens: 0,
        uncachedInputTokens: 1,
        outputTokens: 1,
        reasoningOutputTokens: 0,
      },
      invocationCount: 1,
      reconnectCount: 0,
      executionMs: 1,
    };
    const verification = {
      passed: true,
      durationMs: 1,
      commands: [{ command: "check", exitCode: 0, stdout: "", stderr: "", truncated: false, durationMs: 1 }],
    };
    const completedAttempt = {
      ...runningAttempt,
      status: "completed" as const,
      completedAt: now,
      participantMetrics: metrics,
      verification,
      diffPatch: "patch",
    };
    expect(
      ledger.finishParticipant({
        trialId: trial.id,
        ownerToken: "owner-a",
        autoRunId: null,
        attempt: completedAttempt,
        participantMetrics: metrics,
        verification,
        diffPatch: "patch",
        completedAt: now,
      }),
    ).toBe(false);
    expect(ledger.listTrialEvents(trial.id).map((event) => event.type)).toEqual([
      "first",
      "second",
      "benchmark.recovered",
    ]);
    expect(
      ledger
        .listTrialEvents(trial.id)
        .slice(0, 2)
        .map((event) => event.payload),
    ).toEqual([JSON.stringify({ sequence: "one" }), JSON.stringify({ sequence: "two" })]);
    ledger.close();
  });
});
