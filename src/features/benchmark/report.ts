import { z } from "zod";
import {
  BenchmarkRunSchema,
  BenchmarkTrialSchema,
  ParticipantMetricsSchema,
  type BenchmarkRun,
  type BenchmarkTrial,
} from "./benchmark.ts";
import { median } from "./metrics.ts";

const VariantSummarySchema = z.object({
  variant: z.enum(["auto", "normal"]),
  passRate: z.number().min(0).max(1),
  validTrialCount: z.number().int().min(0),
  invalidCount: z.number().int().min(0),
  reconnectCount: z.number().int().min(0),
  correctnessMedian: z.number().min(0).max(4),
  scopeDisciplineMedian: z.number().min(0).max(4),
  maintainabilityMedian: z.number().min(0).max(4),
  inputTokenMedian: z.number().min(0),
  cachedInputTokenMedian: z.number().min(0),
  uncachedInputTokenMedian: z.number().min(0),
  structuredContextBytesMedian: z.number().min(0),
  outputTokenMedian: z.number().min(0),
  reasoningOutputTokenMedian: z.number().min(0),
  executionMsMedian: z.number().min(0),
});
export const BenchmarkReportSchema = z.object({
  benchmark: BenchmarkRunSchema,
  summaries: z.array(VariantSummarySchema).length(2),
  trials: z.array(BenchmarkTrialSchema),
  evaluatorMetrics: ParticipantMetricsSchema,
});
export type BenchmarkReport = z.infer<typeof BenchmarkReportSchema>;

function summaryFor(variant: "auto" | "normal", trials: BenchmarkTrial[]): z.infer<typeof VariantSummarySchema> {
  const matching = trials.filter((trial) => trial.variant === variant);
  const valid = matching.filter((trial) => trial.status === "passed" || trial.status === "failed");
  const passing = matching.filter((trial) => trial.status === "passed" && trial.participantMetrics !== null);
  const measured = matching.filter((trial) => trial.participantMetrics !== null);
  const qualities = valid.flatMap((trial) => (trial.quality === null ? [] : [trial.quality]));
  return VariantSummarySchema.parse({
    variant,
    passRate: valid.length === 0 ? 0 : passing.length / valid.length,
    validTrialCount: valid.length,
    invalidCount: matching.filter((trial) => trial.status === "invalid").length,
    reconnectCount: measured.reduce((total, trial) => total + (trial.participantMetrics?.reconnectCount ?? 0), 0),
    correctnessMedian: median(qualities.map((quality) => quality.correctness)),
    scopeDisciplineMedian: median(qualities.map((quality) => quality.scopeDiscipline)),
    maintainabilityMedian: median(qualities.map((quality) => quality.maintainability)),
    inputTokenMedian: median(passing.map((trial) => trial.participantMetrics?.tokens.inputTokens ?? 0)),
    cachedInputTokenMedian: median(passing.map((trial) => trial.participantMetrics?.tokens.cachedInputTokens ?? 0)),
    uncachedInputTokenMedian: median(passing.map((trial) => trial.participantMetrics?.tokens.uncachedInputTokens ?? 0)),
    structuredContextBytesMedian: median(
      passing.map(
        (trial) =>
          trial.attempts
            .at(-1)
            ?.stageMetrics.reduce((total, stage) => total + (stage.context?.serializedBytes ?? 0), 0) ?? 0,
      ),
    ),
    outputTokenMedian: median(passing.map((trial) => trial.participantMetrics?.tokens.outputTokens ?? 0)),
    reasoningOutputTokenMedian: median(
      passing.map((trial) => trial.participantMetrics?.tokens.reasoningOutputTokens ?? 0),
    ),
    executionMsMedian: median(passing.map((trial) => trial.participantMetrics?.executionMs ?? 0)),
  });
}

function renderTrial(trial: BenchmarkTrial): string {
  const attempt = trial.attempts.at(-1);
  const metrics = trial.participantMetrics ?? attempt?.participantMetrics ?? null;
  const verification = trial.verification ?? attempt?.verification ?? null;
  const metricsLines =
    metrics === null
      ? ["Participant metrics: unavailable"]
      : [
          `Participant tokens: input ${metrics.tokens.inputTokens}; cached ${metrics.tokens.cachedInputTokens}; uncached ${metrics.tokens.uncachedInputTokens}; output ${metrics.tokens.outputTokens}; reasoning ${metrics.tokens.reasoningOutputTokens}`,
          `Participant invocations: ${metrics.invocationCount}; reconnects: ${metrics.reconnectCount}; execution ms: ${metrics.executionMs}`,
        ];
  const worktreeLines =
    attempt === undefined
      ? []
      : [
          `Worktree: setup ${attempt.worktreeSetupMs} ms; cleanup ${attempt.worktreeCleanupMs} ms; trial wall ${attempt.totalWallMs} ms${attempt.worktreePath === null ? "" : `; retained at ${attempt.worktreePath}`}`,
        ];
  const verificationLines =
    verification === null
      ? ["Verification: unavailable"]
      : [
          `Verification: ${verification.passed ? "passed" : "failed"}; ${verification.durationMs} ms`,
          ...verification.commands.flatMap((command) => [
            `- \`${command.command}\`: exit ${command.exitCode}; ${command.durationMs} ms${command.truncated ? "; output truncated" : ""}`,
            ...(command.stdout.length === 0 ? [] : [`  - stdout: \`${command.stdout}\``]),
            ...(command.stderr.length === 0 ? [] : [`  - stderr: \`${command.stderr}\``]),
          ]),
        ];
  const qualityLines =
    trial.quality === null
      ? ["Reviewer evidence: unavailable"]
      : [
          `Reviewer ratings: correctness ${trial.quality.correctness}; scope discipline ${trial.quality.scopeDiscipline}; maintainability ${trial.quality.maintainability}`,
          `Reviewer rationale: ${trial.quality.rationale}`,
          ...(trial.quality.blockingDefect === null ? [] : [`Blocking defect: ${trial.quality.blockingDefect}`]),
        ];
  const stageLines =
    attempt === undefined || attempt.stageMetrics.length === 0
      ? []
      : [
          "",
          "Auto stage metrics:",
          "",
          "| Stage | Model role | Effort | Execution ms | Context bytes | Sources | Input | Cached | Output | Reasoning | Reconnects |",
          "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
          ...attempt.stageMetrics.map(
            (stage) =>
              `| ${stage.stage} | ${stage.modelRole} | ${stage.effort} | ${stage.executionMs} ms | ${stage.context?.serializedBytes ?? "-"} | ${stage.context?.sourcePacketCount ?? "-"} | ${stage.tokens.inputTokens} | ${stage.tokens.cachedInputTokens} | ${stage.tokens.outputTokens} | ${stage.tokens.reasoningOutputTokens} | ${stage.reconnectCount} |`,
          ),
        ];
  const attemptLines =
    trial.attempts.length === 0
      ? ["Attempts: none"]
      : [
          "Attempts:",
          ...trial.attempts.map(
            (item) =>
              `- ${item.id}: ${item.status}; wall ${item.totalWallMs} ms${item.error === null ? "" : `; error: ${item.error}`}`,
          ),
        ];
  return [
    `### ${trial.variant === "auto" ? "Auto" : "Normal"} repetition ${trial.repetition}`,
    "",
    `Status: ${trial.status}`,
    ...(trial.autoRunId === null ? [] : [`Auto run: ${trial.autoRunId}`]),
    ...metricsLines,
    ...worktreeLines,
    ...verificationLines,
    ...qualityLines,
    ...attemptLines,
    ...stageLines,
    "",
    "```diff",
    trial.diffPatch.length === 0 ? (attempt?.diffPatch ?? "") : trial.diffPatch,
    "```",
  ].join("\n");
}

export function buildBenchmarkReport(run: BenchmarkRun, trials: BenchmarkTrial[]): BenchmarkReport {
  const benchmark = BenchmarkRunSchema.parse(run);
  const validatedTrials = trials.map((trial) => BenchmarkTrialSchema.parse(trial));
  const evaluator = validatedTrials.flatMap((trial) =>
    trial.evaluatorMetrics === null ? [] : [trial.evaluatorMetrics],
  );
  const evaluatorMetrics = ParticipantMetricsSchema.parse({
    tokens: {
      inputTokens: evaluator.reduce((total, item) => total + item.tokens.inputTokens, 0),
      cachedInputTokens: evaluator.reduce((total, item) => total + item.tokens.cachedInputTokens, 0),
      uncachedInputTokens: evaluator.reduce((total, item) => total + item.tokens.uncachedInputTokens, 0),
      outputTokens: evaluator.reduce((total, item) => total + item.tokens.outputTokens, 0),
      reasoningOutputTokens: evaluator.reduce((total, item) => total + item.tokens.reasoningOutputTokens, 0),
    },
    invocationCount: evaluator.reduce((total, item) => total + item.invocationCount, 0),
    reconnectCount: evaluator.reduce((total, item) => total + item.reconnectCount, 0),
    executionMs: evaluator.reduce((total, item) => total + item.executionMs, 0),
  });
  return BenchmarkReportSchema.parse({
    benchmark,
    summaries: [summaryFor("auto", validatedTrials), summaryFor("normal", validatedTrials)],
    trials: validatedTrials,
    evaluatorMetrics,
  });
}

export function renderBenchmarkMarkdown(report: BenchmarkReport): string {
  const value = BenchmarkReportSchema.parse(report);
  const summaryRows = value.summaries
    .map(
      (item) =>
        `| ${item.variant === "auto" ? "Auto" : "Normal"} | ${(item.passRate * 100).toFixed(0)}% | ${item.correctnessMedian} | ${item.scopeDisciplineMedian} | ${item.maintainabilityMedian} | ${item.uncachedInputTokenMedian} | ${item.structuredContextBytesMedian} | ${item.executionMsMedian} | ${item.invalidCount} | ${item.reconnectCount} |`,
    )
    .join("\n");
  const trialSections = value.trials.map(renderTrial).join("\n\n");
  const totalWallMs = Math.max(0, Date.parse(value.benchmark.updatedAt) - Date.parse(value.benchmark.createdAt));
  return [
    "# Real-task benchmark report",
    "",
    `Task: ${value.benchmark.task}`,
    `Acceptance commands: ${value.benchmark.acceptanceCommands.map((command) => `\`${command}\``).join(", ")}`,
    `Base commit: ${value.benchmark.baseCommit}`,
    `Controller: ${value.benchmark.controllerVersion} (${value.benchmark.controllerCommit})`,
    `Codex CLI: ${value.benchmark.codexVersion}`,
    `Normal baseline: ${value.benchmark.baseline.model}/${value.benchmark.baseline.effort}`,
    `Order seed: ${value.benchmark.orderSeed}`,
    `Total benchmark wall ms: ${totalWallMs}`,
    "",
    "## Quality-first summary",
    "",
    "| Variant | Pass rate | Correctness | Scope discipline | Maintainability | Uncached input | Structured context bytes | Execution ms | Invalid | Reconnects |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    summaryRows,
    "",
    "Quality dimensions remain separate; this report has no universal winner when they conflict.",
    "",
    "## Evaluator cost",
    "",
    `Input: ${value.evaluatorMetrics.tokens.inputTokens}; output: ${value.evaluatorMetrics.tokens.outputTokens}; execution ms: ${value.evaluatorMetrics.executionMs}`,
    "",
    "## Per-trial evidence",
    "",
    trialSections,
  ].join("\n");
}

export function renderBenchmarkJson(report: BenchmarkReport): string {
  return JSON.stringify(BenchmarkReportSchema.parse(report), null, 2);
}
