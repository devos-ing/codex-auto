import { z } from "zod";
import {
  ImplementationResultSchema,
  ReviewFindingPrioritySchema,
  ReviewFindingSchema,
} from "../context/stage-context.ts";
import { TaskClassificationSchema } from "../routing/classification.ts";
import { RoutePlanSchema, StageKindSchema, StagePlanSchema } from "../routing/route-policy.ts";
import { ApprovedPlanSchema, PlanReferenceSchema } from "../context/approved-plan.ts";

export { ReviewFindingPrioritySchema, ReviewFindingSchema } from "../context/stage-context.ts";

export const RunStatusSchema = z.enum([
  "created",
  "running",
  "awaiting_approval",
  "needs_decision",
  "dry_run",
  "failed",
  "completed",
]);

export const EscalationSchema = z
  .object({
    reason: z.string().min(1),
    evidence: z.array(z.string().min(1)).min(1),
    affectedPlanStep: z.string().min(1),
    decisionRequired: z.string().min(1),
  })
  .strict();

const ContextPacketCommonSchema = z
  .object({
    summary: z.string().min(1),
    decisions: z.array(z.string()),
    evidence: z.array(z.string()),
    openQuestions: z.array(z.string()),
    artifacts: z.array(z.string()),
    outcome: z.enum(["completed", "escalate"]),
    escalation: EscalationSchema.nullable(),
  })
  .strict();

const ContextPacketBaseSchema = ContextPacketCommonSchema.extend({
  proposedPlan: ApprovedPlanSchema.optional(),
  planReference: PlanReferenceSchema.optional(),
  implementationResult: ImplementationResultSchema.optional(),
  reviewFindings: z.array(ReviewFindingSchema).optional(),
}).strict();

function validateEscalation(packet: z.infer<typeof ContextPacketCommonSchema>, context: z.RefinementCtx): void {
  const validCompleted = packet.outcome === "completed" && packet.escalation === null;
  const validEscalation = packet.outcome === "escalate" && packet.escalation !== null;
  if (!validCompleted && !validEscalation) {
    context.addIssue({
      code: "custom",
      path: ["escalation"],
      message: "Escalation details must match the packet outcome.",
    });
  }
}

export const ContextPacketSchema = ContextPacketBaseSchema.superRefine(validateEscalation);

export const PrePlanContextPacketSchema = ContextPacketCommonSchema.superRefine(validateEscalation);

export const PlanContextPacketSchema = ContextPacketCommonSchema.extend({
  proposedPlan: ApprovedPlanSchema,
}).superRefine(validateEscalation);

const ImplementationResultFields = {
  implementationResult: ImplementationResultSchema,
};

export const ImplementationStageResultSchema =
  ContextPacketCommonSchema.extend(ImplementationResultFields).superRefine(validateEscalation);

export const ImplementationContextPacketSchema = ContextPacketCommonSchema.extend({
  planReference: PlanReferenceSchema,
  ...ImplementationResultFields,
}).superRefine(validateEscalation);

const ReviewResultFields = {
  reviewFindings: z.array(ReviewFindingSchema),
};

function validateReviewFindingIds(
  packet: { reviewFindings: z.infer<typeof ReviewFindingSchema>[] },
  context: z.RefinementCtx,
): void {
  const ids = new Set<string>();
  for (const [index, finding] of packet.reviewFindings.entries()) {
    if (ids.has(finding.id)) {
      context.addIssue({
        code: "custom",
        path: ["reviewFindings", index, "id"],
        message: `Review finding ID must be unique: ${finding.id}`,
      });
    }
    ids.add(finding.id);
  }
}

export const ReviewStageResultSchema = ContextPacketCommonSchema.extend(ReviewResultFields)
  .superRefine(validateEscalation)
  .superRefine(validateReviewFindingIds);

export const ReviewContextPacketSchema = ContextPacketCommonSchema.extend({
  planReference: PlanReferenceSchema,
  ...ReviewResultFields,
})
  .superRefine(validateEscalation)
  .superRefine(validateReviewFindingIds);

export const EscalationResolutionStageResultSchema = ContextPacketCommonSchema.superRefine(validateEscalation);

export const EscalationResolutionContextPacketSchema = ContextPacketCommonSchema.extend({
  planReference: PlanReferenceSchema,
}).superRefine(validateEscalation);

export const RunSchema = z.object({
  id: z.string().min(1),
  task: z.string().min(1),
  repoPath: z.string().min(1),
  status: RunStatusSchema,
  currentStageIndex: z.number().int().min(0),
  autoApprove: z.boolean(),
  implementationApproved: z.boolean(),
  approvedPlan: ApprovedPlanSchema.nullable(),
  approvedPlanReference: PlanReferenceSchema.nullable(),
  classification: TaskClassificationSchema.nullable(),
  route: RoutePlanSchema.nullable(),
  latestPacket: ContextPacketSchema.nullable(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});

export const CreateRunSchema = z.object({
  task: z.string().trim().min(1),
  repoPath: z.string().min(1),
  autoApprove: z.boolean(),
});

export const StageAttemptSchema = z.object({
  id: z.string().min(1),
  runId: z.string().min(1),
  ownerToken: z.string().min(1),
  ordinal: z.number().int().min(0),
  kind: StageKindSchema,
  status: z.enum(["running", "completed", "interrupted", "failed"]),
  plan: StagePlanSchema,
  input: z.string(),
  classification: TaskClassificationSchema.nullable(),
  output: ContextPacketSchema.nullable(),
  error: z.string().nullable(),
  startedAt: z.string().datetime(),
  completedAt: z.string().datetime().nullable(),
});

export const BeginStageSchema = z.object({
  runId: z.string().min(1),
  ownerToken: z.string().min(1),
  ordinal: z.number().int().min(0),
  plan: StagePlanSchema,
  input: z.string(),
});

export const AppendRunEventSchema = z.object({
  runId: z.string().min(1),
  type: z.string().min(1),
  payload: z.string(),
});

export const RunEventSchema = AppendRunEventSchema.extend({
  id: z.number().int().positive(),
  createdAt: z.string().datetime(),
});

export type RunStatus = z.infer<typeof RunStatusSchema>;
export type Escalation = z.infer<typeof EscalationSchema>;
export type ReviewFindingPriority = z.infer<typeof ReviewFindingPrioritySchema>;
export type ReviewFinding = z.infer<typeof ReviewFindingSchema>;
export type ContextPacket = z.infer<typeof ContextPacketSchema>;
export type ReviewContextPacket = z.infer<typeof ReviewContextPacketSchema>;
export type Run = z.infer<typeof RunSchema>;
export type CreateRun = z.infer<typeof CreateRunSchema>;
export type StageAttempt = z.infer<typeof StageAttemptSchema>;
export type BeginStage = z.infer<typeof BeginStageSchema>;
export type AppendRunEvent = z.infer<typeof AppendRunEventSchema>;
export type RunEvent = z.infer<typeof RunEventSchema>;
