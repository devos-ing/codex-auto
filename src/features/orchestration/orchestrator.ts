import { z } from "zod";
import type { RunLedger } from "../runs/run-ledger.ts";
import { ContextPacketSchema, RunSchema, type ContextPacket, type Run } from "../runs/run.ts";
import { TaskClassificationSchema, type TaskClassification } from "../routing/classification.ts";
import {
  StagePlanSchema,
  classifierStage,
  escalationStage,
  planRoute,
  type StageKind,
  type StagePlan,
} from "../routing/route-policy.ts";

export const ClassificationRequestSchema = z.object({
  runId: z.string().min(1),
  task: z.string().min(1),
  repoPath: z.string().min(1),
});

export const StageExecutionRequestSchema = z.object({
  runId: z.string().min(1),
  task: z.string().min(1),
  repoPath: z.string().min(1),
  stage: StagePlanSchema,
  classification: TaskClassificationSchema,
  priorPackets: z.array(ContextPacketSchema),
});

export type ClassificationRequest = z.infer<typeof ClassificationRequestSchema>;
export type StageExecutionRequest = z.infer<typeof StageExecutionRequestSchema>;

export type StageExecutor = {
  classify(request: ClassificationRequest, signal?: AbortSignal): Promise<TaskClassification>;
  execute(request: StageExecutionRequest, signal?: AbortSignal): Promise<ContextPacket>;
};

function requiresRevision(packet: ContextPacket): boolean {
  return packet.reviewFindings?.some((finding) => finding.priority !== "P3") ?? false;
}

function precedingImplementationIndex(stages: readonly StagePlan[], reviewIndex: number): number {
  for (let index = reviewIndex - 1; index >= 0; index -= 1) {
    if (stages[index]?.kind === "implement") return index;
  }
  throw new Error(`Review stage ${reviewIndex} has no preceding implementation stage.`);
}

type OrchestratorOptions = {
  clock?: () => string;
  createOwnerToken?: () => string;
  leaseDurationMs?: number;
  heartbeatIntervalMs?: number;
};

export class Orchestrator {
  readonly #ledger: RunLedger;
  readonly #executor: StageExecutor;
  readonly #clock: () => string;
  readonly #createOwnerToken: () => string;
  readonly #leaseDurationMs: number;
  readonly #heartbeatIntervalMs: number;

  constructor(ledger: RunLedger, executor: StageExecutor, options: OrchestratorOptions = {}) {
    this.#ledger = ledger;
    this.#executor = executor;
    this.#clock = options.clock ?? (() => new Date().toISOString());
    this.#createOwnerToken = options.createOwnerToken ?? (() => crypto.randomUUID());
    this.#leaseDurationMs = options.leaseDurationMs ?? 5 * 60_000;
    this.#heartbeatIntervalMs = options.heartbeatIntervalMs ?? 60_000;
  }

  async process(runId: string, signal?: AbortSignal): Promise<Run> {
    const initial = this.#requireRun(runId);
    if (initial.status === "completed" || initial.status === "dry_run" || initial.status === "awaiting_approval") {
      return initial;
    }
    const ownerToken = this.#createOwnerToken();
    const leaseExpiresAt = this.#nextLeaseExpiry();
    if (!this.#ledger.claimRun(runId, ownerToken, leaseExpiresAt)) {
      throw new Error(`Run ${runId} is already active.`);
    }

    const controller = new AbortController();
    const abortFromCaller = () => controller.abort();
    signal?.addEventListener("abort", abortFromCaller, { once: true });
    if (signal?.aborted) controller.abort();
    const heartbeat = setInterval(() => {
      if (!this.#ledger.renewClaim(runId, ownerToken, this.#nextLeaseExpiry())) {
        controller.abort();
      }
    }, this.#heartbeatIntervalMs);

    try {
      let run = this.#requireRun(runId);
      this.#updateOwnedProgress(runId, ownerToken, "running", run.currentStageIndex, run.latestPacket);

      if (run.classification === null || run.route === null) {
        const classification = await this.#classify(run, ownerToken, controller.signal);
        if (
          !this.#ledger.saveOwnedClassificationAndRoute(runId, ownerToken, classification, planRoute(classification))
        ) {
          throw new Error(`Run ownership lost: ${runId}`);
        }
        run = this.#requireRun(runId);
      }

      const classification = TaskClassificationSchema.parse(run.classification);
      const route = run.route;
      if (route === null) throw new Error(`Run ${runId} has no route.`);

      let stageIndex = run.currentStageIndex;
      while (stageIndex < route.stages.length) {
        const current = StagePlanSchema.parse(route.stages[stageIndex]);
        run = this.#requireRun(runId);
        if (current.kind === "implement" && !run.implementationApproved) {
          this.#updateOwnedProgress(runId, ownerToken, "awaiting_approval", stageIndex, run.latestPacket);
          return this.#requireRun(runId);
        }

        const result = await this.#executeStage(run, current, classification, ownerToken, controller.signal);
        if (result.outcome === "needs_decision") {
          this.#updateOwnedProgress(runId, ownerToken, "needs_decision", stageIndex, result.packet);
          return this.#requireRun(runId);
        }

        if (current.kind === "review" && requiresRevision(result.packet)) {
          stageIndex = precedingImplementationIndex(route.stages, stageIndex);
          this.#updateOwnedProgress(runId, ownerToken, "running", stageIndex, result.packet);
          continue;
        }

        stageIndex += 1;
        this.#updateOwnedProgress(runId, ownerToken, "running", stageIndex, result.packet);
      }

      const latest = this.#requireRun(runId);
      this.#updateOwnedProgress(runId, ownerToken, "completed", stageIndex, latest.latestPacket);
      return this.#requireRun(runId);
    } finally {
      clearInterval(heartbeat);
      signal?.removeEventListener("abort", abortFromCaller);
      this.#ledger.releaseRun(runId, ownerToken);
    }
  }

  async #classify(run: Run, ownerToken: string, signal: AbortSignal): Promise<TaskClassification> {
    const request = ClassificationRequestSchema.parse({
      runId: run.id,
      task: run.task,
      repoPath: run.repoPath,
    });
    const attemptId = this.#ledger.beginStage({
      runId: run.id,
      ownerToken,
      ordinal: this.#ledger.listStageAttempts(run.id).length,
      plan: classifierStage(),
      input: JSON.stringify(request),
    });
    try {
      const classification = TaskClassificationSchema.parse(await this.#executor.classify(request, signal));
      if (!this.#ledger.completeClassificationStage(attemptId, ownerToken, classification)) {
        throw new Error(`Run ownership lost: ${run.id}`);
      }
      return classification;
    } catch {
      if (this.#ledger.failStage(attemptId, ownerToken, "Classification execution failed.")) {
        this.#ledger.updateOwnedProgress(run.id, ownerToken, "failed", run.currentStageIndex, run.latestPacket);
      }
      throw new Error(`Classification failed for run ${run.id}.`);
    }
  }

  async #executeStage(
    run: Run,
    stage: StagePlan,
    classification: TaskClassification,
    ownerToken: string,
    signal: AbortSignal,
  ): Promise<{ outcome: "completed"; packet: ContextPacket } | { outcome: "needs_decision"; packet: ContextPacket }> {
    const first = await this.#runAttempt(run, stage, classification, ownerToken, signal);
    if (first.outcome === "completed") return { outcome: "completed", packet: first };

    const resolution = await this.#runAttempt(run, escalationStage(), classification, ownerToken, signal);
    if (resolution.outcome === "escalate") {
      return { outcome: "needs_decision", packet: resolution };
    }

    const resumed = await this.#runAttempt(run, stage, classification, ownerToken, signal);
    return resumed.outcome === "completed"
      ? { outcome: "completed", packet: resumed }
      : { outcome: "needs_decision", packet: resumed };
  }

  async #runAttempt(
    run: Run,
    stage: StagePlan,
    classification: TaskClassification,
    ownerToken: string,
    signal: AbortSignal,
  ): Promise<ContextPacket> {
    const latestPacketByStage = new Map<StageKind, ContextPacket>();
    for (const attempt of this.#ledger.listStageAttempts(run.id)) {
      if (attempt.output !== null) latestPacketByStage.set(attempt.kind, attempt.output);
    }
    const priorPackets = [...latestPacketByStage.values()];
    const request = StageExecutionRequestSchema.parse({
      runId: run.id,
      task: run.task,
      repoPath: run.repoPath,
      stage,
      classification,
      priorPackets,
    });
    const ordinal = this.#ledger.listStageAttempts(run.id).length;
    const attemptId = this.#ledger.beginStage({
      runId: run.id,
      ownerToken,
      ordinal,
      plan: stage,
      input: JSON.stringify(request),
    });
    try {
      const packet = ContextPacketSchema.parse(await this.#executor.execute(request, signal));
      if (!this.#ledger.completeStage(attemptId, ownerToken, packet)) {
        throw new Error(`Run ownership lost: ${run.id}`);
      }
      return packet;
    } catch {
      if (this.#ledger.failStage(attemptId, ownerToken, "Stage execution failed.")) {
        this.#ledger.updateOwnedProgress(run.id, ownerToken, "failed", run.currentStageIndex, run.latestPacket);
      }
      throw new Error(`Stage ${stage.kind} failed for run ${run.id}.`);
    }
  }

  #requireRun(id: string): Run {
    const run = this.#ledger.getRun(id);
    if (run === null) throw new Error(`Run not found: ${id}`);
    return RunSchema.parse(run);
  }

  #nextLeaseExpiry(): string {
    return new Date(Date.parse(this.#clock()) + this.#leaseDurationMs).toISOString();
  }

  #updateOwnedProgress(
    runId: string,
    ownerToken: string,
    status: Run["status"],
    currentStageIndex: number,
    latestPacket: ContextPacket | null,
  ): void {
    if (!this.#ledger.updateOwnedProgress(runId, ownerToken, status, currentStageIndex, latestPacket)) {
      throw new Error(`Run ownership lost: ${runId}`);
    }
  }
}
