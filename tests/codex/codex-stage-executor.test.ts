import { describe, expect, test } from "bun:test";
import { z } from "zod";
import {
  ContextPacketSchema,
  EscalationSchema,
  EscalationResolutionContextPacketSchema,
  EscalationResolutionStageResultSchema,
  ImplementationContextPacketSchema,
  ImplementationStageResultSchema,
  PlanContextPacketSchema,
  PrePlanContextPacketSchema,
  ReviewContextPacketSchema,
  ReviewStageResultSchema,
} from "../../src/features/runs/run.ts";
import {
  ContextAssemblyMetricsSchema,
  ContextAssembledEventPayloadSchema,
  ContextFailureEventPayloadSchema,
  EscalationStageContextSchema,
  ImplementationResultSchema,
  ImplementationStageContextSchema,
  PlanInputContextSchema,
  ResolutionAdviceSchema,
  ReviewFindingSchema,
  ReviewStageContextSchema,
  StageAttemptInputRecordSchema,
  StageContextSchema,
} from "../../src/features/context/stage-context.ts";
import type { CodexProcessRequest } from "../../src/infrastructure/codex/codex-process.ts";
import { CodexStageExecutor, type CodexProcessRunner } from "../../src/infrastructure/codex/codex-stage-executor.ts";

const planReference = {
  version: 1 as const,
  digest: "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
};

const proposedPlan = {
  version: 1 as const,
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

const implementationResult = {
  completedStepIds: ["validate-pending-invitation"],
  changedArtifacts: ["src/invitations.ts"],
  verificationEvidence: ["bun test tests/invitations.test.ts: exit 0"],
};

const finding = {
  id: "duplicate-invitation-check-missing",
  planStepId: "validate-pending-invitation",
  priority: "P1" as const,
  summary: "The duplicate check is missing.",
  evidence: ["src/invitations.ts:12"],
  requiredChange: "Reject a duplicate pending invitation.",
};

const completedPacket = {
  outcome: "completed",
  summary: "Stage completed.",
  decisions: [],
  evidence: [],
  openQuestions: [],
  artifacts: [],
  escalation: null,
};

const RootObjectJsonSchema = z
  .object({
    type: z.literal("object"),
    properties: z.record(z.string(), z.object({}).passthrough()),
    required: z.array(z.string()),
  })
  .passthrough();

describe("Codex stage executor", () => {
  test("publishes a root-object schema for structured stage output", () => {
    const schema = z.toJSONSchema(ContextPacketSchema);

    expect(schema).toMatchObject({ type: "object" });
  });

  test("uses strict common-only output schemas for every pre-plan stage", async () => {
    const requests: CodexProcessRequest[] = [];
    const runner: CodexProcessRunner = {
      run: async (request) => {
        requests.push(request);
        return { finalOutput: JSON.stringify(completedPacket) };
      },
    };
    const executor = new CodexStageExecutor(runner);
    const classification = {
      taskType: "feature" as const,
      scope: "local" as const,
      ambiguity: 2,
      architectureRisk: 2,
      needsRepoResearch: true,
      securitySensitive: false,
      concurrencySensitive: false,
      irreversibleChange: false,
    };

    for (const kind of ["grill", "investigate", "architecture"] as const) {
      await executor.execute({
        runId: `run-${kind}`,
        task: "understand team invitations",
        repoPath: "/workspace/product",
        stage: {
          kind,
          skill: null,
          modelRole: "terra",
          effort: "high",
          access: "read-only",
        },
        classification,
        stageContext: null,
      });
    }

    expect(requests).toHaveLength(3);
    for (const request of requests) {
      const schema = RootObjectJsonSchema.parse(JSON.parse(request.outputSchemaJson ?? "{}"));
      expect([...schema.required].sort()).toEqual(Object.keys(schema.properties).sort());
      expect(Object.keys(schema.properties)).not.toContain("proposedPlan");
      expect(Object.keys(schema.properties)).not.toContain("planReference");
      expect(Object.keys(schema.properties)).not.toContain("implementationResult");
      expect(Object.keys(schema.properties)).not.toContain("reviewFindings");
    }
  });

  test("keeps stored context packets without review findings compatible", () => {
    expect(
      ContextPacketSchema.parse({
        outcome: "completed",
        summary: "Legacy packet.",
        decisions: [],
        evidence: [],
        openQuestions: [],
        artifacts: [],
        escalation: null,
      }),
    ).toMatchObject({ summary: "Legacy packet." });
  });

  test("requires a proposed plan from plan output", () => {
    expect(() => PlanContextPacketSchema.parse(completedPacket)).toThrow();
    expect(
      PlanContextPacketSchema.parse({
        ...completedPacket,
        proposedPlan,
      }),
    ).toMatchObject({ proposedPlan });
  });

  test("requires a plan reference and implementation result from implementation output", () => {
    expect(() => ImplementationContextPacketSchema.parse(completedPacket)).toThrow();
    expect(
      ImplementationContextPacketSchema.parse({
        ...completedPacket,
        planReference,
        implementationResult,
      }),
    ).toMatchObject({ planReference, implementationResult });
  });

  test("requires a plan reference and review findings from review output", () => {
    expect(() => ReviewContextPacketSchema.parse({ ...completedPacket, reviewFindings: [finding] })).toThrow();
    expect(
      ReviewContextPacketSchema.parse({
        ...completedPacket,
        planReference,
        reviewFindings: [finding],
      }),
    ).toMatchObject({ planReference, reviewFindings: [finding] });
  });

  test("requires a plan reference from escalation resolution output", () => {
    expect(() => EscalationResolutionContextPacketSchema.parse(completedPacket)).toThrow();
    expect(EscalationResolutionContextPacketSchema.parse({ ...completedPacket, planReference })).toMatchObject({
      planReference,
    });
  });

  test("rejects model-supplied plan references from downstream stage results", () => {
    expect(() =>
      ImplementationStageResultSchema.parse({ ...completedPacket, planReference, implementationResult }),
    ).toThrow();
    expect(() => ReviewStageResultSchema.parse({ ...completedPacket, planReference, reviewFindings: [] })).toThrow();
    expect(() => EscalationResolutionStageResultSchema.parse({ ...completedPacket, planReference })).toThrow();
  });

  test("rejects duplicate review finding IDs", () => {
    expect(() =>
      ReviewContextPacketSchema.parse({
        ...completedPacket,
        planReference,
        reviewFindings: [finding, { ...finding, summary: "Same finding under another summary." }],
      }),
    ).toThrow(/Review finding ID must be unique/);
  });

  test("requires escalation evidence to contain a non-empty string", () => {
    const validEscalation = {
      reason: "Repository contradiction",
      evidence: ["src/invitations.ts:12"],
      affectedPlanStep: "validate-pending-invitation",
      decisionRequired: "Choose the supported contract.",
    };

    expect(() => EscalationSchema.parse({ ...validEscalation, evidence: [] })).toThrow();
    expect(() => EscalationSchema.parse({ ...validEscalation, evidence: [""] })).toThrow();
  });

  test("dedicated result schemas reject and do not advertise sibling stage fields", () => {
    const planPacket = { ...completedPacket, proposedPlan };
    const implementationPacket = { ...completedPacket, planReference, implementationResult };
    const reviewPacket = { ...completedPacket, planReference, reviewFindings: [finding] };
    const resolutionPacket = { ...completedPacket, planReference };

    expect(() => PrePlanContextPacketSchema.parse({ ...completedPacket, proposedPlan })).toThrow();
    expect(() => PlanContextPacketSchema.parse({ ...planPacket, implementationResult })).toThrow();
    expect(() =>
      ImplementationContextPacketSchema.parse({ ...implementationPacket, reviewFindings: [finding] }),
    ).toThrow();
    expect(() => ReviewContextPacketSchema.parse({ ...reviewPacket, proposedPlan })).toThrow();
    expect(() => EscalationResolutionContextPacketSchema.parse({ ...resolutionPacket, reviewFindings: [] })).toThrow();

    expect(Object.keys(z.toJSONSchema(PrePlanContextPacketSchema).properties ?? {})).not.toContain("proposedPlan");
    expect(Object.keys(z.toJSONSchema(PlanContextPacketSchema).properties ?? {})).not.toContain("implementationResult");
    expect(Object.keys(z.toJSONSchema(ImplementationContextPacketSchema).properties ?? {})).not.toContain(
      "reviewFindings",
    );
    expect(Object.keys(z.toJSONSchema(ReviewContextPacketSchema).properties ?? {})).not.toContain("proposedPlan");
    expect(Object.keys(z.toJSONSchema(EscalationResolutionContextPacketSchema).properties ?? {})).not.toContain(
      "reviewFindings",
    );
  });

  test("rejects malformed or extra telemetry and failure payload fields", () => {
    expect(() =>
      ContextAssembledEventPayloadSchema.parse({
        plan_version: 1,
        plan_digest: planReference.digest,
        serialized_bytes: 30,
        source_packet_count: 2,
        included_sections: ["approved_plan"],
        target_stage: "implement",
        unexpected: true,
      }),
    ).toThrow();
    expect(() =>
      ContextFailureEventPayloadSchema.parse({
        targetStage: "implement",
        reason: "Plan references differ.",
        expectedPlanReference: planReference,
        actualPlanReference: null,
        extra: "invalid",
      }),
    ).toThrow();
    expect(() =>
      ContextFailureEventPayloadSchema.parse({
        targetStage: "implement",
        reason: "",
        expectedPlanReference: planReference,
        actualPlanReference: null,
      }),
    ).toThrow();
  });

  test("rejects extra fields from each structured stage context", () => {
    expect(() =>
      PlanInputContextSchema.parse({
        targetStage: "plan",
        investigation: null,
        extra: "invalid",
      }),
    ).toThrow();
    expect(() =>
      PlanInputContextSchema.parse({
        targetStage: "plan",
        investigation: {
          summary: "Repository evidence was collected.",
          decisions: [],
          evidence: [],
          openQuestions: [],
          artifacts: [],
          extra: "invalid",
        },
      }),
    ).toThrow();
    expect(() =>
      ImplementationStageContextSchema.parse({
        targetStage: "implement",
        planReference,
        approvedPlan: proposedPlan,
        openStepIds: ["validate-pending-invitation"],
        unresolvedFindings: [],
        resolutionAdvice: null,
        extra: "invalid",
      }),
    ).toThrow();
    expect(() =>
      ReviewStageContextSchema.parse({
        targetStage: "review",
        planReference,
        plan: {
          version: proposedPlan.version,
          goal: proposedPlan.goal,
          scope: proposedPlan.scope,
          nonGoals: proposedPlan.nonGoals,
          constraints: proposedPlan.constraints,
          steps: proposedPlan.steps,
        },
        implementation: implementationResult,
        resolutionAdvice: null,
        extra: "invalid",
      }),
    ).toThrow();
    expect(() =>
      EscalationStageContextSchema.parse({
        targetStage: "resolve_escalation",
        planReference,
        approvedPlan: proposedPlan,
        affectedStepId: "validate-pending-invitation",
        contradictionEvidence: ["src/invitations.ts:12"],
        decisionRequired: "Decide whether duplicate invitations are allowed.",
        extra: "invalid",
      }),
    ).toThrow();
  });

  test("rejects extra fields from new result packet and nested result contracts", () => {
    expect(() => ContextPacketSchema.parse({ ...completedPacket, extra: "invalid" })).toThrow();
    expect(() => PlanContextPacketSchema.parse({ ...completedPacket, proposedPlan, extra: "invalid" })).toThrow();
    expect(() =>
      ImplementationContextPacketSchema.parse({
        ...completedPacket,
        planReference,
        implementationResult,
        extra: "invalid",
      }),
    ).toThrow();
    expect(() =>
      ReviewContextPacketSchema.parse({
        ...completedPacket,
        planReference,
        reviewFindings: [finding],
        extra: "invalid",
      }),
    ).toThrow();
    expect(() =>
      EscalationResolutionContextPacketSchema.parse({ ...completedPacket, planReference, extra: "invalid" }),
    ).toThrow();
    expect(() => ReviewFindingSchema.parse({ ...finding, extra: "invalid" })).toThrow();
    expect(() => ImplementationResultSchema.parse({ ...implementationResult, extra: "invalid" })).toThrow();
    expect(() =>
      ResolutionAdviceSchema.parse({
        decisions: ["Continue with the approved plan."],
        evidence: ["tests/invitations.test.ts"],
        extra: "invalid",
      }),
    ).toThrow();
  });

  test("rejects extra fields from metrics, stage input, and context union contracts", () => {
    const metrics = {
      serializedBytes: 30,
      sourcePacketCount: 2,
      includedSections: ["approved_plan"],
    };
    expect(() => ContextAssemblyMetricsSchema.parse({ ...metrics, extra: "invalid" })).toThrow();
    expect(() =>
      StageAttemptInputRecordSchema.parse({
        targetStage: "implement",
        planReference,
        context: metrics,
        extra: "invalid",
      }),
    ).toThrow();
    expect(() =>
      StageContextSchema.parse({
        targetStage: "plan",
        investigation: null,
        extra: "invalid",
      }),
    ).toThrow();
  });

  test("rejects malformed telemetry values", () => {
    const assembledEvent = {
      plan_version: 1,
      plan_digest: planReference.digest,
      serialized_bytes: 30,
      source_packet_count: 2,
      included_sections: ["approved_plan"],
      target_stage: "implement",
    };
    expect(() =>
      ContextAssembledEventPayloadSchema.parse({ ...assembledEvent, plan_digest: "sha256:not-a-digest" }),
    ).toThrow();
    expect(() => ContextAssembledEventPayloadSchema.parse({ ...assembledEvent, serialized_bytes: -1 })).toThrow();
    expect(() => ContextAssembledEventPayloadSchema.parse({ ...assembledEvent, source_packet_count: -1 })).toThrow();
    expect(() =>
      ContextAssemblyMetricsSchema.parse({
        serializedBytes: -1,
        sourcePacketCount: 0,
        includedSections: [],
      }),
    ).toThrow();
  });

  test("runs classification with Luna medium in a fresh read-only process", async () => {
    const requests: CodexProcessRequest[] = [];
    const events: string[] = [];
    const runner: CodexProcessRunner = {
      run: async (request, emitEvent) => {
        requests.push(request);
        emitEvent({ type: "thread.started" });
        return {
          finalOutput: JSON.stringify({
            taskType: "feature",
            scope: "local",
            ambiguity: 2,
            architectureRisk: 2,
            needsRepoResearch: true,
            securitySensitive: false,
            concurrencySensitive: false,
            irreversibleChange: false,
          }),
        };
      },
    };
    const executor = new CodexStageExecutor(runner, {}, (runId, event) => {
      events.push(`${runId}:${event.type}`);
    });

    const classification = await executor.classify({
      runId: "run-001",
      task: "add team invitations",
      repoPath: "/workspace/product",
    });

    expect(classification.scope).toBe("local");
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      model: "gpt-5.6-luna",
      effort: "medium",
      sandbox: "read-only",
      cwd: "/workspace/product",
    });
    expect(requests[0]?.prompt).toContain("Report task properties only");
    expect(events).toEqual(["run-001:thread.started"]);
  });

  test("attaches the authoritative plan reference after model output", async () => {
    const requests: CodexProcessRequest[] = [];
    const runner: CodexProcessRunner = {
      run: async (request) => {
        requests.push(request);
        return {
          finalOutput: JSON.stringify({
            outcome: "completed",
            summary: "Implementation finished.",
            decisions: [],
            evidence: ["Tests passed."],
            openQuestions: [],
            artifacts: ["src/invitations.ts"],
            escalation: null,
            implementationResult,
          }),
        };
      },
    };
    const executor = new CodexStageExecutor(runner);

    const packet = await executor.execute({
      runId: "run-002",
      task: "add team invitations",
      repoPath: "/workspace/product",
      stage: {
        kind: "implement",
        skill: "tdd",
        modelRole: "terra",
        effort: "high",
        access: "workspace-write",
      },
      classification: {
        taskType: "feature",
        scope: "medium",
        ambiguity: 4,
        architectureRisk: 5,
        needsRepoResearch: true,
        securitySensitive: false,
        concurrencySensitive: false,
        irreversibleChange: false,
      },
      stageContext: {
        targetStage: "implement",
        planReference,
        approvedPlan: proposedPlan,
        openStepIds: ["validate-pending-invitation"],
        unresolvedFindings: [],
        resolutionAdvice: null,
      },
    });

    expect(requests[0]).toMatchObject({
      model: "gpt-5.6-terra",
      effort: "high",
      sandbox: "workspace-write",
    });
    expect(requests[0]?.prompt).toContain("$tdd");
    expect(requests[0]?.prompt).toContain("Do not silently redesign");
    expect(requests[0]?.prompt).not.toContain("Pinned Plan Reference:");
    expect(requests[0]?.prompt).not.toContain("Copy this exact Pinned Plan Reference");
    const modelSchema = RootObjectJsonSchema.parse(JSON.parse(requests[0]?.outputSchemaJson ?? "{}"));
    expect(Object.keys(modelSchema.properties)).not.toContain("planReference");
    expect(modelSchema.required).not.toContain("planReference");
    expect(packet.planReference).toEqual(planReference);
  });

  test("requires structured findings from review stages", async () => {
    const requests: CodexProcessRequest[] = [];
    const runner: CodexProcessRunner = {
      run: async (request) => {
        requests.push(request);
        return {
          finalOutput: JSON.stringify({
            outcome: "completed",
            summary: "Review found one blocking issue.",
            decisions: [],
            evidence: ["src/invitations.ts:12"],
            openQuestions: [],
            artifacts: [],
            escalation: null,
            reviewFindings: [
              {
                id: "team-membership-check-missing",
                planStepId: "validate-pending-invitation",
                priority: "P1",
                summary: "Authorization is missing.",
                evidence: ["src/invitations.ts:12"],
                requiredChange: "Check team membership before creating an invitation.",
              },
            ],
          }),
        };
      },
    };
    const executor = new CodexStageExecutor(runner);

    const packet = await executor.execute({
      runId: "run-review",
      task: "review team invitations",
      repoPath: "/workspace/product",
      stage: {
        kind: "review",
        skill: "code-review",
        modelRole: "terra",
        effort: "high",
        access: "read-only",
      },
      classification: {
        taskType: "feature",
        scope: "local",
        ambiguity: 1,
        architectureRisk: 1,
        needsRepoResearch: false,
        securitySensitive: false,
        concurrencySensitive: false,
        irreversibleChange: false,
      },
      stageContext: {
        targetStage: "review",
        planReference,
        plan: {
          version: proposedPlan.version,
          goal: proposedPlan.goal,
          scope: proposedPlan.scope,
          nonGoals: proposedPlan.nonGoals,
          constraints: proposedPlan.constraints,
          steps: proposedPlan.steps,
        },
        implementation: implementationResult,
        resolutionAdvice: null,
      },
    });

    expect(packet.reviewFindings).toHaveLength(1);
    expect(requests[0]?.prompt).toContain("P0, P1, P2, or P3");
    expect(requests[0]?.prompt).toContain("P0, P1, and P2 require another implementation pass");
    expect(z.toJSONSchema(ReviewContextPacketSchema)).toMatchObject({
      required: expect.arrayContaining(["reviewFindings"]),
    });
    expect(JSON.parse(requests[0]?.outputSchemaJson ?? "{}")).toMatchObject({
      required: expect.arrayContaining(["reviewFindings"]),
    });
  });

  test("tells a revision implementation to resolve the latest blocking findings", async () => {
    const requests: CodexProcessRequest[] = [];
    const runner: CodexProcessRunner = {
      run: async (request) => {
        requests.push(request);
        return {
          finalOutput: JSON.stringify({
            outcome: "completed",
            summary: "Revision finished.",
            decisions: [],
            evidence: ["Tests passed."],
            openQuestions: [],
            artifacts: ["src/invitations.ts"],
            escalation: null,
            implementationResult,
          }),
        };
      },
    };
    const executor = new CodexStageExecutor(runner);

    await executor.execute({
      runId: "run-revision",
      task: "add team invitations",
      repoPath: "/workspace/product",
      stage: {
        kind: "implement",
        skill: "tdd",
        modelRole: "terra",
        effort: "high",
        access: "workspace-write",
      },
      classification: {
        taskType: "feature",
        scope: "local",
        ambiguity: 1,
        architectureRisk: 1,
        needsRepoResearch: false,
        securitySensitive: false,
        concurrencySensitive: false,
        irreversibleChange: false,
      },
      stageContext: {
        targetStage: "implement",
        planReference,
        approvedPlan: proposedPlan,
        openStepIds: ["validate-pending-invitation"],
        unresolvedFindings: [
          {
            id: "duplicate-invitation-check-missing",
            planStepId: "validate-pending-invitation",
            priority: "P2",
            summary: "Duplicate invitations are possible.",
            evidence: ["src/invitations.ts:12"],
            requiredChange: "Reject duplicate pending invitations.",
          },
        ],
        resolutionAdvice: null,
      },
    });

    expect(requests[0]?.prompt).toContain("This is a revision implementation pass");
    expect(requests[0]?.prompt).toContain("Reject duplicate pending invitations.");
  });

  test("renders the complete output-only planning boundary", async () => {
    const requests: CodexProcessRequest[] = [];
    const runner: CodexProcessRunner = {
      run: async (request) => {
        requests.push(request);
        return { finalOutput: JSON.stringify({ ...completedPacket, proposedPlan }) };
      },
    };
    const executor = new CodexStageExecutor(runner);

    await executor.execute({
      runId: "run-plan",
      task: "plan team invitations",
      repoPath: "/workspace/product",
      stage: {
        kind: "plan",
        skill: "to-spec",
        modelRole: "terra",
        effort: "high",
        access: "read-only",
      },
      classification: {
        taskType: "feature",
        scope: "local",
        ambiguity: 1,
        architectureRisk: 1,
        needsRepoResearch: true,
        securitySensitive: false,
        concurrencySensitive: false,
        irreversibleChange: false,
      },
      stageContext: {
        targetStage: "plan",
        investigation: {
          summary: "The repository owns invitations.",
          decisions: ["Use the invitation repository."],
          evidence: ["src/invitations.ts:12"],
          openQuestions: [],
          artifacts: ["src/invitations.ts"],
        },
      },
    });

    expect(requests[0]?.prompt).toStartWith("Codex Auto structured stage execution v1.\n\nTask: plan team invitations");
    expect(requests[0]?.prompt).not.toContain("Approved Plan Context:");
    expect(requests[0]?.prompt).not.toContain("Pinned Plan Reference:");
    expect(requests[0]?.prompt).toContain('Incremental Context: {"summary":"The repository owns invitations."');
    expect(requests[0]?.prompt).toContain("Planning is output-only, and the read-only sandbox is expected");
    expect(requests[0]?.prompt).toContain("Auto owns plan persistence and approval");
    expect(requests[0]?.prompt).toContain("Do not publish specifications or issues");
    expect(requests[0]?.prompt).toContain("Do not request issue-tracker integration");
    expect(requests[0]?.prompt).toContain("pause for user confirmation");
    expect(requests[0]?.prompt).toContain(
      "Do not escalate solely because workspace writes, issue publication, issue-tracker access, or immediate user confirmation are unavailable",
    );
    expect(JSON.parse(requests[0]?.outputSchemaJson ?? "{}")).toMatchObject({
      required: expect.arrayContaining(["proposedPlan"]),
    });
  });

  test("keeps the implementation prompt prefix stable while incremental context changes", async () => {
    const requests: CodexProcessRequest[] = [];
    const runner: CodexProcessRunner = {
      run: async (request) => {
        requests.push(request);
        return {
          finalOutput: JSON.stringify({
            ...completedPacket,
            implementationResult,
          }),
        };
      },
    };
    const executor = new CodexStageExecutor(runner);
    const baseRequest = {
      runId: "run-stable-prefix",
      task: "add team invitations",
      repoPath: "/workspace/product",
      stage: {
        kind: "implement" as const,
        skill: "tdd",
        modelRole: "terra" as const,
        effort: "high" as const,
        access: "workspace-write" as const,
      },
      classification: {
        taskType: "feature" as const,
        scope: "local" as const,
        ambiguity: 1,
        architectureRisk: 1,
        needsRepoResearch: false,
        securitySensitive: false,
        concurrencySensitive: false,
        irreversibleChange: false,
      },
    };

    await executor.execute({
      ...baseRequest,
      stageContext: {
        targetStage: "implement",
        planReference,
        approvedPlan: proposedPlan,
        openStepIds: ["validate-pending-invitation"],
        unresolvedFindings: [],
        resolutionAdvice: null,
      },
    });
    await executor.execute({
      ...baseRequest,
      stageContext: {
        targetStage: "implement",
        planReference,
        approvedPlan: proposedPlan,
        openStepIds: ["validate-pending-invitation"],
        unresolvedFindings: [finding],
        resolutionAdvice: null,
      },
    });

    const marker = "Incremental Context:";
    expect(requests[0]?.prompt.split(marker)[0]).toBe(requests[1]?.prompt.split(marker)[0]);
    expect(requests[0]?.prompt).toContain(`Approved Plan Context: ${JSON.stringify(proposedPlan)}`);
    expect(requests[1]?.prompt).toContain("duplicate-invitation-check-missing");
    expect(requests[1]?.prompt.split(finding.requiredChange)).toHaveLength(2);
    expect(requests[1]?.prompt).toContain("Implementation output must report cumulative completedStepIds");
    expect(requests[1]?.prompt).not.toContain("Prior Context Packets");
    const modelSchema = RootObjectJsonSchema.parse(JSON.parse(requests[1]?.outputSchemaJson ?? "{}"));
    expect(modelSchema.required).toContain("implementationResult");
    expect(modelSchema.required).not.toContain("planReference");
    expect(Object.keys(modelSchema.properties)).not.toContain("planReference");
  });
});
