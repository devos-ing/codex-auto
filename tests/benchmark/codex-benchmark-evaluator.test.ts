import { describe, expect, test } from "bun:test";
import { CodexBenchmarkEvaluator } from "../../src/infrastructure/codex/codex-benchmark-evaluator.ts";
import type { CodexProcessRunner } from "../../src/infrastructure/codex/codex-stage-executor.ts";

describe("CodexBenchmarkEvaluator", () => {
  test("uses a read-only, blinded structured evaluation", async () => {
    let requestText = "";
    const runner: CodexProcessRunner = {
      run: async (request) => {
        requestText = JSON.stringify(request);
        return {
          finalOutput: JSON.stringify({
            correctness: 4,
            scopeDiscipline: 3,
            maintainability: 4,
            rationale: "good",
            blockingDefect: null,
          }),
        };
      },
    };
    const evaluator = new CodexBenchmarkEvaluator(runner, { model: "evaluator", effort: "high" });
    const result = await evaluator.evaluate(
      {
        task: "task",
        verification: {
          passed: true,
          durationMs: 1,
          commands: [{ command: "check", exitCode: 0, stdout: "", stderr: "", truncated: false, durationMs: 1 }],
        },
        diffPatch: "patch",
      },
      () => {},
    );
    expect(result.correctness).toBe(4);
    expect(requestText).toContain('"sandbox":"read-only"');
    const prompt = JSON.parse(requestText).prompt as string;
    expect(prompt).toContain("patch");
    expect(prompt).not.toContain("normal");
    expect(prompt).not.toContain("auto");
  });
});
