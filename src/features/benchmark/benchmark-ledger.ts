import type {
  AppendTrialEvent,
  BenchmarkCreate,
  BenchmarkEvent,
  BenchmarkRun,
  BenchmarkStatus,
  BenchmarkTrial,
  CompleteEvaluation,
  FinishParticipant,
  InvalidateTrial,
  ParticipantMetrics,
  UpdateBenchmarkAttempt,
} from "./benchmark.ts";
import type { TrialScheduleItem } from "./schedule.ts";

export type InterruptedMetricsAggregator = (eventPayloads: string[], executionMs: number) => ParticipantMetrics;

export type BenchmarkLedger = {
  createBenchmark(input: BenchmarkCreate, schedule: TrialScheduleItem[]): BenchmarkRun;
  getBenchmark(id: string): BenchmarkRun | null;
  listTrials(benchmarkId: string): BenchmarkTrial[];
  approveBenchmark(id: string): void;
  claimBenchmark(id: string, ownerToken: string, leaseExpiresAt: string): boolean;
  renewBenchmarkClaim(id: string, ownerToken: string, leaseExpiresAt: string): boolean;
  releaseBenchmark(id: string, ownerToken: string): void;
  startTrial(trialId: string, ownerToken: string, attemptId: string, startedAt: string): boolean;
  finishParticipant(input: FinishParticipant): boolean;
  completeEvaluation(input: CompleteEvaluation): boolean;
  invalidateTrial(input: InvalidateTrial): boolean;
  updateAttempt(input: UpdateBenchmarkAttempt): boolean;
  appendTrialEvent(input: AppendTrialEvent): boolean;
  listTrialEvents(trialId: string): BenchmarkEvent[];
  finishBenchmark(id: string, ownerToken: string, status: BenchmarkStatus): boolean;
};
