import { createHash } from "node:crypto";
import { z } from "zod";

export const PlanStepSchema = z
  .object({
    id: z.string().min(1),
    outcome: z.string().min(1),
    acceptanceCriteria: z.array(z.string().min(1)).min(1),
  })
  .strict();

const ApprovedPlanObjectSchema = z
  .object({
    version: z.literal(1),
    goal: z.string().min(1),
    scope: z.array(z.string().min(1)).min(1),
    nonGoals: z.array(z.string().min(1)),
    constraints: z.array(z.string().min(1)),
    steps: z.array(PlanStepSchema).min(1),
    verificationCommands: z.array(z.string().min(1)).min(1),
  })
  .strict();

export const ApprovedPlanSchema = ApprovedPlanObjectSchema.superRefine((plan, context) => {
  const ids = new Set<string>();
  for (const [index, step] of plan.steps.entries()) {
    if (ids.has(step.id)) {
      context.addIssue({
        code: "custom",
        path: ["steps", index, "id"],
        message: `Plan step ID must be unique: ${step.id}`,
      });
    }
    ids.add(step.id);
  }
});

export const PlanReferenceSchema = z
  .object({
    version: z.literal(1),
    digest: z.string().regex(/^sha256:[a-f0-9]{64}$/),
  })
  .strict();

export const ApprovedPlanProjectionSchema = ApprovedPlanObjectSchema.pick({
  version: true,
  goal: true,
  scope: true,
  nonGoals: true,
  constraints: true,
  steps: true,
});

export type ApprovedPlan = z.infer<typeof ApprovedPlanSchema>;
export type PlanReference = z.infer<typeof PlanReferenceSchema>;

export function serializeApprovedPlan(plan: ApprovedPlan): string {
  return JSON.stringify(ApprovedPlanSchema.parse(plan));
}

export function createPlanReference(plan: ApprovedPlan): PlanReference {
  const canonical = serializeApprovedPlan(plan);
  return PlanReferenceSchema.parse({
    version: 1,
    digest: `sha256:${createHash("sha256").update(canonical).digest("hex")}`,
  });
}

export function samePlanReference(left: PlanReference, right: PlanReference): boolean {
  const first = PlanReferenceSchema.parse(left);
  const second = PlanReferenceSchema.parse(right);
  return first.version === second.version && first.digest === second.digest;
}
