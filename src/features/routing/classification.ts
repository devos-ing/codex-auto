import { z } from "zod";

export const TaskClassificationSchema = z
  .object({
    taskType: z.enum(["feature", "bug", "refactor", "research", "docs", "maintenance"]),
    scope: z.enum(["local", "medium", "broad"]),
    ambiguity: z.number().int().min(0).max(10),
    architectureRisk: z.number().int().min(0).max(10),
    needsRepoResearch: z.boolean(),
    securitySensitive: z.boolean(),
    concurrencySensitive: z.boolean(),
    irreversibleChange: z.boolean(),
  })
  .strict();

export type TaskClassification = z.infer<typeof TaskClassificationSchema>;
