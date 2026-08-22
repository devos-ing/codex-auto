import { describe, expect, test } from "bun:test";
import type { BenchmarkTrial } from "../../src/features/benchmark/benchmark.ts";
import {
  buildBenchmarkReport,
  BenchmarkReportSchema,
  renderBenchmarkJson,
  renderBenchmarkMarkdown,
} from "../../src/features/benchmark/report.ts";

const metrics = {
  tokens: { inputTokens: 10, cachedInputTokens: 2, uncachedInputTokens: 8, outputTokens: 4, reasoningOutputTokens: 2 },
  invocationCount: 1,
  reconnectCount: 0,
  executionMs: 10,
};
const verification = {
  passed: true,
  durationMs: 1,
  commands: [{ command: "check", exitCode: 0, stdout: "", stderr: "", truncated: false, durationMs: 1 }],
};
const quality = { correctness: 4, scopeDiscipline: 3, maintainability: 4, rationale: "good", blockingDefect: null };
describe("benchmark reports", () => {
  test("renders quality-first Markdown and validated JSON", () => {
    const run = {
      id: "bench",
      task: "task",
      repoPath: "/repo",
      baseCommit: "abc123",
      mode: "trial" as const,
      repetitionCount: 1,
      orderSeed: 0,
      controllerVersion: "0.1",
      controllerCommit: "commit",
      codexVersion: "codex",
      baseline: { model: "model", effort: "high" as const },
      acceptanceCommands: ["check"],
      keepWorktrees: false,
      status: "completed" as const,
      createdAt: "2026-08-21T00:00:00.000Z",
      updatedAt: "2026-08-21T00:00:01.000Z",
    };
    const trials: BenchmarkTrial[] = ["auto", "normal"].map((variant, orderIndex) => ({
      id: variant,
      benchmarkId: "bench",
      variant: variant as "auto" | "normal",
      repetition: 0,
      orderIndex,
      status: "passed" as const,
      autoRunId: variant === "auto" ? "auto-run" : null,
      attempts: [
        {
          id: `${variant}-attempt`,
          worktreePath: null,
          status: "completed" as const,
          startedAt: "2026-08-21T00:00:00.000Z",
          participantStartedAt: "2026-08-21T00:00:00.100Z",
          completedAt: "2026-08-21T00:00:01.000Z",
          error: null,
          participantMetrics: metrics,
          verification,
          diffPatch: `${variant} patch`,
          worktreeSetupMs: 2,
          worktreeCleanupMs: 3,
          totalWallMs: 16,
          stageMetrics:
            variant === "auto"
              ? [
                  {
                    stage: "classify",
                    modelRole: "luna" as const,
                    effort: "medium" as const,
                    tokens: metrics.tokens,
                    reconnectCount: 0,
                    executionMs: 5,
                    context: null,
                  },
                  {
                    stage: "implement",
                    modelRole: "terra" as const,
                    effort: "high" as const,
                    tokens: metrics.tokens,
                    reconnectCount: 0,
                    executionMs: 10,
                    context: {
                      serializedBytes: 842,
                      sourcePacketCount: 2,
                      includedSections: ["approved_plan", "open_step_ids", "unresolved_findings"],
                    },
                  },
                ]
              : [],
        },
      ],
      participantMetrics: metrics,
      verification,
      quality,
      evaluatorMetrics: metrics,
      diffPatch: `${variant} patch`,
      error: null,
      startedAt: null,
      completedAt: null,
    }));
    const report = buildBenchmarkReport(run, trials);
    const markdown = renderBenchmarkMarkdown(report);
    expect(markdown).toContain("Base commit: abc123");
    expect(markdown).toContain("Acceptance commands: `check`");
    expect(markdown).toContain("Controller: 0.1 (commit)");
    expect(markdown).toContain("Codex CLI: codex");
    expect(markdown).toContain("Normal baseline: model/high");
    expect(markdown).toContain("Total benchmark wall ms: 1000");
    expect(markdown).toContain("| Auto |");
    expect(markdown).toContain("| Normal |");
    expect(markdown).toContain("Uncached input");
    expect(markdown).toContain("Structured context bytes");
    expect(markdown).toContain("| Auto | 100% | 4 | 3 | 4 | 8 | 842 | 10 | 0 | 0 |");
    expect(markdown).toContain("| Normal | 100% | 4 | 3 | 4 | 8 | 0 | 10 | 0 | 0 |");
    expect(markdown).toContain("Correctness");
    expect(markdown).toContain("Evaluator cost");
    expect(markdown).toContain("Participant tokens: input 10");
    expect(markdown).toContain("Verification: passed");
    expect(markdown).toContain("`check`: exit 0; 1 ms");
    expect(markdown).toContain("Reviewer rationale: good");
    expect(markdown).toContain("Worktree: setup 2 ms; cleanup 3 ms");
    expect(markdown).toContain("classify | luna | medium | 5 ms");
    expect(markdown).toContain(
      "| Stage | Model role | Effort | Execution ms | Context bytes | Sources | Input | Cached | Output | Reasoning | Reconnects |",
    );
    expect(markdown).toContain("| classify | luna | medium | 5 ms | - | - | 10 | 2 | 4 | 2 | 0 |");
    expect(markdown).toContain("| implement | terra | high | 10 ms | 842 | 2 | 10 | 2 | 4 | 2 | 0 |");
    expect(markdown).not.toContain("Overall score");
    expect(BenchmarkReportSchema.parse(JSON.parse(renderBenchmarkJson(report)))).toEqual(report);

    const failedQuality = {
      correctness: 0,
      scopeDiscipline: 1,
      maintainability: 0,
      rationale: "acceptance failed",
      blockingDefect: "check failed",
    };
    const failedAuto = {
      ...trials[0]!,
      id: "auto-failed",
      repetition: 1,
      orderIndex: 2,
      status: "failed" as const,
      verification: { ...verification, passed: false },
      quality: failedQuality,
    };
    const qualityReport = buildBenchmarkReport({ ...run, repetitionCount: 2 }, [trials[0]!, failedAuto, trials[1]!]);
    expect(qualityReport.summaries.find((item) => item.variant === "auto")?.correctnessMedian).toBe(2);
  });
});
