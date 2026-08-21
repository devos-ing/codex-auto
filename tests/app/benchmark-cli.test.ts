import { describe, expect, test } from "bun:test";
import { runBenchmarkCli } from "../../src/app/benchmark-cli.ts";
import type { BenchmarkRequest } from "../../src/features/benchmark/benchmark-coordinator.ts";
import type { BenchmarkRun } from "../../src/features/benchmark/benchmark.ts";
import type { BenchmarkLedger } from "../../src/features/benchmark/benchmark-ledger.ts";

describe("benchmark CLI", () => {
  test("creates an approval-gated benchmark with durable retention policy", async () => {
    const lines: string[] = [];
    const requests: string[] = [];
    const coordinator = { create: async (input: BenchmarkRequest): Promise<BenchmarkRun> => { requests.push(JSON.stringify(input)); return { id: "bench-1", task: input.task, repoPath: input.repoPath, baseCommit: "abc", mode: input.mode, repetitionCount: 1, orderSeed: input.orderSeed, controllerVersion: "0.1", controllerCommit: "commit", codexVersion: "codex", baseline: input.baseline, acceptanceCommands: input.acceptanceCommands, keepWorktrees: input.keepWorktrees, status: "awaiting_approval", createdAt: "2026-08-21T00:00:00.000Z", updatedAt: "2026-08-21T00:00:00.000Z" }; }, approve: async (): Promise<BenchmarkRun> => { throw new Error("not used"); }, resume: async (): Promise<BenchmarkRun> => { throw new Error("not used"); } };
    const ledger = { getBenchmark: () => null, listTrials: () => [] } as Pick<BenchmarkLedger, "getBenchmark" | "listTrials">;
    const exitCode = await runBenchmarkCli(["task", "real task", "--repo", "/repo", "--verify", "bun test", "--keep-worktrees"], { coordinator, ledger, terminal: { write: (line) => lines.push(line), writeError: (line) => lines.push(line) } });
    expect(exitCode).toBe(0); expect(requests[0]).toContain("real task"); expect(requests[0]).toContain('"keepWorktrees":true'); expect(lines.join("\n")).toContain("benchmark approve bench-1");
  });

  test("supports approve, resume, status, and both report formats", async () => {
    const lines: string[] = [];
    let approvals = 0;
    let resumes = 0;
    const run: BenchmarkRun = { id: "bench-1", task: "task", repoPath: "/repo", baseCommit: "abc", mode: "trial", repetitionCount: 1, orderSeed: 7, controllerVersion: "0.1", controllerCommit: "commit", codexVersion: "codex", baseline: { model: "model", effort: "high" }, acceptanceCommands: ["check"], keepWorktrees: false, status: "completed_with_invalid_trials", createdAt: "2026-08-21T00:00:00.000Z", updatedAt: "2026-08-21T00:00:01.000Z" };
    const coordinator = { create: async (): Promise<BenchmarkRun> => run, approve: async (): Promise<BenchmarkRun> => { approvals += 1; return run; }, resume: async (): Promise<BenchmarkRun> => { resumes += 1; return run; } };
    const ledger: Pick<BenchmarkLedger, "getBenchmark" | "listTrials"> = {
      getBenchmark: () => run,
      listTrials: () => [{ id: "auto-0", benchmarkId: run.id, variant: "auto", repetition: 0, orderIndex: 0, status: "invalid", autoRunId: null, attempts: [], participantMetrics: null, verification: null, quality: null, evaluatorMetrics: null, diffPatch: "", error: "network failed", startedAt: null, completedAt: null }],
    };
    const terminal = { write: (line: string) => lines.push(line), writeError: (line: string) => lines.push(line) };

    for (const argv of [["approve", run.id], ["resume", run.id], ["status", run.id], ["report", run.id, "--format", "markdown"], ["report", run.id, "--format", "json"]]) {
      expect(await runBenchmarkCli(argv, { coordinator, ledger, terminal })).toBe(0);
    }
    expect(approvals).toBe(1);
    expect(resumes).toBe(1);
    expect(lines.join("\n")).toContain("# Real-task benchmark report");
    expect(lines.join("\n")).toContain('"benchmark"');
  });

  test("rejects a task without an acceptance command", async () => {
    const coordinator = { create: async (): Promise<BenchmarkRun> => { throw new Error("must not create"); }, approve: async (): Promise<BenchmarkRun> => { throw new Error("not used"); }, resume: async (): Promise<BenchmarkRun> => { throw new Error("not used"); } };
    const ledger = { getBenchmark: () => null, listTrials: () => [] } as Pick<BenchmarkLedger, "getBenchmark" | "listTrials">;
    const lines: string[] = [];
    expect(await runBenchmarkCli(["task", "missing verification"], { coordinator, ledger, terminal: { write: (line) => lines.push(line), writeError: (line) => lines.push(line) } })).toBe(1);
    expect(lines.join("\n")).toContain("failed");
  });
});
