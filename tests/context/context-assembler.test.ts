import { describe, expect, test } from "bun:test";
import {
  assemblePlanInputContext,
  assembleStageContext,
  validateStageResultAgainstPlan,
} from "../../src/features/context/context-assembler.ts";
import { createPlanReference } from "../../src/features/context/approved-plan.ts";
import type { ApprovedPlan } from "../../src/features/context/approved-plan.ts";
import type { ContextPacket, Escalation, StageAttempt } from "../../src/features/runs/run.ts";
import type { StageKind } from "../../src/features/routing/route-policy.ts";

const plan: ApprovedPlan = {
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
    {
      id: "verify-invitation",
      outcome: "Invitation creation remains verified.",
      acceptanceCriteria: ["The full test suite passes."],
    },
  ],
  verificationCommands: ["bun test tests/invitations.test.ts"],
};

const planReference = createPlanReference(plan);

function packet(overrides: Partial<ContextPacket> = {}): ContextPacket {
  return {
    outcome: "completed",
    summary: "Stage completed.",
    decisions: [],
    evidence: [],
    openQuestions: [],
    artifacts: [],
    escalation: null,
    ...overrides,
  };
}

function completedAttempt(kind: StageKind, ordinal: number, output: ContextPacket): StageAttempt {
  return {
    id: `${kind}-${ordinal}`,
    runId: "run-1",
    ownerToken: "owner-1",
    ordinal,
    kind,
    status: "completed",
    plan: {
      kind,
      skill: null,
      modelRole: "terra",
      effort: "high",
      access: kind === "implement" ? "workspace-write" : "read-only",
    },
    input: "compact input",
    classification: null,
    output,
    error: null,
    startedAt: "2026-08-22T00:00:00.000Z",
    completedAt: "2026-08-22T00:01:00.000Z",
  };
}

function implementationPacket(completedStepIds: string[]): ContextPacket {
  return packet({
    planReference,
    implementationResult: {
      completedStepIds,
      changedArtifacts: ["src/invitations.ts"],
      verificationEvidence: ["bun test tests/invitations.test.ts"],
    },
  });
}

function implementationEscalationPacket(completedStepIds: string[] = []): ContextPacket {
  return packet({
    outcome: "escalate",
    summary: "Implementation found a repository contradiction.",
    evidence: ["The supported API differs from the approved step."],
    escalation: escalation(),
    planReference,
    implementationResult: {
      completedStepIds,
      changedArtifacts: [],
      verificationEvidence: ["Implementation stopped before workspace changes."],
    },
  });
}

function reviewEscalationPacket(): ContextPacket {
  return packet({
    outcome: "escalate",
    summary: "Review found a repository contradiction.",
    evidence: ["The supported API differs from the approved step."],
    escalation: escalation(),
    planReference,
    reviewFindings: [],
  });
}

function unfinishedAttempt(kind: "implement" | "review", ordinal: number, status: "failed" | "interrupted") {
  return {
    ...completedAttempt(kind, ordinal, kind === "implement" ? implementationPacket([]) : reviewPacket([])),
    status,
    output: null,
    error: `${status} target attempt`,
  } satisfies StageAttempt;
}

function reviewPacket(
  findings: Array<{
    id: string;
    planStepId: string | null;
    priority: "P0" | "P1" | "P2" | "P3";
  }>,
): ContextPacket {
  return packet({
    planReference,
    reviewFindings: findings.map((finding) => ({
      ...finding,
      summary: `${finding.id} summary`,
      evidence: [`${finding.id} evidence`],
      requiredChange: `${finding.id} required change`,
    })),
  });
}

function escalation(): Escalation {
  return {
    reason: "The API contract contradicts the approved approach.",
    evidence: ["Repository evidence"],
    affectedPlanStep: "verify-invitation",
    decisionRequired: "Choose the supported API contract.",
  };
}

describe("context assembler", () => {
  test("cumulative implementation results keep every completed step closed", () => {
    const assembled = assembleStageContext({
      targetStage: "implement",
      approvedPlan: plan,
      planReference,
      attempts: [
        completedAttempt("implement", 1, implementationPacket(["validate-pending-invitation"])),
        completedAttempt("implement", 2, implementationPacket(["validate-pending-invitation", "verify-invitation"])),
      ],
      escalation: null,
    });

    expect(assembled.context).toMatchObject({ openStepIds: [] });
  });

  test("rejects a later implementation result that omits a previously completed step", () => {
    const earlierAttempt = completedAttempt("implement", 1, implementationPacket(["validate-pending-invitation"]));
    const nonCumulativePacket = implementationPacket(["verify-invitation"]);

    expect(() =>
      validateStageResultAgainstPlan({
        targetStage: "implement",
        approvedPlan: plan,
        planReference,
        attempts: [earlierAttempt],
        packet: nonCumulativePacket,
      }),
    ).toThrow("must include all previously completed plan steps");
    expect(() =>
      assembleStageContext({
        targetStage: "implement",
        approvedPlan: plan,
        planReference,
        attempts: [earlierAttempt, completedAttempt("implement", 2, nonCumulativePacket)],
        escalation: null,
      }),
    ).toThrow("must include all previously completed plan steps");
  });

  test("planning projects only the latest completed investigation", () => {
    const assembled = assemblePlanInputContext([
      completedAttempt("investigate", 1, packet({ summary: "old investigation", evidence: ["old"] })),
      completedAttempt(
        "investigate",
        2,
        packet({
          summary: "latest investigation",
          decisions: ["Use the invitation repository."],
          evidence: ["latest evidence"],
          openQuestions: ["Which error text is stable?"],
          artifacts: ["src/invitations.ts"],
        }),
      ),
      completedAttempt("review", 3, reviewPacket([])),
    ]);

    expect(assembled.context).toEqual({
      targetStage: "plan",
      investigation: {
        summary: "latest investigation",
        decisions: ["Use the invitation repository."],
        evidence: ["latest evidence"],
        openQuestions: ["Which error text is stable?"],
        artifacts: ["src/invitations.ts"],
      },
    });
    expect(assembled.metrics.sourcePacketCount).toBe(1);
  });

  test("first implementation opens every approved step without investigation content", () => {
    const assembled = assembleStageContext({
      targetStage: "implement",
      approvedPlan: plan,
      planReference,
      attempts: [completedAttempt("investigate", 1, packet({ summary: "investigation transcript" }))],
      escalation: null,
    });

    expect(assembled.context).toMatchObject({
      targetStage: "implement",
      openStepIds: ["validate-pending-invitation", "verify-invitation"],
      unresolvedFindings: [],
      resolutionAdvice: null,
    });
    expect(JSON.stringify(assembled.context)).not.toContain("investigation transcript");
    expect(assembled.metrics.sourcePacketCount).toBe(0);
  });

  test("revision implementation uses only blocking findings from the latest review", () => {
    const assembled = assembleStageContext({
      targetStage: "implement",
      approvedPlan: plan,
      planReference,
      attempts: [
        completedAttempt("implement", 1, implementationPacket(["validate-pending-invitation"])),
        completedAttempt(
          "review",
          2,
          reviewPacket([
            { id: "verification-missing", planStepId: "verify-invitation", priority: "P2" },
            { id: "advisory", planStepId: "validate-pending-invitation", priority: "P3" },
          ]),
        ),
      ],
      escalation: null,
    });

    expect(assembled.context).toMatchObject({
      targetStage: "implement",
      openStepIds: ["verify-invitation"],
      unresolvedFindings: [{ id: "verification-missing", priority: "P2" }],
      resolutionAdvice: null,
    });
    expect(assembled.metrics.sourcePacketCount).toBe(2);
  });

  test("a later review resolves omitted findings and retains repeated stable IDs", () => {
    const resolved = assembleStageContext({
      targetStage: "implement",
      approvedPlan: plan,
      planReference,
      attempts: [
        completedAttempt("review", 1, reviewPacket([{ id: "fixed", planStepId: "verify-invitation", priority: "P1" }])),
        completedAttempt("review", 2, reviewPacket([])),
      ],
      escalation: null,
    });
    const unresolved = assembleStageContext({
      targetStage: "implement",
      approvedPlan: plan,
      planReference,
      attempts: [
        completedAttempt(
          "review",
          1,
          reviewPacket([{ id: "still-open", planStepId: "verify-invitation", priority: "P1" }]),
        ),
        completedAttempt(
          "review",
          2,
          reviewPacket([{ id: "still-open", planStepId: "verify-invitation", priority: "P1" }]),
        ),
      ],
      escalation: null,
    });

    expect(resolved.context).toMatchObject({ unresolvedFindings: [] });
    expect(unresolved.context).toMatchObject({ unresolvedFindings: [{ id: "still-open" }] });
  });

  test("blocking findings without a plan step remain unresolved without reopening a step", () => {
    const assembled = assembleStageContext({
      targetStage: "implement",
      approvedPlan: plan,
      planReference,
      attempts: [
        completedAttempt("implement", 1, implementationPacket(plan.steps.map((step) => step.id))),
        completedAttempt("review", 2, reviewPacket([{ id: "global-blocker", planStepId: null, priority: "P0" }])),
      ],
      escalation: null,
    });

    expect(assembled.context).toMatchObject({
      openStepIds: [],
      unresolvedFindings: [{ id: "global-blocker", planStepId: null, priority: "P0" }],
    });
  });

  test("review receives the plan projection, latest implementation, and pending resolution advice", () => {
    const assembled = assembleStageContext({
      targetStage: "review",
      approvedPlan: plan,
      planReference,
      attempts: [
        completedAttempt("implement", 1, implementationPacket(["validate-pending-invitation"])),
        completedAttempt("review", 2, reviewEscalationPacket()),
        completedAttempt(
          "resolve_escalation",
          3,
          packet({ planReference, decisions: ["Use the documented endpoint."], evidence: ["API contract"] }),
        ),
      ],
      escalation: null,
    });

    expect(assembled.context).toMatchObject({
      targetStage: "review",
      plan: { goal: "Prevent duplicate pending invitations." },
      implementation: { completedStepIds: ["validate-pending-invitation"] },
      resolutionAdvice: { decisions: ["Use the documented endpoint."], evidence: ["API contract"] },
    });
    expect(assembled.metrics.sourcePacketCount).toBe(2);
  });

  test("rejects non-null finding step references outside the approved plan", () => {
    expect(() =>
      assembleStageContext({
        targetStage: "implement",
        approvedPlan: plan,
        planReference,
        attempts: [
          completedAttempt("review", 1, reviewPacket([{ id: "invalid", planStepId: "missing", priority: "P1" }])),
        ],
        escalation: null,
      }),
    ).toThrow("unrecognized approved plan step");
  });

  test("first retry after escalation receives advice only until the target stage completes", () => {
    const attempts = [
      completedAttempt("implement", 1, implementationEscalationPacket()),
      completedAttempt(
        "resolve_escalation",
        2,
        packet({ planReference, decisions: ["Retain the current plan."], evidence: ["Decision record"] }),
      ),
    ];
    const retry = assembleStageContext({
      targetStage: "implement",
      approvedPlan: plan,
      planReference,
      attempts,
      escalation: null,
    });
    const later = assembleStageContext({
      targetStage: "implement",
      approvedPlan: plan,
      planReference,
      attempts: [
        ...attempts,
        completedAttempt("implement", 3, implementationPacket(["validate-pending-invitation", "verify-invitation"])),
      ],
      escalation: null,
    });

    expect(retry.context).toMatchObject({ resolutionAdvice: { decisions: ["Retain the current plan."] } });
    expect(later.context).toMatchObject({ resolutionAdvice: null });
  });

  test("implementation resolution advice reaches only the resumed implementation and never leaks into review", () => {
    const resolution = completedAttempt(
      "resolve_escalation",
      2,
      packet({ planReference, decisions: ["Retain the approved plan."], evidence: ["Decision record"] }),
    );
    const beforeRetry = [completedAttempt("implement", 1, implementationEscalationPacket()), resolution];
    const retry = assembleStageContext({
      targetStage: "implement",
      approvedPlan: plan,
      planReference,
      attempts: beforeRetry,
      escalation: null,
    });
    const review = assembleStageContext({
      targetStage: "review",
      approvedPlan: plan,
      planReference,
      attempts: [
        ...beforeRetry,
        completedAttempt("implement", 3, implementationPacket(["validate-pending-invitation", "verify-invitation"])),
      ],
      escalation: null,
    });

    expect(retry.context).toMatchObject({ resolutionAdvice: { decisions: ["Retain the approved plan."] } });
    expect(review.context).toMatchObject({ resolutionAdvice: null });
  });

  test("review resolution advice reaches only the resumed review and never leaks into implementation", () => {
    const beforeRetry = [
      completedAttempt("implement", 1, implementationPacket(["validate-pending-invitation"])),
      completedAttempt("review", 2, reviewEscalationPacket()),
      completedAttempt(
        "resolve_escalation",
        3,
        packet({ planReference, decisions: ["Review the documented endpoint."], evidence: ["Decision record"] }),
      ),
    ];
    const retry = assembleStageContext({
      targetStage: "review",
      approvedPlan: plan,
      planReference,
      attempts: beforeRetry,
      escalation: null,
    });
    const implementation = assembleStageContext({
      targetStage: "implement",
      approvedPlan: plan,
      planReference,
      attempts: [...beforeRetry, completedAttempt("review", 4, reviewPacket([]))],
      escalation: null,
    });

    expect(retry.context).toMatchObject({ resolutionAdvice: { decisions: ["Review the documented endpoint."] } });
    expect(implementation.context).toMatchObject({ resolutionAdvice: null });
  });

  test("unrelated, failed, and interrupted stages neither receive nor consume pending advice", () => {
    const beforeRetry = [
      completedAttempt("implement", 1, implementationEscalationPacket()),
      completedAttempt(
        "resolve_escalation",
        2,
        packet({ planReference, decisions: ["Retry implementation only."], evidence: ["Decision record"] }),
      ),
    ];
    const unrelated = assembleStageContext({
      targetStage: "review",
      approvedPlan: plan,
      planReference,
      attempts: beforeRetry,
      escalation: null,
    });
    const pendingTarget = assembleStageContext({
      targetStage: "implement",
      approvedPlan: plan,
      planReference,
      attempts: [
        ...beforeRetry,
        completedAttempt("review", 3, reviewPacket([])),
        unfinishedAttempt("implement", 4, "failed"),
        unfinishedAttempt("implement", 5, "interrupted"),
      ],
      escalation: null,
    });

    expect(unrelated.context).toMatchObject({ resolutionAdvice: null });
    expect(pendingTarget.context).toMatchObject({ resolutionAdvice: { decisions: ["Retry implementation only."] } });
    expect(unrelated.metrics.sourcePacketCount).toBe(1);
    expect(pendingTarget.metrics.sourcePacketCount).toBe(3);
  });

  test("repeated cycles keep source packets bounded with pending resolution advice", () => {
    const assembled = assembleStageContext({
      targetStage: "implement",
      approvedPlan: plan,
      planReference,
      attempts: [
        completedAttempt("implement", 1, implementationPacket(["validate-pending-invitation"])),
        completedAttempt("review", 2, reviewPacket([{ id: "old", planStepId: "verify-invitation", priority: "P2" }])),
        completedAttempt("implement", 3, implementationPacket(["validate-pending-invitation"])),
        completedAttempt(
          "review",
          4,
          reviewPacket([{ id: "verification-missing", planStepId: "verify-invitation", priority: "P2" }]),
        ),
        completedAttempt("implement", 5, implementationEscalationPacket(["validate-pending-invitation"])),
        completedAttempt(
          "resolve_escalation",
          6,
          packet({ planReference, decisions: ["Use existing validation."], evidence: ["Repository evidence"] }),
        ),
      ],
      escalation: null,
    });

    expect(assembled.context).toMatchObject({
      targetStage: "implement",
      openStepIds: ["verify-invitation"],
      unresolvedFindings: [{ id: "verification-missing", priority: "P2" }],
      resolutionAdvice: { decisions: ["Use existing validation."] },
    });
    expect(assembled.metrics.sourcePacketCount).toBe(3);
  });

  test("rejects a plan digest mismatch before returning context", () => {
    expect(() =>
      assembleStageContext({
        targetStage: "implement",
        approvedPlan: plan,
        planReference: {
          version: 1,
          digest: "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        },
        attempts: [],
        escalation: null,
      }),
    ).toThrow("Approved plan digest does not match the pinned plan reference.");
  });

  test("validates completed implementation, review, and escalation-resolution packets against the plan", () => {
    validateStageResultAgainstPlan({
      targetStage: "implement",
      approvedPlan: plan,
      planReference,
      attempts: [],
      packet: implementationPacket(["verify-invitation"]),
    });
    expect(() =>
      validateStageResultAgainstPlan({
        targetStage: "implement",
        approvedPlan: plan,
        planReference,
        attempts: [],
        packet: implementationPacket(["outside-plan"]),
      }),
    ).toThrow("unrecognized approved plan step");
    expect(() =>
      validateStageResultAgainstPlan({
        targetStage: "review",
        approvedPlan: plan,
        planReference,
        attempts: [],
        packet: reviewPacket([{ id: "invalid", planStepId: "outside-plan", priority: "P2" }]),
      }),
    ).toThrow("unrecognized approved plan step");
  });

  test("escalation resolution receives only the affected approved step and contradiction evidence", () => {
    const assembled = assembleStageContext({
      targetStage: "resolve_escalation",
      approvedPlan: plan,
      planReference,
      attempts: [],
      escalation: escalation(),
    });

    expect(assembled.context).toEqual({
      targetStage: "resolve_escalation",
      planReference,
      approvedPlan: plan,
      affectedStepId: "verify-invitation",
      contradictionEvidence: ["Repository evidence"],
      decisionRequired: "Choose the supported API contract.",
    });
    expect(assembled.metrics.sourcePacketCount).toBe(1);
  });
});
