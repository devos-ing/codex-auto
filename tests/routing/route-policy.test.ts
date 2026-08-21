import { describe, expect, test } from "bun:test";
import { TaskClassificationSchema } from "../../src/features/routing/classification.ts";
import { planRoute } from "../../src/features/routing/route-policy.ts";

describe("route policy", () => {
  test("routes a small local feature to Luna high implementation", () => {
    const classification = TaskClassificationSchema.parse({
      taskType: "feature",
      scope: "local",
      ambiguity: 2,
      architectureRisk: 2,
      needsRepoResearch: true,
      securitySensitive: false,
      concurrencySensitive: false,
      irreversibleChange: false,
    });

    const route = planRoute(classification);

    expect(route.stages.map((stage) => stage.kind)).toEqual([
      "investigate",
      "plan",
      "implement",
      "review",
    ]);
    expect(route.stages.find((stage) => stage.kind === "implement")).toMatchObject({
      skill: "tdd",
      modelRole: "luna",
      effort: "high",
      access: "workspace-write",
    });
    expect(route.receipts.some((receipt) => receipt.ruleId === "implementation-local")).toBe(true);
  });

  test("uses role changes for ambiguous, risky work without automatic xhigh", () => {
    const classification = TaskClassificationSchema.parse({
      taskType: "feature",
      scope: "broad",
      ambiguity: 8,
      architectureRisk: 8,
      needsRepoResearch: true,
      securitySensitive: true,
      concurrencySensitive: false,
      irreversibleChange: false,
    });

    const route = planRoute(classification);

    expect(route.stages.map((stage) => stage.kind)).toEqual([
      "grill",
      "investigate",
      "architecture",
      "plan",
      "implement",
      "review",
    ]);
    expect(route.stages.find((stage) => stage.kind === "architecture")).toMatchObject({
      skill: "cto",
      modelRole: "sol",
      effort: "high",
    });
    expect(route.stages.find((stage) => stage.kind === "implement")).toMatchObject({
      modelRole: "terra",
      effort: "high",
    });
    expect(JSON.stringify(route).includes('"xhigh"')).toBe(false);
  });

  test("rejects properties outside the classifier contract", () => {
    const result = TaskClassificationSchema.safeParse({
      taskType: "feature",
      scope: "local",
      ambiguity: 11,
      architectureRisk: 2,
      needsRepoResearch: false,
      securitySensitive: false,
      concurrencySensitive: false,
      irreversibleChange: false,
      selectedModel: "expensive-model",
    });

    expect(result.success).toBe(false);
  });
});
