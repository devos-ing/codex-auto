import { z } from "zod";
import {
  AutoRunStartedPayloadSchema,
  BenchmarkAttemptSchema,
  BenchmarkBaselineSchema,
  BenchmarkCreateSchema,
  BenchmarkModeSchema,
  BenchmarkRunSchema,
  type BenchmarkAttempt,
  type BenchmarkRun,
  type BenchmarkTrial,
  type ParticipantMetrics,
  type StageMetrics,
  type VerificationResult,
} from "./benchmark.ts";
import type { BenchmarkLedger } from "./benchmark-ledger.ts";
import { aggregateParticipantMetrics, countCompletedInvocations } from "./metrics.ts";
import type {
  BenchmarkParticipant,
  EnvironmentProbePort,
  EvaluationPort,
  VerificationPort,
  WorktreePort,
} from "./ports.ts";
import { buildTrialSchedule, resolveRepetitionCount } from "./schedule.ts";

export const BenchmarkRequestSchema = z.object({
  task: z.string().trim().min(1),
  repoPath: z.string().min(1),
  baseRef: z.string().min(1),
  acceptanceCommands: z.array(z.string().min(1)).min(1),
  mode: BenchmarkModeSchema,
  repetitionOverride: z.number().int().positive().nullable(),
  baseline: BenchmarkBaselineSchema,
  orderSeed: z.number().int().min(0),
  approved: z.boolean(),
  keepWorktrees: z.boolean(),
});
export type BenchmarkRequest = z.infer<typeof BenchmarkRequestSchema>;

type BenchmarkCoordinatorDependencies = {
  ledger: BenchmarkLedger;
  worktrees: WorktreePort;
  autoParticipant: BenchmarkParticipant;
  normalParticipant: BenchmarkParticipant;
  verifier: VerificationPort;
  evaluator: EvaluationPort;
  environment: EnvironmentProbePort;
  clock?: () => string;
  now?: () => number;
  createOwnerToken?: () => string;
  createAttemptId?: () => string;
  leaseDurationMs?: number;
  heartbeatIntervalMs?: number;
};

export class BenchmarkCoordinator {
  readonly #dependencies: BenchmarkCoordinatorDependencies;
  readonly #clock: () => string;
  readonly #now: () => number;
  readonly #createOwnerToken: () => string;
  readonly #createAttemptId: () => string;
  readonly #leaseDurationMs: number;
  readonly #heartbeatIntervalMs: number;

  constructor(dependencies: BenchmarkCoordinatorDependencies) {
    this.#dependencies = dependencies;
    this.#clock = dependencies.clock ?? (() => new Date().toISOString());
    this.#now = dependencies.now ?? (() => Date.now());
    this.#createOwnerToken = dependencies.createOwnerToken ?? (() => crypto.randomUUID());
    this.#createAttemptId = dependencies.createAttemptId ?? (() => crypto.randomUUID());
    this.#leaseDurationMs = dependencies.leaseDurationMs ?? 5 * 60_000;
    this.#heartbeatIntervalMs = dependencies.heartbeatIntervalMs ?? 60_000;
  }

  async create(input: BenchmarkRequest): Promise<BenchmarkRun> {
    const value = BenchmarkRequestSchema.parse(input);
    const [baseCommit, environment] = await Promise.all([
      this.#dependencies.worktrees.resolveCleanBase(value.repoPath, value.baseRef),
      this.#dependencies.environment.probe(),
    ]);
    const repetitionCount = resolveRepetitionCount(value.mode, value.repetitionOverride);
    const created = this.#dependencies.ledger.createBenchmark(
      BenchmarkCreateSchema.parse({
        task: value.task,
        repoPath: value.repoPath,
        baseCommit,
        mode: value.mode,
        repetitionCount,
        orderSeed: value.orderSeed,
        ...environment,
        baseline: value.baseline,
        acceptanceCommands: value.acceptanceCommands,
        keepWorktrees: value.keepWorktrees,
      }),
      buildTrialSchedule(repetitionCount, value.orderSeed),
    );
    if (!value.approved) return created;
    this.#dependencies.ledger.approveBenchmark(created.id);
    return this.resume(created.id);
  }

  async approve(id: string): Promise<BenchmarkRun> {
    this.#dependencies.ledger.approveBenchmark(id);
    return this.resume(id);
  }

  async resume(id: string): Promise<BenchmarkRun> {
    const initial = this.#requireBenchmark(id);
    if (initial.status === "completed" || initial.status === "completed_with_invalid_trials") return initial;
    if (initial.status === "awaiting_approval") {
      throw new Error(`Benchmark ${id} requires explicit approval before candidate writes.`);
    }
    const ownerToken = this.#createOwnerToken();
    if (!this.#dependencies.ledger.claimBenchmark(id, ownerToken, this.#leaseExpiry())) {
      throw new Error(`Benchmark ${id} is already active.`);
    }
    const controller = new AbortController();
    const heartbeat = setInterval(() => {
      if (!this.#dependencies.ledger.renewBenchmarkClaim(id, ownerToken, this.#leaseExpiry())) controller.abort();
    }, this.#heartbeatIntervalMs);
    try {
      for (const trial of this.#dependencies.ledger
        .listTrials(id)
        .sort((left, right) => left.orderIndex - right.orderIndex)) {
        if (trial.status === "scheduled" || trial.status === "interrupted")
          await this.#runParticipant(initial, trial, ownerToken, controller.signal);
      }
      for (const trial of this.#dependencies.ledger
        .listTrials(id)
        .filter((item) => item.status === "ready_for_evaluation")
        .sort((left, right) => left.orderIndex - right.orderIndex)) {
        const peerVariant = trial.variant === "auto" ? "normal" : "auto";
        const peer = this.#dependencies.ledger
          .listTrials(id)
          .find((item) => item.repetition === trial.repetition && item.variant === peerVariant);
        if (peer === undefined || peer.status === "invalid") {
          const reason =
            peer === undefined
              ? `Paired evaluation skipped because repetition ${trial.repetition} has no ${peerVariant} trial.`
              : `Paired evaluation skipped because paired trial ${peer.id} is invalid.`;
          this.#invalidateReadyTrial(trial, ownerToken, reason);
          continue;
        }
        await this.#evaluateTrial(initial, trial, ownerToken, controller.signal);
      }
      const trials = this.#dependencies.ledger.listTrials(id);
      const status = trials.some((trial) => trial.status === "invalid") ? "completed_with_invalid_trials" : "completed";
      if (!this.#dependencies.ledger.finishBenchmark(id, ownerToken, status))
        throw new Error(`Benchmark ownership lost: ${id}`);
      return this.#requireBenchmark(id);
    } finally {
      clearInterval(heartbeat);
      this.#dependencies.ledger.releaseBenchmark(id, ownerToken);
    }
  }

  async #runParticipant(
    run: BenchmarkRun,
    trial: BenchmarkTrial,
    ownerToken: string,
    signal: AbortSignal,
  ): Promise<void> {
    const startedAt = this.#clock();
    const attemptId = this.#createAttemptId();
    if (!this.#dependencies.ledger.startTrial(trial.id, ownerToken, attemptId, startedAt))
      throw new Error(`Trial ownership lost: ${trial.id}`);
    let worktreePath: string | null = null;
    const eventPayloads: string[] = [];
    const totalStartedMs = this.#now();
    let worktreeSetupMs = 0;
    let participantStartedAt: string | null = null;
    let participantStartedMs: number | null = null;
    let participantExecutionMs = 0;
    let participantMetrics: ParticipantMetrics | null = null;
    let stageMetrics: StageMetrics[] = [];
    let verification: VerificationResult | null = null;
    let diffPatch = "";
    let autoRunId: string | null = null;
    let persistedAttempt: BenchmarkAttempt | null = null;
    try {
      const setupStartedMs = this.#now();
      const worktree = await this.#dependencies.worktrees.create(run.repoPath, run.baseCommit, trial.id).finally(() => {
        worktreeSetupMs = this.#now() - setupStartedMs;
      });
      worktreePath = worktree.path;
      const participant =
        trial.variant === "auto" ? this.#dependencies.autoParticipant : this.#dependencies.normalParticipant;
      participantStartedAt = this.#clock();
      const checkpoint = BenchmarkAttemptSchema.parse({
        id: attemptId,
        worktreePath,
        status: "running",
        startedAt,
        participantStartedAt,
        completedAt: null,
        error: null,
        participantMetrics: null,
        verification: null,
        diffPatch: "",
        worktreeSetupMs,
        worktreeCleanupMs: 0,
        totalWallMs: this.#now() - totalStartedMs,
        stageMetrics: [],
      });
      if (!this.#dependencies.ledger.updateAttempt({ trialId: trial.id, ownerToken, attempt: checkpoint }))
        throw new Error(`Trial ownership lost: ${trial.id}`);
      participantStartedMs = this.#now();
      const result = await participant
        .run(
          { task: run.task, worktreePath, baseCommit: run.baseCommit, trialId: trial.id, baseline: run.baseline },
          (event) => {
            if (event.type === "auto.run.started")
              autoRunId = AutoRunStartedPayloadSchema.parse(JSON.parse(event.payload)).autoRunId;
            eventPayloads.push(event.payload);
            if (
              !this.#dependencies.ledger.appendTrialEvent({
                benchmarkId: run.id,
                trialId: trial.id,
                ownerToken,
                type: event.type,
                payload: event.payload,
              })
            )
              throw new Error(`Trial ownership lost: ${trial.id}`);
          },
          signal,
        )
        .finally(() => {
          participantExecutionMs = this.#now() - (participantStartedMs ?? this.#now());
        });
      autoRunId = result.autoRunId;
      stageMetrics = result.stageMetrics;
      participantMetrics = aggregateParticipantMetrics(eventPayloads, result.invocationCount, participantExecutionMs);
      verification = await this.#dependencies.verifier.verify(worktreePath, run.acceptanceCommands, signal);
      diffPatch = await this.#dependencies.worktrees.capturePatch(worktreePath);
      const completedAt = this.#clock();
      persistedAttempt = BenchmarkAttemptSchema.parse({
        id: attemptId,
        worktreePath: run.keepWorktrees ? worktreePath : null,
        status: "completed",
        startedAt,
        participantStartedAt,
        completedAt,
        error: null,
        participantMetrics,
        verification,
        diffPatch,
        worktreeSetupMs,
        worktreeCleanupMs: 0,
        totalWallMs: this.#now() - totalStartedMs,
        stageMetrics,
      });
      if (
        !this.#dependencies.ledger.finishParticipant({
          trialId: trial.id,
          ownerToken,
          autoRunId,
          attempt: persistedAttempt,
          participantMetrics,
          verification,
          diffPatch,
          completedAt,
        })
      )
        throw new Error(`Trial ownership lost: ${trial.id}`);
    } catch (error) {
      let message = error instanceof Error ? error.message : "Benchmark participant failed.";
      if (participantMetrics === null && participantStartedMs !== null) {
        participantMetrics = aggregateParticipantMetrics(
          eventPayloads,
          countCompletedInvocations(eventPayloads),
          participantExecutionMs,
        );
      }
      if (worktreePath !== null && diffPatch.length === 0) {
        try {
          diffPatch = await this.#dependencies.worktrees.capturePatch(worktreePath);
        } catch (patchError) {
          const detail = patchError instanceof Error ? patchError.message : "unclassified patch capture error";
          message = `${message} Patch capture failed: ${detail}`;
        }
      }
      const completedAt = this.#clock();
      persistedAttempt = BenchmarkAttemptSchema.parse({
        id: attemptId,
        worktreePath: run.keepWorktrees ? worktreePath : null,
        status: "invalid",
        startedAt,
        participantStartedAt,
        completedAt,
        error: message,
        participantMetrics,
        verification,
        diffPatch,
        worktreeSetupMs,
        worktreeCleanupMs: 0,
        totalWallMs: this.#now() - totalStartedMs,
        stageMetrics,
      });
      if (
        !this.#dependencies.ledger.invalidateTrial({
          trialId: trial.id,
          ownerToken,
          attempt: persistedAttempt,
          error: message,
          completedAt,
        })
      )
        throw new Error(`Trial ownership lost: ${trial.id}`);
    } finally {
      if (worktreePath !== null && !run.keepWorktrees) {
        const cleanupStartedMs = this.#now();
        let cleanupError: string | null = null;
        try {
          await this.#dependencies.worktrees.remove(run.repoPath, worktreePath);
        } catch (error) {
          cleanupError = error instanceof Error ? error.message : "Benchmark worktree cleanup failed.";
        }
        if (persistedAttempt !== null) {
          const completedAt = this.#clock();
          const updatedAttempt = BenchmarkAttemptSchema.parse({
            ...persistedAttempt,
            worktreePath: cleanupError === null ? persistedAttempt.worktreePath : worktreePath,
            status: cleanupError === null ? persistedAttempt.status : "invalid",
            completedAt,
            error:
              cleanupError === null
                ? persistedAttempt.error
                : `${persistedAttempt.error === null ? "" : `${persistedAttempt.error} `}Worktree cleanup failed: ${cleanupError}`,
            worktreeCleanupMs: this.#now() - cleanupStartedMs,
            totalWallMs: this.#now() - totalStartedMs,
          });
          if (cleanupError === null) {
            if (!this.#dependencies.ledger.updateAttempt({ trialId: trial.id, ownerToken, attempt: updatedAttempt }))
              throw new Error(`Trial ownership lost: ${trial.id}`);
          } else {
            const message = updatedAttempt.error ?? "Benchmark worktree cleanup failed.";
            if (
              !this.#dependencies.ledger.invalidateTrial({
                trialId: trial.id,
                ownerToken,
                attempt: updatedAttempt,
                error: message,
                completedAt,
              })
            )
              throw new Error(`Trial ownership lost: ${trial.id}`);
          }
        }
      }
    }
  }

  async #evaluateTrial(
    run: BenchmarkRun,
    trial: BenchmarkTrial,
    ownerToken: string,
    signal: AbortSignal,
  ): Promise<void> {
    if (trial.verification === null || trial.participantMetrics === null)
      throw new Error(`Trial has no evidence: ${trial.id}`);
    try {
      const startedMs = this.#now();
      const eventPayloads: string[] = [];
      const quality = await this.#dependencies.evaluator.evaluate(
        { task: run.task, verification: trial.verification, diffPatch: trial.diffPatch },
        (event) => {
          eventPayloads.push(event.payload);
          if (
            !this.#dependencies.ledger.appendTrialEvent({
              benchmarkId: run.id,
              trialId: trial.id,
              ownerToken,
              type: `evaluator.${event.type}`,
              payload: event.payload,
            })
          )
            throw new Error(`Trial ownership lost: ${trial.id}`);
        },
        signal,
      );
      const evaluatorMetrics = aggregateParticipantMetrics(eventPayloads, 1, this.#now() - startedMs);
      if (
        !this.#dependencies.ledger.completeEvaluation({
          trialId: trial.id,
          ownerToken,
          quality,
          evaluatorMetrics,
          completedAt: this.#clock(),
        })
      )
        throw new Error(`Trial ownership lost: ${trial.id}`);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Benchmark evaluation failed.";
      this.#invalidateReadyTrial(trial, ownerToken, message);
    }
  }

  #invalidateReadyTrial(trial: BenchmarkTrial, ownerToken: string, error: string): void {
    const completedAt = this.#clock();
    const previous = trial.attempts.at(-1);
    const attempt = BenchmarkAttemptSchema.parse({
      id: previous?.id ?? this.#createAttemptId(),
      worktreePath: previous?.worktreePath ?? null,
      status: "invalid",
      startedAt: previous?.startedAt ?? completedAt,
      participantStartedAt: previous?.participantStartedAt ?? null,
      completedAt,
      error,
      participantMetrics: trial.participantMetrics,
      verification: trial.verification,
      diffPatch: trial.diffPatch,
      worktreeSetupMs: previous?.worktreeSetupMs ?? 0,
      worktreeCleanupMs: previous?.worktreeCleanupMs ?? 0,
      totalWallMs: previous?.totalWallMs ?? 0,
      stageMetrics: previous?.stageMetrics ?? [],
    });
    if (
      !this.#dependencies.ledger.invalidateTrial({
        trialId: trial.id,
        ownerToken,
        attempt,
        error,
        completedAt,
      })
    )
      throw new Error(`Trial ownership lost: ${trial.id}`);
  }

  #requireBenchmark(id: string): BenchmarkRun {
    const benchmark = this.#dependencies.ledger.getBenchmark(id);
    if (benchmark === null) throw new Error(`Benchmark not found: ${id}`);
    return BenchmarkRunSchema.parse(benchmark);
  }
  #leaseExpiry(): string {
    return new Date(this.#now() + this.#leaseDurationMs).toISOString();
  }
}
