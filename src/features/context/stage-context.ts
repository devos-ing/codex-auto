import { z } from "zod";
import { StageKindSchema } from "../routing/route-policy.ts";
import { ApprovedPlanProjectionSchema, ApprovedPlanSchema, PlanReferenceSchema } from "./approved-plan.ts";

export const ReviewFindingPrioritySchema = z.enum(["P0", "P1", "P2", "P3"]);

export const ReviewFindingSchema = z
  .object({
    id: z.string().min(1),
    planStepId: z.string().min(1).nullable(),
    priority: ReviewFindingPrioritySchema,
    summary: z.string().min(1),
    evidence: z.array(z.string().min(1)).min(1),
    requiredChange: z.string().min(1),
  })
  .strict();

export const ImplementationResultSchema = z
  .object({
    completedStepIds: z.array(z.string().min(1)),
    changedArtifacts: z.array(z.string().min(1)),
    verificationEvidence: z.array(z.string().min(1)).min(1),
  })
  .strict();

export const ResolutionAdviceSchema = z
  .object({
    decisions: z.array(z.string().min(1)).min(1),
    evidence: z.array(z.string().min(1)),
  })
  .strict();

const InvestigationProjectionSchema = z
  .object({
    summary: z.string().min(1),
    decisions: z.array(z.string()),
    evidence: z.array(z.string()),
    openQuestions: z.array(z.string()),
    artifacts: z.array(z.string()),
  })
  .strict();

export const PlanInputContextSchema = z
  .object({
    targetStage: z.literal("plan"),
    investigation: InvestigationProjectionSchema.nullable(),
  })
  .strict();

export const ImplementationStageContextSchema = z
  .object({
    targetStage: z.literal("implement"),
    planReference: PlanReferenceSchema,
    approvedPlan: ApprovedPlanSchema,
    openStepIds: z.array(z.string().min(1)),
    unresolvedFindings: z.array(ReviewFindingSchema),
    resolutionAdvice: ResolutionAdviceSchema.nullable(),
  })
  .strict();

export const ReviewStageContextSchema = z
  .object({
    targetStage: z.literal("review"),
    planReference: PlanReferenceSchema,
    plan: ApprovedPlanProjectionSchema,
    implementation: ImplementationResultSchema,
    resolutionAdvice: ResolutionAdviceSchema.nullable(),
  })
  .strict();

export const EscalationStageContextSchema = z
  .object({
    targetStage: z.literal("resolve_escalation"),
    planReference: PlanReferenceSchema,
    approvedPlan: ApprovedPlanSchema,
    affectedStepId: z.string().min(1),
    contradictionEvidence: z.array(z.string().min(1)).min(1),
    decisionRequired: z.string().min(1),
  })
  .strict();

export const StageContextSchema = z.discriminatedUnion("targetStage", [
  PlanInputContextSchema,
  ImplementationStageContextSchema,
  ReviewStageContextSchema,
  EscalationStageContextSchema,
]);

export const IncludedContextSectionSchema = z.enum([
  "investigation",
  "approved_plan",
  "plan_projection",
  "open_step_ids",
  "unresolved_findings",
  "implementation_result",
  "escalation",
  "resolution_advice",
]);

export const ContextAssemblyMetricsSchema = z
  .object({
    serializedBytes: z.number().int().min(0),
    sourcePacketCount: z.number().int().min(0),
    includedSections: z.array(IncludedContextSectionSchema),
  })
  .strict();

export const StageAttemptInputRecordSchema = z
  .object({
    targetStage: StageKindSchema,
    planReference: PlanReferenceSchema.nullable(),
    context: ContextAssemblyMetricsSchema,
  })
  .strict();

export const ContextAssembledEventPayloadSchema = z
  .object({
    plan_version: z.literal(1).nullable(),
    plan_digest: z
      .string()
      .regex(/^sha256:[a-f0-9]{64}$/)
      .nullable(),
    serialized_bytes: z.number().int().min(0),
    source_packet_count: z.number().int().min(0),
    included_sections: z.array(IncludedContextSectionSchema),
    target_stage: StageKindSchema,
  })
  .strict();

export const ContextFailureEventPayloadSchema = z
  .object({
    targetStage: StageKindSchema,
    reason: z.string().min(1),
    expectedPlanReference: PlanReferenceSchema.nullable(),
    actualPlanReference: PlanReferenceSchema.nullable(),
  })
  .strict();

export type ReviewFinding = z.infer<typeof ReviewFindingSchema>;
export type StageContext = z.infer<typeof StageContextSchema>;
export type ContextAssemblyMetrics = z.infer<typeof ContextAssemblyMetricsSchema>;
