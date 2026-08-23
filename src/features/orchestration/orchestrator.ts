import { z } from "zod";
import { createPlanReference, samePlanReference, type PlanReference } from "../context/approved-plan.ts";
import {
  assemblePlanInputContext,
  assembleStageContext,
  validateStageResultAgainstPlan,
  type AssembledStageContext,
} from "../context/context-assembler.ts";
import {
  ContextAssembledEventPayloadSchema,
  ContextAssemblyMetricsSchema,
  ContextFailureEventPayloadSchema,
  StageAttemptInputRecordSchema,
  StageContextSchema,
  type StageContext,
} from "../context/stage-context.ts";
import type { RunLedger } from "../runs/run-ledger.ts";
import {
  ContextPacketSchema,
  EscalationResolutionContextPacketSchema,
  EscalationResolutionStageResultSchema,
  ImplementationContextPacketSchema,
  ImplementationStageResultSchema,
  PlanContextPacketSchema,
  PrePlanContextPacketSchema,
  ReviewContextPacketSchema,
  ReviewStageResultSchema,
  RunSchema,
  type ContextPacket,
  type Escalation,
  type Run,
  type StageAttempt,
} from "../runs/run.ts";
import { TaskClassificationSchema, type TaskClassification } from "../routing/classification.ts";
import {
  StagePlanSchema,
  classifierStage,
  escalationStage,
  planRoute,
  type StageKind,
  type StagePlan,
} from "../routing/route-policy.ts";

export const ClassificationRequestSchema = z
  .object({
    runId: z.string().min(1),
    task: z.string().min(1),
    repoPath: z.string().min(1),
  })
  .strict();

export const StageExecutionRequestSchema = z
  .object({
    runId: z.string().min(1),
    task: z.string().min(1),
    repoPath: z.string().min(1),
    stage: StagePlanSchema,
    classification: TaskClassificationSchema,
    stageContext: StageContextSchema.nullable(),
  })
  .strict()
  .superRefine((request, context) => {
    const required = ["plan", "implement", "review", "resolve_escalation"].includes(request.stage.kind);
    if (required && request.stageContext?.targetStage !== request.stage.kind) {
      context.addIssue({
        code: "custom",
        path: ["stageContext"],
        message: `Stage context must target ${request.stage.kind}.`,
      });
    }
    if (!required && request.stageContext !== null) {
      context.addIssue({
        code: "custom",
        path: ["stageContext"],
        message: `${request.stage.kind} does not accept stage context.`,
      });
    }
  });

export type ClassificationRequest = z.infer<typeof ClassificationRequestSchema>;
export type StageExecutionRequest = z.infer<typeof StageExecutionRequestSchema>;

export function stageMethodologyInstruction(request: StageExecutionRequest): string {
  const instructions = [
    request.stage.skill === null
      ? "No methodology skill is selected for this stage."
      : `Use the $${request.stage.skill} skill for this stage. Auto owns routing; the skill owns methodology.`,
  ];
  if (request.stage.kind === "plan") {
    instructions.push(
      "Planning is output-only, and the read-only sandbox is expected. Synthesize the Proposed Plan and return it in the required Context Packet.",
      "Auto owns plan persistence and approval. Do not publish specifications or issues or modify workspace files. Do not request issue-tracker integration or pause for user confirmation.",
      "Do not escalate solely because workspace writes, issue publication, issue-tracker access, or immediate user confirmation are unavailable. Escalate only when repository evidence requires a decision about the proposed contract.",
    );
  }
  if (request.stage.kind === "review") {
    instructions.push(
      "Report every review finding with a stable ID, priority P0, P1, P2, or P3, a nullable approved plan step ID, a concise summary, concrete evidence, and the required change. Return an empty reviewFindings array when the review is clean.",
      "P0, P1, and P2 require another implementation pass. P3 is advisory and does not block completion.",
    );
  }
  if (request.stage.kind === "implement") {
    instructions.push(
      "Implementation output must report cumulative completedStepIds including every step completed by prior implementation attempts, changed artifacts, and verification evidence.",
    );
    if (request.stageContext?.targetStage === "implement" && request.stageContext.unresolvedFindings.length > 0) {
      instructions.push(
        "This is a revision implementation pass. Resolve every blocking review finding in Incremental Context and provide verification evidence.",
      );
    }
  }
  return instructions.join("\n");
}

export type StageExecutor = {
  classify(request: ClassificationRequest, signal?: AbortSignal): Promise<TaskClassification>;
  execute(request: StageExecutionRequest, signal?: AbortSignal): Promise<ContextPacket>;
};

type StageOutcome =
  { outcome: "completed"; packet: ContextPacket } | { outcome: "needs_decision"; packet: ContextPacket | null };

type AttemptOutcome = { outcome: "packet"; packet: ContextPacket } | { outcome: "needs_decision"; packet: null };

type PreparedAttempt = {
  stageContext: StageContext | null;
  inputRecord: z.infer<typeof StageAttemptInputRecordSchema>;
};

const emptyContextMetrics = ContextAssemblyMetricsSchema.parse({
  serializedBytes: 0,
  sourcePacketCount: 0,
  includedSections: [],
});

function requiresRevision(packet: ContextPacket): boolean {
  return packet.reviewFindings?.some((finding) => finding.priority !== "P3") ?? false;
}

function precedingImplementationIndex(stages: readonly StagePlan[], reviewIndex: number): number {
  for (let index = reviewIndex - 1; index >= 0; index -= 1) {
    if (stages[index]?.kind === "implement") return index;
  }
  throw new Error(`Review stage ${reviewIndex} has no preceding implementation stage.`);
}

function packetSchemaFor(stage: StageKind): z.ZodType<ContextPacket> {
  switch (stage) {
    case "plan":
      return PlanContextPacketSchema;
    case "implement":
      return ImplementationContextPacketSchema;
    case "review":
      return ReviewContextPacketSchema;
    case "resolve_escalation":
      return EscalationResolutionContextPacketSchema;
    default:
      return ContextPacketSchema;
  }
}

export function stageModelOutputSchema(stage: StageKind): z.ZodType<ContextPacket> {
  switch (stage) {
    case "classify":
    case "grill":
    case "investigate":
    case "architecture":
      return PrePlanContextPacketSchema;
    case "plan":
      return PlanContextPacketSchema;
    case "implement":
      return ImplementationStageResultSchema;
    case "review":
      return ReviewStageResultSchema;
    case "resolve_escalation":
      return EscalationResolutionStageResultSchema;
  }
}

function authoritativePlanReference(request: StageExecutionRequest): PlanReference {
  if (request.stageContext === null || request.stageContext.targetStage === "plan") {
    throw new Error(`Stage ${request.stage.kind} has no authoritative plan reference.`);
  }
  return request.stageContext.planReference;
}

export function completeStageOutput(request: StageExecutionRequest, packet: ContextPacket): ContextPacket {
  const modelOutput = stageModelOutputSchema(request.stage.kind).parse(packet);
  switch (request.stage.kind) {
    case "implement":
      return ImplementationContextPacketSchema.parse({
        ...modelOutput,
        planReference: authoritativePlanReference(request),
      });
    case "review":
      return ReviewContextPacketSchema.parse({
        ...modelOutput,
        planReference: authoritativePlanReference(request),
      });
    case "resolve_escalation":
      return EscalationResolutionContextPacketSchema.parse({
        ...modelOutput,
        planReference: authoritativePlanReference(request),
      });
    default:
      return modelOutput;
  }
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
    if (!this.#ledger.claimRun(runId, ownerToken, this.#nextLeaseExpiry())) {
      throw new Error(`Run ${runId} is already active.`);
    }

    const controller = new AbortController();
    const abortFromCaller = () => controller.abort();
    signal?.addEventListener("abort", abortFromCaller, { once: true });
    if (signal?.aborted) controller.abort();
    const heartbeat = setInterval(() => {
      if (!this.#ledger.renewClaim(runId, ownerToken, this.#nextLeaseExpiry())) controller.abort();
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
          this.#updateOwnedProgress(runId, ownerToken, "needs_decision", stageIndex, result.packet ?? run.latestPacket);
          return this.#requireRun(runId);
        }

        if (current.kind === "plan" && run.autoApprove) {
          const planned = PlanContextPacketSchema.parse(result.packet);
          const nextStageIndex = stageIndex + 1;
          if (
            !this.#ledger.pinOwnedApprovedPlan(run.id, ownerToken, planned.proposedPlan, nextStageIndex, result.packet)
          ) {
            throw new Error(`Run ownership lost or approved plan changed: ${run.id}`);
          }
          stageIndex = nextStageIndex;
          continue;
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
    const inputRecord = StageAttemptInputRecordSchema.parse({
      targetStage: "classify",
      planReference: null,
      context: emptyContextMetrics,
    });
    const attemptId = this.#ledger.beginStage({
      runId: run.id,
      ownerToken,
      ordinal: this.#ledger.listStageAttempts(run.id).length,
      plan: classifierStage(),
      input: JSON.stringify(inputRecord),
    });
    this.#appendContextAssembled(run.id, inputRecord);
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
  ): Promise<StageOutcome> {
    const first = await this.#runAttempt(run, stage, classification, ownerToken, signal, null);
    if (first.outcome === "needs_decision") return first;
    if (first.packet.outcome === "completed") return { outcome: "completed", packet: first.packet };

    if (run.approvedPlan === null || run.approvedPlanReference === null) {
      return { outcome: "needs_decision", packet: first.packet };
    }

    const resolution = await this.#runAttempt(
      run,
      escalationStage(),
      classification,
      ownerToken,
      signal,
      first.packet.escalation,
    );
    if (resolution.outcome === "needs_decision") return resolution;
    if (resolution.packet.outcome === "escalate") {
      return { outcome: "needs_decision", packet: resolution.packet };
    }

    const resumed = await this.#runAttempt(run, stage, classification, ownerToken, signal, null);
    if (resumed.outcome === "needs_decision") return resumed;
    return resumed.packet.outcome === "completed"
      ? { outcome: "completed", packet: resumed.packet }
      : { outcome: "needs_decision", packet: resumed.packet };
  }

  async #runAttempt(
    run: Run,
    stage: StagePlan,
    classification: TaskClassification,
    ownerToken: string,
    signal: AbortSignal,
    escalation: Escalation | null,
  ): Promise<AttemptOutcome> {
    const attempts = this.#ledger.listStageAttempts(run.id);
    const prepared = this.#prepareAttempt(run, stage, attempts, escalation);
    if (prepared === null) return { outcome: "needs_decision", packet: null };

    const request = StageExecutionRequestSchema.parse({
      runId: run.id,
      task: run.task,
      repoPath: run.repoPath,
      stage,
      classification,
      stageContext: prepared.stageContext,
    });
    const attemptId = this.#ledger.beginStage({
      runId: run.id,
      ownerToken,
      ordinal: attempts.length,
      plan: stage,
      input: JSON.stringify(prepared.inputRecord),
    });
    this.#appendContextAssembled(run.id, prepared.inputRecord);

    let rawPacket: ContextPacket;
    try {
      rawPacket = await this.#executor.execute(request, signal);
    } catch {
      if (this.#ledger.failStage(attemptId, ownerToken, "Stage execution failed.")) {
        this.#ledger.updateOwnedProgress(run.id, ownerToken, "failed", run.currentStageIndex, run.latestPacket);
      }
      throw new Error(`Stage ${stage.kind} failed for run ${run.id}.`);
    }

    let packet: ContextPacket;
    try {
      packet = packetSchemaFor(stage.kind).parse(rawPacket);
      if (stage.kind === "implement" || stage.kind === "review" || stage.kind === "resolve_escalation") {
        if (run.approvedPlan === null || run.approvedPlanReference === null) {
          throw new Error("Approved plan was removed during stage execution.");
        }
        validateStageResultAgainstPlan({
          targetStage: stage.kind,
          approvedPlan: run.approvedPlan,
          planReference: run.approvedPlanReference,
          attempts,
          packet,
        });
      }
    } catch {
      const stableError = "Stage result is invalid structured output or incompatible with the pinned approved plan.";
      if (!this.#ledger.failStage(attemptId, ownerToken, stableError)) {
        throw new Error(`Run ownership lost: ${run.id}`);
      }
      const parsedRaw = ContextPacketSchema.safeParse(rawPacket);
      this.#appendContextFailure(
        run.id,
        "context.stale_result",
        stage.kind,
        stableError,
        run.approvedPlanReference,
        parsedRaw.success ? (parsedRaw.data.planReference ?? null) : null,
      );
      return { outcome: "needs_decision", packet: null };
    }

    if (!this.#ledger.completeStage(attemptId, ownerToken, packet)) {
      throw new Error(`Run ownership lost: ${run.id}`);
    }
    return { outcome: "packet", packet };
  }

  #prepareAttempt(
    run: Run,
    stage: StagePlan,
    attempts: StageAttempt[],
    escalation: Escalation | null,
  ): PreparedAttempt | null {
    if (stage.kind === "plan") return this.#preparedStructuredAttempt(stage.kind, assemblePlanInputContext(attempts));
    if (stage.kind !== "implement" && stage.kind !== "review" && stage.kind !== "resolve_escalation") {
      return {
        stageContext: null,
        inputRecord: StageAttemptInputRecordSchema.parse({
          targetStage: stage.kind,
          planReference: null,
          context: emptyContextMetrics,
        }),
      };
    }

    if (run.approvedPlan === null || run.approvedPlanReference === null) {
      this.#appendContextFailure(
        run.id,
        "context.approved_plan_missing",
        stage.kind,
        "Approved plan and reference are required before downstream execution.",
        null,
        run.approvedPlanReference,
      );
      return null;
    }
    const expected = createPlanReference(run.approvedPlan);
    if (!samePlanReference(expected, run.approvedPlanReference)) {
      this.#appendContextFailure(
        run.id,
        "context.plan_mismatch",
        stage.kind,
        "Stored approved plan does not match its pinned reference.",
        expected,
        run.approvedPlanReference,
      );
      return null;
    }

    const assembled = assembleStageContext({
      targetStage: stage.kind,
      approvedPlan: run.approvedPlan,
      planReference: run.approvedPlanReference,
      attempts,
      escalation,
    });
    return this.#preparedStructuredAttempt(stage.kind, assembled);
  }

  #preparedStructuredAttempt(stage: StageKind, assembled: AssembledStageContext): PreparedAttempt {
    const planReference = assembled.context.targetStage === "plan" ? null : assembled.context.planReference;
    return {
      stageContext: assembled.context,
      inputRecord: StageAttemptInputRecordSchema.parse({
        targetStage: stage,
        planReference,
        context: assembled.metrics,
      }),
    };
  }

  #appendContextAssembled(runId: string, inputRecord: z.infer<typeof StageAttemptInputRecordSchema>): void {
    this.#ledger.appendEvent({
      runId,
      type: "context.assembled",
      payload: JSON.stringify(
        ContextAssembledEventPayloadSchema.parse({
          plan_version: inputRecord.planReference?.version ?? null,
          plan_digest: inputRecord.planReference?.digest ?? null,
          serialized_bytes: inputRecord.context.serializedBytes,
          source_packet_count: inputRecord.context.sourcePacketCount,
          included_sections: inputRecord.context.includedSections,
          target_stage: inputRecord.targetStage,
        }),
      ),
    });
  }

  #appendContextFailure(
    runId: string,
    type: "context.approved_plan_missing" | "context.plan_mismatch" | "context.stale_result",
    targetStage: StageKind,
    reason: string,
    expectedPlanReference: PlanReference | null,
    actualPlanReference: PlanReference | null,
  ): void {
    this.#ledger.appendEvent({
      runId,
      type,
      payload: JSON.stringify(
        ContextFailureEventPayloadSchema.parse({
          targetStage,
          reason,
          expectedPlanReference,
          actualPlanReference,
        }),
      ),
    });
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
