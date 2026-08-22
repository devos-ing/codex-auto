import { describe, expect, test } from "bun:test";
import {
  ApprovedPlanSchema,
  createPlanReference,
  serializeApprovedPlan,
} from "../../src/features/context/approved-plan.ts";

const plan = {
  version: 1,
  goal: "Prevent duplicate pending invitations.",
  scope: ["Invitation creation path"],
  nonGoals: ["Redesign team membership"],
  constraints: ["Preserve the public CLI"],
  steps: [
    {
      id: "validate-pending-invitation",
      outcome: "Duplicate pending invitations are rejected.",
      acceptanceCriteria: ["The focused test passes."],
    },
  ],
  verificationCommands: ["bun test tests/invitations.test.ts"],
};

describe("approved plan", () => {
  test("produces a stable v1 SHA-256 reference", () => {
    const first = ApprovedPlanSchema.parse(plan);
    const reordered = ApprovedPlanSchema.parse({
      verificationCommands: plan.verificationCommands,
      steps: plan.steps,
      constraints: plan.constraints,
      nonGoals: plan.nonGoals,
      scope: plan.scope,
      goal: plan.goal,
      version: plan.version,
    });

    expect(serializeApprovedPlan(first)).toBe(serializeApprovedPlan(reordered));
    expect(createPlanReference(first)).toEqual(createPlanReference(reordered));
    expect(createPlanReference(first).digest).toMatch(/^sha256:[a-f0-9]{64}$/);
  });

  test("rejects duplicate step IDs and extra fields", () => {
    expect(() => ApprovedPlanSchema.parse({ ...plan, steps: [plan.steps[0], plan.steps[0]] })).toThrow();
    expect(() => ApprovedPlanSchema.parse({ ...plan, transcript: "not durable plan data" })).toThrow();
  });
});
