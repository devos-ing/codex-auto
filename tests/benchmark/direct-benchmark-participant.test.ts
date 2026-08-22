import { describe, expect, test } from "bun:test";
import { DirectBenchmarkParticipant } from "../../src/infrastructure/codex/direct-benchmark-participant.ts";
import type { CodexProcessRunner } from "../../src/infrastructure/codex/codex-stage-executor.ts";

describe("DirectBenchmarkParticipant", () => {
  test("runs exactly the supplied task without an Auto schema", async () => {
    const requests: string[] = [];
    const runner: CodexProcessRunner = {
      run: async (request, emit) => {
        requests.push(JSON.stringify(request));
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
    expect(requests[0]).toContain("real task");
    expect(requests[0]).toContain('"outputSchemaJson":null');
    expect(events).toEqual(['{"type":"turn.completed"}']);
    expect(result).toEqual({ autoRunId: null, invocationCount: 1, stageMetrics: [] });
  });
});
