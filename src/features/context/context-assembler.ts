import { z } from "zod";
import { ApprovedPlanSchema, createPlanReference, PlanReferenceSchema, samePlanReference } from "./approved-plan.ts";
import {
  ContextAssemblyMetricsSchema,
  type ContextAssemblyMetrics,
  type StageContext,
  ResolutionAdviceSchema,
  StageContextSchema,
} from "./stage-context.ts";
import {
  ContextPacketSchema,
  EscalationResolutionContextPacketSchema,
  EscalationSchema,
  ImplementationContextPacketSchema,
  ReviewContextPacketSchema,
  StageAttemptSchema,
  type ContextPacket,
  type StageAttempt,
} from "../runs/run.ts";

const DownstreamStageKindSchema = z.enum(["implement", "review", "resolve_escalation"]);

export const AssembleStageContextInputSchema = z
  .object({
    targetStage: DownstreamStageKindSchema,
    approvedPlan: ApprovedPlanSchema,
    planReference: PlanReferenceSchema,
    attempts: z.array(StageAttemptSchema),
    escalation: EscalationSchema.nullable(),
  })
  .strict();

export const StageResultValidationInputSchema = z
  .object({
    targetStage: DownstreamStageKindSchema,
    approvedPlan: ApprovedPlanSchema,
    planReference: PlanReferenceSchema,
    attempts: z.array(StageAttemptSchema),
    packet: ContextPacketSchema,
  })
  .strict();

export const AssembledStageContextSchema = z
  .object({
    context: StageContextSchema,
    metrics: ContextAssemblyMetricsSchema,
  })
  .strict();

const PlanInputAttemptsSchema = z.array(StageAttemptSchema);

export type AssembleStageContextInput = z.infer<typeof AssembleStageContextInputSchema>;
export type StageResultValidationInput = z.infer<typeof StageResultValidationInputSchema>;
export type AssembledStageContext = z.infer<typeof AssembledStageContextSchema>;

type CompletedOutputAttempt = StageAttempt & { output: ContextPacket };

function isCompletedOutputAttempt(attempt: StageAttempt): attempt is CompletedOutputAttempt {
  return attempt.status === "completed" && attempt.output !== null;
}

function latestCompletedOutput(attempts: StageAttempt[], kind: StageAttempt["kind"]): CompletedOutputAttempt | null {
  let latest: CompletedOutputAttempt | null = null;
  for (const attempt of attempts) {
    if (!isCompletedOutputAttempt(attempt) || attempt.kind !== kind) continue;
    if (latest === null || attempt.ordinal > latest.ordinal) latest = attempt;
  }
  return latest;
}

function resolutionTarget(attempts: StageAttempt[], resolution: CompletedOutputAttempt): CompletedOutputAttempt | null {
  let target: CompletedOutputAttempt | null = null;
  for (const attempt of attempts) {
    if (
      !isCompletedOutputAttempt(attempt) ||
      attempt.kind === "resolve_escalation" ||
      attempt.output.outcome !== "escalate" ||
      attempt.ordinal >= resolution.ordinal
    )
      continue;
    if (target === null || attempt.ordinal > target.ordinal) target = attempt;
  }
  return target;
}

function assertKnownStepId(stepIds: Set<string>, stepId: string): void {
  if (!stepIds.has(stepId)) throw new Error(`Packet references unrecognized approved plan step: ${stepId}`);
}

function assertPacketMatchesPlanReference(
  packet: ContextPacket,
  planReference: z.infer<typeof PlanReferenceSchema>,
): void {
  if (packet.planReference === undefined || !samePlanReference(packet.planReference, planReference)) {
    throw new Error("Packet plan reference does not match the pinned plan reference.");
  }
}

function assertCumulativeCompletedStepIds(completedStepIds: string[], priorCompletedStepIds: Set<string>): void {
  const currentStepIds = new Set(completedStepIds);
  for (const stepId of priorCompletedStepIds) {
    if (!currentStepIds.has(stepId)) {
      throw new Error(`Implementation result must include all previously completed plan steps: ${stepId}`);
    }
  }
}

function validateImplementationAttempts(
  attempts: StageAttempt[],
  stepIds: Set<string>,
  planReference: z.infer<typeof PlanReferenceSchema>,
): Set<string> {
  const priorCompletedStepIds = new Set<string>();
  const implementationAttempts = attempts
    .filter((attempt) => isCompletedOutputAttempt(attempt) && attempt.kind === "implement")
    .sort((left, right) => left.ordinal - right.ordinal);
  for (const attempt of implementationAttempts) {
    const packet = ImplementationContextPacketSchema.parse(attempt.output);
    assertPacketMatchesPlanReference(packet, planReference);
    assertCumulativeCompletedStepIds(packet.implementationResult.completedStepIds, priorCompletedStepIds);
    for (const stepId of packet.implementationResult.completedStepIds) {
      assertKnownStepId(stepIds, stepId);
      priorCompletedStepIds.add(stepId);
    }
  }
  return priorCompletedStepIds;
}

function validateStepReferences(
  attempts: StageAttempt[],
  stepIds: Set<string>,
  planReference: z.infer<typeof PlanReferenceSchema>,
): void {
  validateImplementationAttempts(attempts, stepIds, planReference);
  for (const attempt of attempts) {
    if (!isCompletedOutputAttempt(attempt)) continue;
    if (attempt.kind === "review") {
      const packet = ReviewContextPacketSchema.parse(attempt.output);
      assertPacketMatchesPlanReference(packet, planReference);
      for (const finding of packet.reviewFindings) {
        if (finding.planStepId !== null) assertKnownStepId(stepIds, finding.planStepId);
      }
    }
    if (attempt.kind === "resolve_escalation") {
      const packet = EscalationResolutionContextPacketSchema.parse(attempt.output);
      assertPacketMatchesPlanReference(packet, planReference);
    }
  }
}

function resolutionAdvice(
  attempts: StageAttempt[],
  targetStage: z.infer<typeof DownstreamStageKindSchema>,
): z.infer<typeof ResolutionAdviceSchema> | null {
  if (targetStage === "resolve_escalation") return null;
  const resolution = latestCompletedOutput(attempts, "resolve_escalation");
  if (resolution === null) return null;
  const target = resolutionTarget(attempts, resolution);
  if (target?.kind !== targetStage) return null;
  const consumed = attempts.some(
    (attempt) =>
      isCompletedOutputAttempt(attempt) && attempt.kind === targetStage && attempt.ordinal > resolution.ordinal,
  );
  if (consumed) return null;
  if (resolution.output.decisions.length === 0) return null;
  return ResolutionAdviceSchema.parse({
    decisions: resolution.output.decisions,
    evidence: resolution.output.evidence,
  });
}

function measureContext(
  context: StageContext,
  sourcePacketCount: number,
  includedSections: ContextAssemblyMetrics["includedSections"],
): AssembledStageContext {
  const validated = StageContextSchema.parse(context);
  return AssembledStageContextSchema.parse({
    context: validated,
    metrics: ContextAssemblyMetricsSchema.parse({
      serializedBytes: new TextEncoder().encode(JSON.stringify(validated)).byteLength,
      sourcePacketCount,
      includedSections,
    }),
  });
}

export function assemblePlanInputContext(attempts: StageAttempt[]): AssembledStageContext {
  const validatedAttempts = PlanInputAttemptsSchema.parse(attempts);
  const investigation = latestCompletedOutput(validatedAttempts, "investigate");
  if (investigation === null) {
    return measureContext({ targetStage: "plan", investigation: null }, 0, []);
  }
  const output = investigation.output;
  return measureContext(
    {
      targetStage: "plan",
      investigation: {
        summary: output.summary,
        decisions: output.decisions,
        evidence: output.evidence,
        openQuestions: output.openQuestions,
        artifacts: output.artifacts,
      },
    },
    1,
    ["investigation"],
  );
}

export function validateStageResultAgainstPlan(input: StageResultValidationInput): void {
  const value = StageResultValidationInputSchema.parse(input);
  const approvedPlan = ApprovedPlanSchema.parse(value.approvedPlan);
  const planReference = PlanReferenceSchema.parse(value.planReference);
  if (!samePlanReference(createPlanReference(approvedPlan), planReference)) {
    throw new Error("Approved plan digest does not match the pinned plan reference.");
  }
  const stepIds = new Set(approvedPlan.steps.map((step) => step.id));
  if (value.packet.outcome === "escalate") {
    if (value.packet.escalation === null) throw new Error("Escalation details are required for escalation output.");
    assertKnownStepId(stepIds, value.packet.escalation.affectedPlanStep);
  }

  if (value.targetStage === "implement") {
    const packet = ImplementationContextPacketSchema.parse(value.packet);
    assertPacketMatchesPlanReference(packet, planReference);
    const priorCompletedStepIds = validateImplementationAttempts(value.attempts, stepIds, planReference);
    assertCumulativeCompletedStepIds(packet.implementationResult.completedStepIds, priorCompletedStepIds);
    for (const stepId of packet.implementationResult.completedStepIds) assertKnownStepId(stepIds, stepId);
    return;
  }
  if (value.targetStage === "review") {
    const packet = ReviewContextPacketSchema.parse(value.packet);
    assertPacketMatchesPlanReference(packet, planReference);
    for (const finding of packet.reviewFindings) {
      if (finding.planStepId !== null) assertKnownStepId(stepIds, finding.planStepId);
    }
    return;
  }
  const packet = EscalationResolutionContextPacketSchema.parse(value.packet);
  assertPacketMatchesPlanReference(packet, planReference);
}

export function assembleStageContext(input: AssembleStageContextInput): AssembledStageContext {
  const value = AssembleStageContextInputSchema.parse(input);
  const approvedPlan = ApprovedPlanSchema.parse(value.approvedPlan);
  const planReference = PlanReferenceSchema.parse(value.planReference);
  if (!samePlanReference(createPlanReference(approvedPlan), planReference)) {
    throw new Error("Approved plan digest does not match the pinned plan reference.");
  }
  const stepIds = new Set(approvedPlan.steps.map((step) => step.id));
  validateStepReferences(value.attempts, stepIds, planReference);

  if (value.targetStage === "implement") {
    const latestImplementation = latestCompletedOutput(value.attempts, "implement");
    const latestReview = latestCompletedOutput(value.attempts, "review");
    const completedIds = new Set(latestImplementation?.output.implementationResult?.completedStepIds ?? []);
    const reviewFindings = latestReview?.output.reviewFindings ?? [];
    const unresolvedFindings = reviewFindings.filter((finding) => finding.priority !== "P3");
    const openIds = new Set(approvedPlan.steps.filter((step) => !completedIds.has(step.id)).map((step) => step.id));
    for (const finding of unresolvedFindings) {
      if (finding.planStepId !== null) openIds.add(finding.planStepId);
    }
    const advice = resolutionAdvice(value.attempts, value.targetStage);
    return measureContext(
      {
        targetStage: "implement",
        planReference,
        approvedPlan,
        openStepIds: approvedPlan.steps.map((step) => step.id).filter((id) => openIds.has(id)),
        unresolvedFindings,
        resolutionAdvice: advice,
      },
      (latestImplementation === null ? 0 : 1) + (latestReview === null ? 0 : 1) + (advice === null ? 0 : 1),
      [
        "approved_plan",
        "open_step_ids",
        ...(latestReview === null ? [] : (["unresolved_findings"] as const)),
        ...(advice === null ? [] : (["resolution_advice"] as const)),
      ],
    );
  }

  if (value.targetStage === "review") {
    const latestImplementation = latestCompletedOutput(value.attempts, "implement");
    if (latestImplementation === null) throw new Error("Review context requires a completed implementation result.");
    const implementation = ImplementationContextPacketSchema.parse(latestImplementation.output).implementationResult;
    const advice = resolutionAdvice(value.attempts, value.targetStage);
    return measureContext(
      {
        targetStage: "review",
        planReference,
        plan: {
          version: approvedPlan.version,
          goal: approvedPlan.goal,
          scope: approvedPlan.scope,
          nonGoals: approvedPlan.nonGoals,
          constraints: approvedPlan.constraints,
          steps: approvedPlan.steps,
        },
        implementation,
        resolutionAdvice: advice,
      },
      1 + (advice === null ? 0 : 1),
      ["plan_projection", "implementation_result", ...(advice === null ? [] : (["resolution_advice"] as const))],
    );
  }

  if (value.escalation === null) throw new Error("Escalation context requires an escalation packet.");
  assertKnownStepId(stepIds, value.escalation.affectedPlanStep);
  return measureContext(
    {
      targetStage: "resolve_escalation",
      planReference,
      approvedPlan,
      affectedStepId: value.escalation.affectedPlanStep,
      contradictionEvidence: value.escalation.evidence,
      decisionRequired: value.escalation.decisionRequired,
    },
    1,
    ["approved_plan", "escalation"],
  );
}
