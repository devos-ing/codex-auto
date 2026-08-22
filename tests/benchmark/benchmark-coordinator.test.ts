import { describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BenchmarkCoordinator } from "../../src/features/benchmark/benchmark-coordinator.ts";
import type { BenchmarkLedger } from "../../src/features/benchmark/benchmark-ledger.ts";
import type { BenchmarkRun, BenchmarkTrial } from "../../src/features/benchmark/benchmark.ts";
import type {
  EvaluationPort,
  VerificationPort,
  WorktreePort,
  BenchmarkParticipant,
} from "../../src/features/benchmark/ports.ts";
import { SqliteBenchmarkLedger } from "../../src/infrastructure/sqlite/sqlite-benchmark-ledger.ts";

const time = "2026-08-21T00:00:00.000Z";

function createMemoryLedger(): { ledger: BenchmarkLedger; trials: BenchmarkTrial[] } {
  const trials: BenchmarkTrial[] = [];
  let run: BenchmarkRun | null = null;
  const ledger: BenchmarkLedger = {
    createBenchmark(input, schedule) {
      run = { id: "bench-1", ...input, status: "created", createdAt: time, updatedAt: time };
      for (const item of schedule)
        trials.push({
          id: `${item.variant}-${item.repetition}`,
          benchmarkId: "bench-1",
          ...item,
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
        });
      return run;
    },
    getBenchmark: () => run,
    listTrials: () => trials,
    approveBenchmark: () => {
      if (run !== null) run.status = "created";
    },
    claimBenchmark: () => true,
    renewBenchmarkClaim: () => true,
    releaseBenchmark: () => {},
    startTrial(id, _owner, attemptId, startedAt) {
      const trial = trials.find((item) => item.id === id);
      if (trial === undefined) return false;
      trial.status = "running";
      trial.attempts.push({
        id: attemptId,
        worktreePath: null,
        status: "running",
        startedAt,
        participantStartedAt: null,
        completedAt: null,
        error: null,
        participantMetrics: null,
        verification: null,
        diffPatch: "",
        worktreeSetupMs: 0,
        worktreeCleanupMs: 0,
        totalWallMs: 0,
        stageMetrics: [],
      });
      return true;
    },
    finishParticipant(input) {
      const trial = trials.find((item) => item.id === input.trialId);
      if (trial === undefined) return false;
      trial.status = "ready_for_evaluation";
      trial.autoRunId = input.autoRunId;
      trial.attempts[trial.attempts.length - 1] = input.attempt;
      trial.participantMetrics = input.participantMetrics;
      trial.verification = input.verification;
      trial.diffPatch = input.diffPatch;
      return true;
    },
    completeEvaluation(input) {
      const trial = trials.find((item) => item.id === input.trialId);
      if (trial === undefined || trial.verification === null) return false;
      trial.quality = input.quality;
      trial.evaluatorMetrics = input.evaluatorMetrics;
      trial.status = trial.verification.passed ? "passed" : "failed";
      return true;
    },
    invalidateTrial(input) {
      const trial = trials.find((item) => item.id === input.trialId);
      if (trial === undefined) return false;
      trial.status = "invalid";
      trial.error = input.error;
      trial.attempts[trial.attempts.length - 1] = input.attempt;
      trial.participantMetrics = input.attempt.participantMetrics;
      trial.verification = input.attempt.verification;
      trial.diffPatch = input.attempt.diffPatch;
      return true;
    },
    updateAttempt(input) {
      const trial = trials.find((item) => item.id === input.trialId);
      if (trial === undefined) return false;
      trial.attempts[trial.attempts.length - 1] = input.attempt;
      return true;
    },
    appendTrialEvent: () => true,
    listTrialEvents: () => [],
    finishBenchmark(_id, _owner, status) {
      if (run === null) return false;
      run.status = status;
      return true;
    },
  };
  return { ledger, trials };
}

describe("BenchmarkCoordinator", () => {
  test("runs paired candidates sequentially, persists evidence, and does not rerun terminal trials", async () => {
    const order: string[] = [];
    let elapsedMs = 0;
    const { ledger, trials } = createMemoryLedger();
    const worktrees: WorktreePort = {
      resolveCleanBase: async () => "abc123",
      create: async (_repo, _base, trialId) => {
        elapsedMs += 5;
        const [variant, repetition] = trialId.split("-");
        order.push(`create:${variant}:${repetition}`);
        return { path: `/work/${trialId}` };
      },
      capturePatch: async (path) => {
        elapsedMs += 3;
        const [variant, repetition] = path.split("/").pop()!.split("-");
        order.push(`patch:${variant}:${repetition}`);
        return `patch ${path}`;
      },
      remove: async (_repo, path) => {
        elapsedMs += 2;
        const [variant, repetition] = path.split("/").pop()!.split("-");
        order.push(`remove:${variant}:${repetition}`);
      },
    };
    const participant = (variant: "auto" | "normal"): BenchmarkParticipant => ({
      run: async (input, emitEvent) => {
        elapsedMs += 11;
        order.push(`run:${variant}:${input.trialId.split("-")[1]}`);
        emitEvent({
          type: "turn.completed",
          payload: JSON.stringify({
            type: "turn.completed",
            usage: { input_tokens: 1, cached_input_tokens: 0, output_tokens: 1, reasoning_output_tokens: 0 },
          }),
        });
        return { autoRunId: variant === "auto" ? "auto-run" : null, invocationCount: 1, stageMetrics: [] };
      },
    });
    const verifier: VerificationPort = {
      verify: async (path) => {
        elapsedMs += 7;
        const [variant, repetition] = path.split("/").pop()!.split("-");
        order.push(`verify:${variant}:${repetition}`);
        return {
          passed: true,
          durationMs: 7,
          commands: [{ command: "check", exitCode: 0, stdout: "", stderr: "", truncated: false, durationMs: 7 }],
        };
      },
    };
    const evaluator: EvaluationPort = {
      evaluate: async (input) => {
        elapsedMs += 13;
        expect(input).not.toHaveProperty("variant");
        expect(input.task).toBe("task");
        order.push(`evaluate:${input.diffPatch.includes("auto-0") ? "auto" : "normal"}:0`);
        return { correctness: 4, scopeDiscipline: 4, maintainability: 4, rationale: "good", blockingDefect: null };
      },
    };
    const coordinator = new BenchmarkCoordinator({
      ledger,
      worktrees,
      autoParticipant: participant("auto"),
      normalParticipant: participant("normal"),
      verifier,
      evaluator,
      environment: {
        probe: async () => ({ controllerVersion: "0.1.0", controllerCommit: "controller", codexVersion: "1" }),
      },
      clock: () => time,
      now: () => elapsedMs,
    });
    const created = await coordinator.create({
      task: "task",
      repoPath: "/repo",
      baseRef: "HEAD",
      acceptanceCommands: ["check"],
      mode: "trial",
      repetitionOverride: null,
      baseline: { model: "model", effort: "high" },
      orderSeed: 0,
      approved: true,
      keepWorktrees: false,
    });
    expect(created.status).toBe("completed");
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
    expect(trials[0]?.participantMetrics?.executionMs).toBe(11);
    expect(trials[0]?.attempts.at(-1)).toMatchObject({ worktreeSetupMs: 5, worktreeCleanupMs: 2, totalWallMs: 28 });
    await coordinator.resume("bench-1");
    expect(order).toHaveLength(12);
  });

  test("persists partial events and patch before removing a failed participant worktree", async () => {
    const directory = await mkdtemp(join(tmpdir(), "codex-auto-benchmark-failure-"));
    const ledger = new SqliteBenchmarkLedger(join(directory, "benchmark.sqlite"));
    const order: string[] = [];
    const worktrees: WorktreePort = {
      resolveCleanBase: async () => "abc123",
      create: async (_repo, _base, trialId) => ({ path: `/work/${trialId}` }),
      capturePatch: async (path) => {
        order.push(`patch:${path}`);
        return `partial patch ${path}`;
      },
      remove: async (_repo, path) => {
        order.push(`remove:${path}`);
      },
    };
    const participant: BenchmarkParticipant = {
      run: async (_input, emitEvent) => {
        emitEvent({
          type: "turn.completed",
          payload: JSON.stringify({
            type: "turn.completed",
            usage: { input_tokens: 2, cached_input_tokens: 1, output_tokens: 1, reasoning_output_tokens: 0 },
          }),
        });
        throw new Error("participant crashed");
      },
    };
    const coordinator = new BenchmarkCoordinator({
      ledger,
      worktrees,
      autoParticipant: participant,
      normalParticipant: participant,
      verifier: {
        verify: async () => {
          throw new Error("verification must not run");
        },
      },
      evaluator: {
        evaluate: async () => {
          throw new Error("evaluation must not run");
        },
      },
      environment: {
        probe: async () => ({ controllerVersion: "0.1.0", controllerCommit: "controller", codexVersion: "1" }),
      },
      clock: () => time,
    });

    const completed = await coordinator.create({
      task: "task",
      repoPath: "/repo",
      baseRef: "HEAD",
      acceptanceCommands: ["check"],
      mode: "trial",
      repetitionOverride: null,
      baseline: { model: "model", effort: "high" },
      orderSeed: 0,
      approved: true,
      keepWorktrees: false,
    });
    const trials = ledger.listTrials(completed.id);
    expect(completed.status).toBe("completed_with_invalid_trials");
    expect(trials.every((trial) => trial.attempts.at(-1)?.diffPatch.startsWith("partial patch"))).toBe(true);
    expect(trials.every((trial) => trial.attempts.at(-1)?.participantMetrics?.tokens.inputTokens === 2)).toBe(true);
    expect(order).toEqual([
      `patch:/work/${trials[0]?.id}`,
      `remove:/work/${trials[0]?.id}`,
      `patch:/work/${trials[1]?.id}`,
      `remove:/work/${trials[1]?.id}`,
    ]);
    ledger.close();
    await rm(directory, { recursive: true, force: true });
  });

  test("skips evaluation when the paired participant is invalid", async () => {
    const { ledger } = createMemoryLedger();
    let evaluatorCalls = 0;
    const worktrees: WorktreePort = {
      resolveCleanBase: async () => "abc123",
      create: async (_repo, _base, trialId) => ({ path: `/work/${trialId}` }),
      capturePatch: async (path) => `patch ${path}`,
      remove: async () => {},
    };
    const autoParticipant: BenchmarkParticipant = {
      run: async () => {
        throw new Error("auto participant crashed");
      },
    };
    const normalParticipant: BenchmarkParticipant = {
      run: async (_input, emitEvent) => {
        emitEvent({
          type: "turn.completed",
          payload: JSON.stringify({
            type: "turn.completed",
            usage: { input_tokens: 3, cached_input_tokens: 1, output_tokens: 2, reasoning_output_tokens: 0 },
          }),
        });
        return { autoRunId: null, invocationCount: 1, stageMetrics: [] };
      },
    };
    const coordinator = new BenchmarkCoordinator({
      ledger,
      worktrees,
      autoParticipant,
      normalParticipant,
      verifier: {
        verify: async () => ({
          passed: true,
          durationMs: 4,
          commands: [{ command: "check", exitCode: 0, stdout: "", stderr: "", truncated: false, durationMs: 4 }],
        }),
      },
      evaluator: {
        evaluate: async () => {
          evaluatorCalls += 1;
          return {
            correctness: 4,
            scopeDiscipline: 4,
            maintainability: 4,
            rationale: "good",
            blockingDefect: null,
          };
        },
      },
      environment: {
        probe: async () => ({ controllerVersion: "0.1.0", controllerCommit: "controller", codexVersion: "1" }),
      },
      clock: () => time,
    });

    const completed = await coordinator.create({
      task: "task",
      repoPath: "/repo",
      baseRef: "HEAD",
      acceptanceCommands: ["check"],
      mode: "trial",
      repetitionOverride: null,
      baseline: { model: "model", effort: "high" },
      orderSeed: 0,
      approved: true,
      keepWorktrees: false,
    });
    const trials = ledger.listTrials(completed.id);
    const normalTrial = trials.find((trial) => trial.variant === "normal");

    expect(evaluatorCalls).toBe(0);
    expect(completed.status).toBe("completed_with_invalid_trials");
    expect(trials.every((trial) => trial.status === "invalid")).toBe(true);
    expect(normalTrial?.error).toContain("Paired evaluation skipped");
    expect(normalTrial?.participantMetrics?.tokens.inputTokens).toBe(3);
    expect(normalTrial?.verification?.passed).toBe(true);
    expect(normalTrial?.diffPatch).toBe(`patch /work/${normalTrial?.id}`);
    expect(normalTrial?.attempts.at(-1)?.status).toBe("invalid");
  });
});
