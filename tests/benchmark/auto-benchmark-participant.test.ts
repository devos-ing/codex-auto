import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AutoBenchmarkParticipant } from "../../src/app/auto-benchmark-participant.ts";
import { Orchestrator, type StageExecutor } from "../../src/features/orchestration/orchestrator.ts";
import { SqliteRunLedger } from "../../src/infrastructure/sqlite/sqlite-run-ledger.ts";

const directories: string[] = [];
afterEach(async () => { await Promise.all(directories.splice(0).map((path) => rm(path, { recursive: true, force: true }))); });

describe("AutoBenchmarkParticipant", () => {
  test("runs every selected Auto stage with candidate-worktree approval", async () => {
    const directory = await mkdtemp(join(tmpdir(), "codex-auto-auto-participant-")); directories.push(directory);
    const ledger = new SqliteRunLedger(join(directory, "runs.sqlite"));
    const recordUsage = (runId: string) => ledger.appendEvent({ runId, type: "codex.turn.completed", payload: JSON.stringify({ type: "turn.completed", usage: { input_tokens: 1, cached_input_tokens: 0, output_tokens: 1, reasoning_output_tokens: 0 } }) });
    const executor: StageExecutor = { classify: async (request) => { recordUsage(request.runId); return { taskType: "feature", scope: "local", ambiguity: 1, architectureRisk: 1, needsRepoResearch: false, securitySensitive: false, concurrencySensitive: false, irreversibleChange: false }; }, execute: async (request) => { recordUsage(request.runId); return { outcome: "completed", summary: request.stage.kind, decisions: [], evidence: [], openQuestions: [], artifacts: [], escalation: null }; } };
    const participant = new AutoBenchmarkParticipant(ledger, new Orchestrator(ledger, executor));
    const result = await participant.run({ task: "task", worktreePath: "/candidate", baseCommit: "abc", trialId: "auto-0", baseline: { model: "baseline", effort: "high" } }, () => {});
    expect(ledger.getRun(result.autoRunId!)?.repoPath).toBe("/candidate");
    expect(ledger.getRun(result.autoRunId!)?.autoApprove).toBe(true);
    expect(result.invocationCount).toBe(4);
    expect(result.stageMetrics).toHaveLength(4);
    expect(result.stageMetrics.map((stage) => stage.tokens.inputTokens)).toEqual([1, 1, 1, 1]);
    ledger.close();
  });

  test("propagates benchmark cancellation to the active Auto stage", async () => {
    const directory = await mkdtemp(join(tmpdir(), "codex-auto-auto-participant-abort-")); directories.push(directory);
    const ledger = new SqliteRunLedger(join(directory, "runs.sqlite"));
    let receivedSignal: AbortSignal | undefined;
    const executor: StageExecutor = {
      classify: async (_request, signal) => {
        receivedSignal = signal;
        await new Promise<void>((_resolve, reject) => {
          signal?.addEventListener("abort", () => reject(new Error("Benchmark aborted.")), { once: true });
        });
        throw new Error("Unreachable classifier completion.");
      },
      execute: async (request) => ({ outcome: "completed", summary: request.stage.kind, decisions: [], evidence: [], openQuestions: [], artifacts: [], escalation: null }),
    };
    const participant = new AutoBenchmarkParticipant(ledger, new Orchestrator(ledger, executor));
    const controller = new AbortController();
    const pending = participant.run({ task: "task", worktreePath: "/candidate", baseCommit: "abc", trialId: "auto-0", baseline: { model: "baseline", effort: "high" } }, () => {}, controller.signal);
    await Promise.resolve();
    controller.abort();

    await expect(pending).rejects.toThrow();
    expect(receivedSignal?.aborted).toBe(true);
    ledger.close();
  });
});
