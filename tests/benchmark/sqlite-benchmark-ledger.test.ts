import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SqliteBenchmarkLedger } from "../../src/infrastructure/sqlite/sqlite-benchmark-ledger.ts";

const directories: string[] = [];
afterEach(async () => { await Promise.all(directories.splice(0).map((path) => rm(path, { recursive: true, force: true }))); });

describe("SqliteBenchmarkLedger", () => {
  test("persists the durable cleanup policy and terminal trials across reopen", async () => {
    const directory = await mkdtemp(join(tmpdir(), "codex-auto-benchmark-"));
    directories.push(directory);
    const path = join(directory, "runs.sqlite");
    const options = { clock: () => "2026-08-21T00:00:00.000Z", createId: (() => { let id = 0; return () => `id-${++id}`; })() };
    const first = new SqliteBenchmarkLedger(path, options);
    const benchmark = first.createBenchmark({ task: "task", repoPath: "/repo", baseCommit: "abc", mode: "trial", repetitionCount: 1, orderSeed: 0, controllerVersion: "0.1", controllerCommit: "commit", codexVersion: "codex", baseline: { model: "model", effort: "high" }, acceptanceCommands: ["check"], keepWorktrees: true }, [{ variant: "auto", repetition: 0, orderIndex: 0 }]);
    expect(first.claimBenchmark(benchmark.id, "owner", "2026-08-21T00:05:00.000Z")).toBe(true);
    const trial = first.listTrials(benchmark.id)[0]!;
    expect(first.startTrial(trial.id, "owner", "attempt", "2026-08-21T00:00:00.000Z")).toBe(true);
    expect(first.finishParticipant({ trialId: trial.id, ownerToken: "owner", autoRunId: null, attempt: { id: "attempt", worktreePath: "/repo/work", status: "completed", startedAt: "2026-08-21T00:00:00.000Z", completedAt: "2026-08-21T00:00:00.000Z", error: null, participantMetrics: { tokens: { inputTokens: 1, cachedInputTokens: 0, uncachedInputTokens: 1, outputTokens: 1, reasoningOutputTokens: 0 }, invocationCount: 1, reconnectCount: 0, executionMs: 1 }, verification: { passed: true, durationMs: 1, commands: [{ command: "check", exitCode: 0, stdout: "", stderr: "", truncated: false, durationMs: 1 }] }, diffPatch: "patch", worktreeSetupMs: 1, worktreeCleanupMs: 0, totalWallMs: 3, stageMetrics: [] }, participantMetrics: { tokens: { inputTokens: 1, cachedInputTokens: 0, uncachedInputTokens: 1, outputTokens: 1, reasoningOutputTokens: 0 }, invocationCount: 1, reconnectCount: 0, executionMs: 1 }, verification: { passed: true, durationMs: 1, commands: [{ command: "check", exitCode: 0, stdout: "", stderr: "", truncated: false, durationMs: 1 }] }, diffPatch: "patch", completedAt: "2026-08-21T00:00:00.000Z" })).toBe(true);
    expect(first.completeEvaluation({ trialId: trial.id, ownerToken: "owner", quality: { correctness: 4, scopeDiscipline: 4, maintainability: 4, rationale: "good", blockingDefect: null }, evaluatorMetrics: null, completedAt: "2026-08-21T00:00:00.000Z" })).toBe(true);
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
    const ledger = new SqliteBenchmarkLedger(join(directory, "runs.sqlite"), { clock: () => now, createId: (() => { let id = 0; return () => `stale-${++id}`; })() });
    const benchmark = ledger.createBenchmark({ task: "task", repoPath: "/repo", baseCommit: "abc", mode: "trial", repetitionCount: 1, orderSeed: 0, controllerVersion: "0.1", controllerCommit: "commit", codexVersion: "codex", baseline: { model: "model", effort: "high" }, acceptanceCommands: ["check"], keepWorktrees: false }, [{ variant: "auto", repetition: 0, orderIndex: 0 }]);
    ledger.approveBenchmark(benchmark.id);
    expect(ledger.claimBenchmark(benchmark.id, "owner-a", "2026-08-21T00:00:01.000Z")).toBe(true);
    const trial = ledger.listTrials(benchmark.id)[0]!;
    expect(ledger.startTrial(trial.id, "owner-a", "attempt-a", now)).toBe(true);
    ledger.appendTrialEvent({ benchmarkId: benchmark.id, trialId: trial.id, type: "turn.completed", payload: "{}" });
    now = "2026-08-21T00:00:02.000Z";

    expect(ledger.claimBenchmark(benchmark.id, "owner-b", "2026-08-21T00:05:00.000Z")).toBe(true);
    const recovered = ledger.listTrials(benchmark.id)[0]!;
    expect(recovered.status).toBe("interrupted");
    expect(recovered.attempts).toHaveLength(1);
    expect(recovered.attempts[0]).toMatchObject({ id: "attempt-a", status: "interrupted", completedAt: now });
    expect(ledger.listTrialEvents(trial.id).map((event) => event.type)).toEqual(["turn.completed", "benchmark.recovered"]);
    expect(ledger.startTrial(trial.id, "owner-b", "attempt-b", now)).toBe(true);
    expect(ledger.listTrials(benchmark.id)[0]?.attempts.map((attempt) => attempt.status)).toEqual(["interrupted", "running"]);
    ledger.close();
  });
});
