import { z } from "zod";
import { ContextAssemblyMetricsSchema } from "../context/stage-context.ts";

export const JsonPayloadSchema = z.string().superRefine((payload, context) => {
  try {
    JSON.parse(payload);
  } catch {
    context.addIssue({ code: "custom", message: "Event payload must be valid JSON." });
  }
});

export const AutoRunStartedPayloadSchema = z.object({ autoRunId: z.string().min(1) });

export const BenchmarkModeSchema = z.enum(["trial", "publish"]);
export const BenchmarkVariantSchema = z.enum(["auto", "normal"]);
export const BenchmarkStatusSchema = z.enum([
  "awaiting_approval",
  "created",
  "running",
  "completed",
  "completed_with_invalid_trials",
  "failed",
]);
export const BenchmarkTrialStatusSchema = z.enum([
  "scheduled",
  "running",
  "ready_for_evaluation",
  "passed",
  "failed",
  "invalid",
  "interrupted",
]);

export const BenchmarkEffortSchema = z.enum(["low", "medium", "high", "xhigh"]);

export const BenchmarkBaselineSchema = z.object({
  model: z.string().min(1),
  effort: BenchmarkEffortSchema,
});

export const BenchmarkEnvironmentSchema = z.object({
  controllerVersion: z.string().min(1),
  controllerCommit: z.string().min(1),
  codexVersion: z.string().min(1),
});

export const TokenMetricsSchema = z.object({
  inputTokens: z.number().int().min(0),
  cachedInputTokens: z.number().int().min(0),
  uncachedInputTokens: z.number().int().min(0),
  outputTokens: z.number().int().min(0),
  reasoningOutputTokens: z.number().int().min(0),
});

export const ParticipantMetricsSchema = z.object({
  tokens: TokenMetricsSchema,
  invocationCount: z.number().int().min(0),
  reconnectCount: z.number().int().min(0),
  executionMs: z.number().min(0),
});

export const StageMetricsSchema = z.object({
  stage: z.string().min(1),
  modelRole: z.enum(["luna", "terra", "sol"]),
  effort: BenchmarkEffortSchema,
  tokens: TokenMetricsSchema,
  reconnectCount: z.number().int().min(0),
  executionMs: z.number().min(0),
  context: ContextAssemblyMetricsSchema.nullable().default(null),
});

export const VerificationCommandResultSchema = z.object({
  command: z.string().min(1),
  exitCode: z.number().int(),
  stdout: z.string(),
  stderr: z.string(),
  truncated: z.boolean(),
  durationMs: z.number().min(0),
});

export const VerificationResultSchema = z.object({
  passed: z.boolean(),
  durationMs: z.number().min(0),
  commands: z.array(VerificationCommandResultSchema).min(1),
});

export const QualityEvaluationSchema = z.object({
  correctness: z.number().int().min(0).max(4),
  scopeDiscipline: z.number().int().min(0).max(4),
  maintainability: z.number().int().min(0).max(4),
  rationale: z.string().min(1),
  blockingDefect: z.string().nullable(),
});

export const BenchmarkAttemptSchema = z.object({
  id: z.string().min(1),
  worktreePath: z.string().min(1).nullable(),
  status: z.enum(["running", "completed", "invalid", "interrupted"]),
  startedAt: z.string().datetime(),
  participantStartedAt: z.string().datetime().nullable().default(null),
  completedAt: z.string().datetime().nullable(),
  error: z.string().nullable(),
  participantMetrics: ParticipantMetricsSchema.nullable(),
  verification: VerificationResultSchema.nullable(),
  diffPatch: z.string(),
  worktreeSetupMs: z.number().min(0).default(0),
  worktreeCleanupMs: z.number().min(0).default(0),
  totalWallMs: z.number().min(0).default(0),
  stageMetrics: z.array(StageMetricsSchema).default([]),
});

export const BenchmarkTrialSchema = z
  .object({
    id: z.string().min(1),
    benchmarkId: z.string().min(1),
    variant: BenchmarkVariantSchema,
    repetition: z.number().int().min(0),
    orderIndex: z.number().int().min(0),
    status: BenchmarkTrialStatusSchema,
    autoRunId: z.string().min(1).nullable(),
    attempts: z.array(BenchmarkAttemptSchema),
    participantMetrics: ParticipantMetricsSchema.nullable(),
    verification: VerificationResultSchema.nullable(),
    quality: QualityEvaluationSchema.nullable(),
    evaluatorMetrics: ParticipantMetricsSchema.nullable(),
    diffPatch: z.string(),
    error: z.string().nullable(),
    startedAt: z.string().datetime().nullable(),
    completedAt: z.string().datetime().nullable(),
  })
  .superRefine((trial, context) => {
    if (
      (trial.status === "passed" || trial.status === "failed") &&
      (trial.participantMetrics === null || trial.verification === null)
    ) {
      context.addIssue({
        code: "custom",
        path: ["verification"],
        message: "Terminal trials require participant metrics and verification evidence.",
      });
    }
    if (trial.status === "invalid" && (trial.error === null || trial.error.length === 0)) {
      context.addIssue({
        code: "custom",
        path: ["error"],
        message: "Invalid trials require infrastructure error evidence.",
      });
    }
  });

export const BenchmarkRunSchema = z.object({
  id: z.string().min(1),
  task: z.string().trim().min(1),
  repoPath: z.string().min(1),
  baseCommit: z.string().min(1),
  mode: BenchmarkModeSchema,
  repetitionCount: z.number().int().positive(),
  orderSeed: z.number().int().min(0),
  controllerVersion: z.string().min(1),
  controllerCommit: z.string().min(1),
  codexVersion: z.string().min(1),
  baseline: BenchmarkBaselineSchema,
  acceptanceCommands: z.array(z.string().min(1)).min(1),
  keepWorktrees: z.boolean(),
  status: BenchmarkStatusSchema,
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});

export const BenchmarkCreateSchema = BenchmarkRunSchema.omit({
  id: true,
  status: true,
  createdAt: true,
  updatedAt: true,
});

export const FinishParticipantSchema = z.object({
  trialId: z.string().min(1),
  ownerToken: z.string().min(1),
  autoRunId: z.string().min(1).nullable(),
  attempt: BenchmarkAttemptSchema,
  participantMetrics: ParticipantMetricsSchema,
  verification: VerificationResultSchema,
  diffPatch: z.string(),
  completedAt: z.string().datetime(),
});

export const CompleteEvaluationSchema = z.object({
  trialId: z.string().min(1),
  ownerToken: z.string().min(1),
  quality: QualityEvaluationSchema,
  evaluatorMetrics: ParticipantMetricsSchema.nullable(),
  completedAt: z.string().datetime(),
});

export const InvalidateTrialSchema = z.object({
  trialId: z.string().min(1),
  ownerToken: z.string().min(1),
  attempt: BenchmarkAttemptSchema,
  error: z.string().min(1),
  completedAt: z.string().datetime(),
});

export const UpdateBenchmarkAttemptSchema = z.object({
  trialId: z.string().min(1),
  ownerToken: z.string().min(1),
  attempt: BenchmarkAttemptSchema,
});

export const AppendTrialEventSchema = z.object({
  benchmarkId: z.string().min(1),
  trialId: z.string().min(1),
  ownerToken: z.string().min(1),
  type: z.string().min(1),
  payload: JsonPayloadSchema,
});

export const BenchmarkEventSchema = AppendTrialEventSchema.omit({ ownerToken: true }).extend({
  id: z.number().int().positive(),
  createdAt: z.string().datetime(),
});

export type BenchmarkMode = z.infer<typeof BenchmarkModeSchema>;
export type BenchmarkEffort = z.infer<typeof BenchmarkEffortSchema>;
export type BenchmarkVariant = z.infer<typeof BenchmarkVariantSchema>;
export type BenchmarkStatus = z.infer<typeof BenchmarkStatusSchema>;
export type BenchmarkTrialStatus = z.infer<typeof BenchmarkTrialStatusSchema>;
export type BenchmarkBaseline = z.infer<typeof BenchmarkBaselineSchema>;
export type BenchmarkEnvironment = z.infer<typeof BenchmarkEnvironmentSchema>;
export type TokenMetrics = z.infer<typeof TokenMetricsSchema>;
export type ParticipantMetrics = z.infer<typeof ParticipantMetricsSchema>;
export type StageMetrics = z.infer<typeof StageMetricsSchema>;
export type VerificationResult = z.infer<typeof VerificationResultSchema>;
export type QualityEvaluation = z.infer<typeof QualityEvaluationSchema>;
export type BenchmarkAttempt = z.infer<typeof BenchmarkAttemptSchema>;
export type BenchmarkTrial = z.infer<typeof BenchmarkTrialSchema>;
export type BenchmarkRun = z.infer<typeof BenchmarkRunSchema>;
export type BenchmarkCreate = z.infer<typeof BenchmarkCreateSchema>;
export type FinishParticipant = z.infer<typeof FinishParticipantSchema>;
export type CompleteEvaluation = z.infer<typeof CompleteEvaluationSchema>;
export type InvalidateTrial = z.infer<typeof InvalidateTrialSchema>;
export type UpdateBenchmarkAttempt = z.infer<typeof UpdateBenchmarkAttemptSchema>;
export type AppendTrialEvent = z.infer<typeof AppendTrialEventSchema>;
export type BenchmarkEvent = z.infer<typeof BenchmarkEventSchema>;
