import { z } from "zod";
import {
  BenchmarkBaselineSchema,
  BenchmarkEnvironmentSchema,
  QualityEvaluationSchema,
  StageMetricsSchema,
  VerificationResultSchema,
  type BenchmarkEnvironment,
  type QualityEvaluation,
  type VerificationResult,
} from "./benchmark.ts";

export const WorktreeHandleSchema = z.object({ path: z.string().min(1) });
export const ParticipantInputSchema = z.object({
  task: z.string().min(1),
  worktreePath: z.string().min(1),
  baseCommit: z.string().min(1),
  trialId: z.string().min(1),
  baseline: BenchmarkBaselineSchema,
});
export const ParticipantEventSchema = z.object({ type: z.string().min(1), payload: z.string() });
export const ParticipantResultSchema = z.object({
  autoRunId: z.string().min(1).nullable(),
  invocationCount: z.number().int().min(0),
  stageMetrics: z.array(StageMetricsSchema).default([]),
});
export const EvaluationInputSchema = z.object({
  task: z.string().min(1),
  verification: VerificationResultSchema,
  diffPatch: z.string(),
});

export type WorktreeHandle = z.infer<typeof WorktreeHandleSchema>;
export type ParticipantInput = z.infer<typeof ParticipantInputSchema>;
export type ParticipantEvent = z.infer<typeof ParticipantEventSchema>;
export type ParticipantResult = z.infer<typeof ParticipantResultSchema>;
export type EvaluationInput = z.infer<typeof EvaluationInputSchema>;

export type WorktreePort = {
  resolveCleanBase(repoPath: string, baseRef: string): Promise<string>;
  create(repoPath: string, baseCommit: string, trialId: string): Promise<WorktreeHandle>;
  capturePatch(worktreePath: string): Promise<string>;
  remove(repoPath: string, worktreePath: string): Promise<void>;
};
export type BenchmarkParticipant = {
  run(input: ParticipantInput, emitEvent: (event: ParticipantEvent) => void, signal?: AbortSignal): Promise<ParticipantResult>;
};
export type VerificationPort = {
  verify(worktreePath: string, commands: string[], signal?: AbortSignal): Promise<VerificationResult>;
};
export type EvaluationPort = {
  evaluate(input: EvaluationInput, emitEvent: (event: ParticipantEvent) => void, signal?: AbortSignal): Promise<QualityEvaluation>;
};
export type EnvironmentProbePort = { probe(): Promise<BenchmarkEnvironment> };

export function parseWorktreeHandle(value: WorktreeHandle): WorktreeHandle { return WorktreeHandleSchema.parse(value); }
export function parseParticipantInput(value: ParticipantInput): ParticipantInput { return ParticipantInputSchema.parse(value); }
export function parseParticipantEvent(value: ParticipantEvent): ParticipantEvent { return ParticipantEventSchema.parse(value); }
export function parseParticipantResult(value: ParticipantResult): ParticipantResult { return ParticipantResultSchema.parse(value); }
export function parseEvaluationInput(value: EvaluationInput): EvaluationInput { return EvaluationInputSchema.parse(value); }
export function parseVerification(value: VerificationResult): VerificationResult { return VerificationResultSchema.parse(value); }
export function parseQuality(value: QualityEvaluation): QualityEvaluation { return QualityEvaluationSchema.parse(value); }
export function parseEnvironment(value: BenchmarkEnvironment): BenchmarkEnvironment { return BenchmarkEnvironmentSchema.parse(value); }
