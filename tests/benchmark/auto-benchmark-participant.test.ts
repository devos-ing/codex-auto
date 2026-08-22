import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AutoBenchmarkParticipant } from "../../src/app/auto-benchmark-participant.ts";
import { RunEventRelay } from "../../src/app/run-event-relay.ts";
import { Orchestrator, type StageExecutor } from "../../src/features/orchestration/orchestrator.ts";
import { aggregateInterruptedMetrics } from "../../src/features/benchmark/metrics.ts";
import { createPlanReference, type ApprovedPlan } from "../../src/features/context/approved-plan.ts";
import { StageAttemptInputRecordSchema } from "../../src/features/context/stage-context.ts";
import { SqliteBenchmarkLedger } from "../../src/infrastructure/sqlite/sqlite-benchmark-ledger.ts";
import { SqliteRunLedger } from "../../src/infrastructure/sqlite/sqlite-run-ledger.ts";

const directories: string[] = [];
const approvedPlan: ApprovedPlan = {
  version: 1,
  goal: "Complete the benchmark task.",
  scope: ["Candidate worktree"],
  nonGoals: [],
  constraints: ["Preserve benchmark isolation"],
  steps: [
    {
      id: "complete-task",
      outcome: "The candidate task is complete.",
      acceptanceCriteria: ["The benchmark acceptance command passes."],
    },
  ],
  verificationCommands: ["check"],
};
const planReference = createPlanReference(approvedPlan);

class StructuredContextRunLedger extends SqliteRunLedger {
  override listStageAttempts(runId: string) {
    const attempts = super.listStageAttempts(runId);
    if (attempts.length !== 4 || !attempts.every((attempt) => attempt.status === "completed")) return attempts;
    return attempts.map((attempt) => {
      if (attempt.kind !== "implement") return attempt;
      const input = StageAttemptInputRecordSchema.parse(JSON.parse(attempt.input));
      return {
        ...attempt,
        input: JSON.stringify({
          ...input,
          context: {
            serializedBytes: 842,
            sourcePacketCount: 2,
            includedSections: ["approved_plan", "open_step_ids", "unresolved_findings"],
          },
        }),
      };
    });
  }
}

afterEach(async () => {
  await Promise.all(directories.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

describe("AutoBenchmarkParticipant", () => {
  test("runs every selected Auto stage with candidate-worktree approval", async () => {
    const directory = await mkdtemp(join(tmpdir(), "codex-auto-auto-participant-"));
    directories.push(directory);
    const ledger = new StructuredContextRunLedger(join(directory, "runs.sqlite"));
    const events = new RunEventRelay();
    const recordUsage = (runId: string) => {
      const event = {
        type: "codex.turn.completed",
        payload: JSON.stringify({
          type: "turn.completed",
          usage: { input_tokens: 1, cached_input_tokens: 0, output_tokens: 1, reasoning_output_tokens: 0 },
        }),
      };
      ledger.appendEvent({ runId, ...event });
      events.publish(runId, event);
    };
    const executor: StageExecutor = {
      classify: async (request) => {
        recordUsage(request.runId);
        return {
          taskType: "feature",
          scope: "local",
          ambiguity: 1,
          architectureRisk: 1,
          needsRepoResearch: false,
          securitySensitive: false,
          concurrencySensitive: false,
          irreversibleChange: false,
        };
      },
      execute: async (request) => {
        recordUsage(request.runId);
        return {
          outcome: "completed",
          summary: request.stage.kind,
          decisions: [],
          evidence: [],
          openQuestions: [],
          artifacts: [],
          escalation: null,
          ...(request.stage.kind === "plan" ? { proposedPlan: approvedPlan } : {}),
          ...(request.stage.kind === "implement"
            ? {
                planReference,
                implementationResult: {
                  completedStepIds: ["complete-task"],
                  changedArtifacts: ["candidate.patch"],
                  verificationEvidence: ["check: exit 0"],
                },
              }
            : {}),
          ...(request.stage.kind === "review" ? { planReference, reviewFindings: [] } : {}),
        };
      },
    };
    const participant = new AutoBenchmarkParticipant(ledger, new Orchestrator(ledger, executor), events);
    const result = await participant.run(
      {
        task: "task",
        worktreePath: "/candidate",
        baseCommit: "abc",
        trialId: "auto-0",
        baseline: { model: "baseline", effort: "high" },
      },
      () => {},
    );
    expect(ledger.getRun(result.autoRunId!)?.repoPath).toBe("/candidate");
    expect(ledger.getRun(result.autoRunId!)?.autoApprove).toBe(true);
    expect(result.invocationCount).toBe(4);
    expect(result.stageMetrics).toHaveLength(4);
    expect(result.stageMetrics.map((stage) => stage.tokens.inputTokens)).toEqual([1, 1, 1, 1]);
    expect(result.stageMetrics.find((stage) => stage.stage === "implement")?.context).toEqual({
      serializedBytes: 842,
      sourcePacketCount: 2,
      includedSections: ["approved_plan", "open_step_ids", "unresolved_findings"],
    });
    ledger.close();
  });

  test("propagates benchmark cancellation to the active Auto stage", async () => {
    const directory = await mkdtemp(join(tmpdir(), "codex-auto-auto-participant-abort-"));
    directories.push(directory);
    const ledger = new SqliteRunLedger(join(directory, "runs.sqlite"));
    const events = new RunEventRelay();
    const relayedTypes: string[] = [];
    let receivedSignal: AbortSignal | undefined;
    const executor: StageExecutor = {
      classify: async (request, signal) => {
        receivedSignal = signal;
        const event = {
          type: "codex.turn.completed",
          payload: JSON.stringify({
            type: "turn.completed",
            usage: { input_tokens: 2, cached_input_tokens: 1, output_tokens: 1, reasoning_output_tokens: 0 },
          }),
        };
        ledger.appendEvent({ runId: request.runId, ...event });
        events.publish(request.runId, event);
        await new Promise<void>((_resolve, reject) => {
          signal?.addEventListener("abort", () => reject(new Error("Benchmark aborted.")), { once: true });
        });
        throw new Error("Unreachable classifier completion.");
      },
      execute: async (request) => ({
        outcome: "completed",
        summary: request.stage.kind,
        decisions: [],
        evidence: [],
        openQuestions: [],
        artifacts: [],
        escalation: null,
      }),
    };
    const participant = new AutoBenchmarkParticipant(ledger, new Orchestrator(ledger, executor), events);
    const controller = new AbortController();
    const pending = participant.run(
      {
        task: "task",
        worktreePath: "/candidate",
        baseCommit: "abc",
        trialId: "auto-0",
        baseline: { model: "baseline", effort: "high" },
      },
      (event) => relayedTypes.push(event.type),
      controller.signal,
    );
    await Promise.resolve();
    controller.abort();

    await expect(pending).rejects.toThrow();
    expect(receivedSignal?.aborted).toBe(true);
    expect(relayedTypes).toEqual(["auto.run.started", "codex.turn.completed"]);
    ledger.close();
  });

  test("streams partial Auto events into durable stale-trial recovery", async () => {
    const directory = await mkdtemp(join(tmpdir(), "codex-auto-auto-participant-recovery-"));
    directories.push(directory);
    const path = join(directory, "runs.sqlite");
    const runLedger = new SqliteRunLedger(path);
    let now = "2026-08-21T00:00:00.000Z";
    const benchmarkLedger = new SqliteBenchmarkLedger(path, { clock: () => now, aggregateInterruptedMetrics });
    const benchmark = benchmarkLedger.createBenchmark(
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
        baseline: { model: "baseline", effort: "high" },
        acceptanceCommands: ["check"],
        keepWorktrees: false,
      },
      [{ variant: "auto", repetition: 0, orderIndex: 0 }],
    );
    benchmarkLedger.approveBenchmark(benchmark.id);
    expect(benchmarkLedger.claimBenchmark(benchmark.id, "owner-a", "2026-08-21T00:00:01.000Z")).toBe(true);
    const trial = benchmarkLedger.listTrials(benchmark.id)[0]!;
    expect(benchmarkLedger.startTrial(trial.id, "owner-a", "attempt-a", now)).toBe(true);
    now = "2026-08-21T00:00:00.500Z";
    const runningAttempt = benchmarkLedger.listTrials(benchmark.id)[0]!.attempts[0]!;
    expect(
      benchmarkLedger.updateAttempt({
        trialId: trial.id,
        ownerToken: "owner-a",
        attempt: { ...runningAttempt, participantStartedAt: now },
      }),
    ).toBe(true);
    const events = new RunEventRelay();
    const executor: StageExecutor = {
      classify: async (request, signal) => {
        const event = {
          type: "codex.turn.completed",
          payload: JSON.stringify({
            type: "turn.completed",
            usage: { input_tokens: 3, cached_input_tokens: 1, output_tokens: 1, reasoning_output_tokens: 0 },
          }),
        };
        runLedger.appendEvent({ runId: request.runId, ...event });
        events.publish(request.runId, event);
        await new Promise<void>((_resolve, reject) =>
          signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true }),
        );
        throw new Error("unreachable");
      },
      execute: async (request) => ({
        outcome: "completed",
        summary: request.stage.kind,
        decisions: [],
        evidence: [],
        openQuestions: [],
        artifacts: [],
        escalation: null,
      }),
    };
    const participant = new AutoBenchmarkParticipant(runLedger, new Orchestrator(runLedger, executor), events);
    const controller = new AbortController();
    const pending = participant.run(
      {
        task: "task",
        worktreePath: "/candidate",
        baseCommit: "abc",
        trialId: trial.id,
        baseline: { model: "baseline", effort: "high" },
      },
      (event) => {
        benchmarkLedger.appendTrialEvent({
          benchmarkId: benchmark.id,
          trialId: trial.id,
          ownerToken: "owner-a",
          type: event.type,
          payload: event.payload,
        });
      },
      controller.signal,
    );
    await Promise.resolve();
    controller.abort();
    await expect(pending).rejects.toThrow();
    now = "2026-08-21T00:00:02.000Z";
    expect(benchmarkLedger.claimBenchmark(benchmark.id, "owner-b", "2026-08-21T00:05:00.000Z")).toBe(true);
    const recovered = benchmarkLedger.listTrials(benchmark.id)[0]!;
    expect(recovered.autoRunId).not.toBeNull();
    expect(recovered.participantMetrics?.tokens.inputTokens).toBe(3);
    expect(recovered.participantMetrics?.executionMs).toBe(1500);
    benchmarkLedger.close();
    runLedger.close();
  });
});
