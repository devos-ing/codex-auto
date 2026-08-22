import { describe, expect, test } from "bun:test";
import { DirectBenchmarkParticipant } from "../../src/infrastructure/codex/direct-benchmark-participant.ts";
import type { CodexProcessRequest } from "../../src/infrastructure/codex/codex-process.ts";
import type { CodexProcessRunner } from "../../src/infrastructure/codex/codex-stage-executor.ts";

describe("DirectBenchmarkParticipant", () => {
  test("carries benchmark approval into the direct candidate prompt", async () => {
    const requests: CodexProcessRequest[] = [];
    const runner: CodexProcessRunner = {
      run: async (request, emit) => {
        requests.push(request);
        emit({ type: "turn.completed" });
        return { finalOutput: "done" };
      },
    };
    const participant = new DirectBenchmarkParticipant(runner);
    const events: string[] = [];
    const result = await participant.run(
      {
        task: "real task",
        worktreePath: "/candidate",
        baseCommit: "abc",
        trialId: "normal-0",
        baseline: { model: "baseline", effort: "high" },
      },
      (event) => events.push(event.payload),
    );
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      model: "baseline",
      effort: "high",
      sandbox: "workspace-write",
      cwd: "/candidate",
      outputSchemaJson: null,
    });
    expect(requests[0]?.prompt).toContain("already approved to implement");
    expect(requests[0]?.prompt).toContain("Do not pause to ask for additional");
    expect(requests[0]?.prompt).toContain("Task:\nreal task");
    expect(events).toEqual(['{"type":"turn.completed"}']);
    expect(result).toEqual({ autoRunId: null, invocationCount: 1, stageMetrics: [] });
  });
});
