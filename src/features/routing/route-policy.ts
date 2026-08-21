import { z } from "zod";
import type { TaskClassification } from "./classification.ts";

export const ModelRoleSchema = z.enum(["luna", "terra", "sol"]);
export const ReasoningEffortSchema = z.enum(["low", "medium", "high", "xhigh"]);
export const StageKindSchema = z.enum([
  "classify",
  "grill",
  "investigate",
  "architecture",
  "plan",
  "implement",
  "review",
  "resolve_escalation",
]);
export const StageAccessSchema = z.enum(["read-only", "workspace-write"]);

export const StagePlanSchema = z.object({
  kind: StageKindSchema,
  skill: z.string().nullable(),
  modelRole: ModelRoleSchema,
  effort: ReasoningEffortSchema,
  access: StageAccessSchema,
});

export const RouteReceiptSchema = z.object({
  ruleId: z.string().min(1),
  stage: StageKindSchema,
  reason: z.string().min(1),
});

export const RoutePlanSchema = z.object({
  stages: z.array(StagePlanSchema),
  receipts: z.array(RouteReceiptSchema),
});

export type ModelRole = z.infer<typeof ModelRoleSchema>;
export type ReasoningEffort = z.infer<typeof ReasoningEffortSchema>;
export type StageKind = z.infer<typeof StageKindSchema>;
export type StagePlan = z.infer<typeof StagePlanSchema>;
export type RouteReceipt = z.infer<typeof RouteReceiptSchema>;
export type RoutePlan = z.infer<typeof RoutePlanSchema>;

function stage(
  kind: StageKind,
  skill: string | null,
  modelRole: ModelRole,
  effort: ReasoningEffort,
  access: z.infer<typeof StageAccessSchema>,
): StagePlan {
  return StagePlanSchema.parse({ kind, skill, modelRole, effort, access });
}

function receipt(ruleId: string, stageKind: StageKind, reason: string): RouteReceipt {
  return RouteReceiptSchema.parse({ ruleId, stage: stageKind, reason });
}

export function planRoute(classification: TaskClassification): RoutePlan {
  const stages: StagePlan[] = [];
  const receipts: RouteReceipt[] = [];

  if (classification.ambiguity >= 6) {
    stages.push(stage("grill", "grilling", "terra", "high", "read-only"));
    receipts.push(
      receipt(
        "ambiguity-role-change",
        "grill",
        `Ambiguity ${classification.ambiguity}/10 requires requirements grilling in a stronger role.`,
      ),
    );
  }

  if (classification.needsRepoResearch) {
    const useLocalRoute =
      classification.scope === "local" && classification.architectureRisk < 5;
    stages.push(
      stage(
        "investigate",
        "founding-engineer",
        useLocalRoute ? "luna" : "terra",
        "high",
        "read-only",
      ),
    );
    receipts.push(
      receipt(
        useLocalRoute ? "investigation-local" : "investigation-broad",
        "investigate",
        useLocalRoute
          ? "Repository research is local and low risk."
          : "Repository research crosses a broad or risky boundary.",
      ),
    );
  }

  const architectureSensitive =
    classification.architectureRisk >= 7 ||
    classification.securitySensitive ||
    classification.concurrencySensitive ||
    classification.irreversibleChange;
  if (architectureSensitive) {
    stages.push(stage("architecture", "cto", "sol", "high", "read-only"));
    receipts.push(
      receipt(
        "architecture-sensitive",
        "architecture",
        "High-impact architecture evidence requires the architecture role.",
      ),
    );
  }

  stages.push(stage("plan", "to-spec", "terra", "high", "read-only"));
  receipts.push(
    receipt(
      "plan-specification",
      "plan",
      "A validated implementation contract is required before workspace writes.",
    ),
  );

  const useLocalImplementation =
    classification.scope === "local" &&
    classification.architectureRisk < 5 &&
    !classification.securitySensitive &&
    !classification.concurrencySensitive &&
    !classification.irreversibleChange;
  stages.push(
    stage(
      "implement",
      "tdd",
      useLocalImplementation ? "luna" : "terra",
      "high",
      "workspace-write",
    ),
  );
  receipts.push(
    receipt(
      useLocalImplementation ? "implementation-local" : "implementation-cross-module",
      "implement",
      useLocalImplementation
        ? "The approved change is local, familiar, and reversible."
        : "Implementation is broad, risky, or crosses module boundaries.",
    ),
  );

  stages.push(stage("review", "code-review", "terra", "high", "read-only"));
  receipts.push(
    receipt(
      "review-independent",
      "review",
      "Verification uses a fresh review role rather than the implementation role.",
    ),
  );

  return RoutePlanSchema.parse({ stages, receipts });
}

export function classifierStage(): StagePlan {
  return stage("classify", null, "luna", "medium", "read-only");
}

export function escalationStage(): StagePlan {
  return stage("resolve_escalation", "cto", "sol", "high", "read-only");
}
