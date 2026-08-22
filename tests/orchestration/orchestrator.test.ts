import { afterEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  PlanReferenceSchema,
  createPlanReference,
  type ApprovedPlan,
} from "../../src/features/context/approved-plan.ts";
import {
  ContextAssembledEventPayloadSchema,
  StageAttemptInputRecordSchema,
  type StageContext,
} from "../../src/features/context/stage-context.ts";
import {
  Orchestrator,
  type StageExecutionRequest,
  type StageExecutor,
} from "../../src/features/orchestration/orchestrator.ts";
import type { ContextPacket, Run } from "../../src/features/runs/run.ts";
import type { TaskClassification } from "../../src/features/routing/classification.ts";
import type { StageKind } from "../../src/features/routing/route-policy.ts";
import { SqliteRunLedger } from "../../src/infrastructure/sqlite/sqlite-run-ledger.ts";

const createdDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(createdDirectories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

const approvedPlan: ApprovedPlan = {
  version: 1,
  goal: "Ship a verified avatar field.",
  scope: ["Avatar persistence"],
  nonGoals: ["Redesign profiles"],
  constraints: ["Preserve the CLI"],
  steps: [
    {
      id: "persist-avatar",
      outcome: "The avatar is persisted.",
      acceptanceCriteria: ["The focused persistence test passes."],
    },
    {
      id: "verify-avatar",
      outcome: "The avatar flow is verified.",
      acceptanceCriteria: ["The avatar integration test passes."],
    },
  ],
  verificationCommands: ["bun test tests/avatar.test.ts"],
};

const planReference = createPlanReference(approvedPlan);
const mismatchedPlanReference = {
  version: 1 as const,
  digest: "sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
};

const localClassification: TaskClassification = {
  taskType: "feature",
  scope: "local",
  ambiguity: 1,
  architectureRisk: 1,
  needsRepoResearch: false,
  securitySensitive: false,
  concurrencySensitive: false,
  irreversibleChange: false,
};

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

function planPacket(overrides: Partial<ContextPacket> = {}): ContextPacket {
  return packet({ summary: "Plan completed.", proposedPlan: approvedPlan, ...overrides });
}

function implementationPacket(reference = planReference, completedStepIds = approvedPlan.steps.map((step) => step.id)) {
  return packet({
    summary: "Implementation completed.",
    planReference: reference,
    implementationResult: {
      completedStepIds,
      changedArtifacts: ["src/avatar.ts"],
      verificationEvidence: ["bun test tests/avatar.test.ts: exit 0"],
    },
  });
}

function reviewPacket(
  findings: Array<{ id: string; priority: "P0" | "P1" | "P2" | "P3" }> = [],
  reference = planReference,
): ContextPacket {
  return packet({
    summary: findings.length === 0 ? "Review passed." : "Review found blocking issues.",
    planReference: reference,
    reviewFindings: findings.map((finding) => ({
      id: finding.id,
      planStepId: "verify-avatar",
      priority: finding.priority,
      summary: `${finding.id} summary`,
      evidence: [`${finding.id} evidence`],
      requiredChange: `${finding.id} required change`,
    })),
  });
}

function investigationPacket(summary = "Latest repository investigation."): ContextPacket {
  return packet({
    summary,
    decisions: ["Use the profile repository."],
    evidence: ["src/profile-repository.ts:12"],
    openQuestions: ["Which error text is stable?"],
    artifacts: ["src/profile-repository.ts"],
  });
}

function escalationPacket(stage: StageKind): ContextPacket {
  return packet({
    outcome: "escalate",
    summary: `${stage} found a contradiction.`,
    evidence: ["Repository ownership contradicts the requested change."],
    escalation: {
      reason: "Repository contradiction",
      evidence: ["Repository ownership contradicts the requested change."],
      affectedPlanStep: "persist-avatar",
      decisionRequired: "Choose the supported owner.",
    },
    ...(stage === "plan" ? { proposedPlan: approvedPlan } : {}),
    ...(stage === "implement"
      ? {
          planReference,
          implementationResult: {
            completedStepIds: [],
            changedArtifacts: [],
            verificationEvidence: ["Repository contradiction stopped implementation."],
          },
        }
      : {}),
  });
}

function expectContext<T extends StageContext["targetStage"]>(
  request: StageExecutionRequest,
  targetStage: T,
): Extract<StageContext, { targetStage: T }> {
  expect(request.stageContext?.targetStage).toBe(targetStage);
  return request.stageContext as Extract<StageContext, { targetStage: T }>;
}

function defaultOutput(request: StageExecutionRequest): ContextPacket {
  switch (request.stage.kind) {
    case "plan":
      return planPacket();
    case "implement":
      return implementationPacket(expectContext(request, "implement").planReference);
    case "review":
      return reviewPacket([], expectContext(request, "review").planReference);
    case "resolve_escalation":
      return packet({
        decisions: ["Continue within the approved plan."],
        evidence: ["The approved owner is supported."],
        planReference: expectContext(request, "resolve_escalation").planReference,
      });
    default:
      return investigationPacket();
  }
}

function createLedger(path: string): SqliteRunLedger {
  return new SqliteRunLedger(path, {
    clock: () => "2026-08-22T10:00:00.000Z",
    createId: () => crypto.randomUUID(),
  });
}

describe("orchestrator structured stage context", () => {
  test("passes the latest investigation projection to planning and preserves manual approval across reopen", async () => {
    const directory = await mkdtemp(join(tmpdir(), "codex-auto-manual-context-"));
    createdDirectories.push(directory);
    const path = join(directory, "runs.sqlite");
    const firstLedger = createLedger(path);
    const contexts: StageContext[] = [];
    const executor: StageExecutor = {
      classify: async () => ({ ...localClassification, needsRepoResearch: true }),
      execute: async (request) => {
        if (request.stageContext !== null) contexts.push(request.stageContext);
        return defaultOutput(request);
      },
    };
    const run = firstLedger.createRun({
      task: "add an avatar field",
      repoPath: "/workspace/product",
      autoApprove: false,
    });
    const firstOrchestrator = new Orchestrator(firstLedger, executor, { createOwnerToken: () => "owner-manual-1" });

    const paused = await firstOrchestrator.process(run.id);

    expect(paused.status).toBe("awaiting_approval");
    expect(contexts).toContainEqual({
      targetStage: "plan",
      investigation: {
        summary: "Latest repository investigation.",
        decisions: ["Use the profile repository."],
        evidence: ["src/profile-repository.ts:12"],
        openQuestions: ["Which error text is stable?"],
        artifacts: ["src/profile-repository.ts"],
      },
    });
    firstLedger.approveRun(run.id);
    const pinnedBeforeClose = PlanReferenceSchema.parse(firstLedger.getRun(run.id)?.approvedPlanReference);
    firstLedger.close();

    const reopened = createLedger(path);
    const implementationContexts: StageContext[] = [];
    const resumedExecutor: StageExecutor = {
      ...executor,
      execute: async (request) => {
        if (request.stageContext !== null) implementationContexts.push(request.stageContext);
        return defaultOutput(request);
      },
    };
    const resumed = await new Orchestrator(reopened, resumedExecutor, {
      createOwnerToken: () => "owner-manual-2",
    }).process(run.id);

    expect(resumed.status).toBe("completed");
    expect(resumed.approvedPlanReference).toEqual(pinnedBeforeClose);
    expect(implementationContexts[0]).toMatchObject({
      targetStage: "implement",
      approvedPlan,
      planReference: pinnedBeforeClose,
      openStepIds: ["persist-avatar", "verify-avatar"],
    });
    reopened.close();
  });

  test("pins an automatic plan before implementation and records compact context for every stage", async () => {
    const directory = await mkdtemp(join(tmpdir(), "codex-auto-auto-context-"));
    createdDirectories.push(directory);
    const ledger = createLedger(join(directory, "runs.sqlite"));
    const calls: StageKind[] = [];
    let runId = "";
    const executor: StageExecutor = {
      classify: async () => {
        ledger.appendEvent({ runId, type: "codex.process", payload: JSON.stringify({ stage: "classify" }) });
        return { ...localClassification, needsRepoResearch: true };
      },
      execute: async (request) => {
        calls.push(request.stage.kind);
        ledger.appendEvent({ runId, type: "codex.process", payload: JSON.stringify({ stage: request.stage.kind }) });
        if (request.stage.kind === "implement") {
          expect(ledger.getRun(runId)).toMatchObject({
            implementationApproved: true,
            approvedPlan,
            approvedPlanReference: planReference,
          });
          expect(expectContext(request, "implement")).toMatchObject({
            approvedPlan,
            planReference,
            openStepIds: ["persist-avatar", "verify-avatar"],
          });
        }
        return defaultOutput(request);
      },
    };
    const run = ledger.createRun({ task: "auto add avatar", repoPath: "/workspace/product", autoApprove: true });
    runId = run.id;

    const completed = await new Orchestrator(ledger, executor, { createOwnerToken: () => "owner-auto" }).process(
      run.id,
    );

    expect(completed.status).toBe("completed");
    expect(calls).toEqual(["investigate", "plan", "implement", "review"]);
    const attempts = ledger.listStageAttempts(run.id);
    const inputRecords = attempts.map((attempt) => StageAttemptInputRecordSchema.parse(JSON.parse(attempt.input)));
    expect(inputRecords[0]).toEqual({
      targetStage: "classify",
      planReference: null,
      context: { serializedBytes: 0, sourcePacketCount: 0, includedSections: [] },
    });
    expect(inputRecords[1]).toEqual({
      targetStage: "investigate",
      planReference: null,
      context: { serializedBytes: 0, sourcePacketCount: 0, includedSections: [] },
    });
    expect(attempts.every((attempt) => !attempt.input.includes("auto add avatar"))).toBe(true);
    const events = ledger.listEvents(run.id);
    const assembledEvents = events.filter((event) => event.type === "context.assembled");
    expect(assembledEvents).toHaveLength(attempts.length);
    for (const event of assembledEvents) ContextAssembledEventPayloadSchema.parse(JSON.parse(event.payload));
    for (const processEvent of events.filter((event) => event.type === "codex.process")) {
      const stage = JSON.parse(processEvent.payload).stage;
      expect(
        events.some(
          (event) =>
            event.id < processEvent.id &&
            event.type === "context.assembled" &&
            ContextAssembledEventPayloadSchema.parse(JSON.parse(event.payload)).target_stage === stage,
        ),
      ).toBe(true);
    }
    ledger.close();
  });

  test("resumes at implementation after a crash immediately following atomic automatic approval", async () => {
    const directory = await mkdtemp(join(tmpdir(), "codex-auto-atomic-auto-approval-"));
    createdDirectories.push(directory);
    const path = join(directory, "runs.sqlite");
    class CrashAfterApprovalLedger extends SqliteRunLedger {
      crashAfterApproval = true;

      override pinOwnedApprovedPlan(
        id: string,
        ownerToken: string,
        proposed: ApprovedPlan,
        nextStageIndex: number,
        latestPlanPacket: ContextPacket,
      ): boolean {
        const pinned = super.pinOwnedApprovedPlan(id, ownerToken, proposed, nextStageIndex, latestPlanPacket);
        if (pinned && this.crashAfterApproval) {
          this.crashAfterApproval = false;
          throw new Error("simulated crash after atomic approval");
        }
        return pinned;
      }
    }
    const first = new CrashAfterApprovalLedger(path, {
      clock: () => "2026-08-22T10:00:00.000Z",
      createId: () => crypto.randomUUID(),
    });
    const firstCalls: StageKind[] = [];
    const initialExecutor: StageExecutor = {
      classify: async () => localClassification,
      execute: async (request) => {
        firstCalls.push(request.stage.kind);
        return defaultOutput(request);
      },
    };
    const run = first.createRun({
      task: "survive auto approval crash",
      repoPath: "/workspace/product",
      autoApprove: true,
    });

    await expect(
      new Orchestrator(first, initialExecutor, { createOwnerToken: () => "owner-before-crash" }).process(run.id),
    ).rejects.toThrow("simulated crash after atomic approval");
    expect(firstCalls).toEqual(["plan"]);
    expect(first.getRun(run.id)).toMatchObject({
      status: "running",
      currentStageIndex: 1,
      implementationApproved: true,
      latestPacket: planPacket(),
      approvedPlan,
    });
    first.close();

    const reopened = createLedger(path);
    const resumedCalls: StageKind[] = [];
    const differentPlan: ApprovedPlan = { ...approvedPlan, goal: "A digest that must never be considered." };
    const resumedExecutor: StageExecutor = {
      classify: async () => localClassification,
      execute: async (request) => {
        resumedCalls.push(request.stage.kind);
        if (request.stage.kind === "plan") return planPacket({ proposedPlan: differentPlan });
        return defaultOutput(request);
      },
    };

    const completed = await new Orchestrator(reopened, resumedExecutor, {
      createOwnerToken: () => "owner-after-crash",
    }).process(run.id);

    expect(completed.status).toBe("completed");
    expect(resumedCalls).toEqual(["implement", "review"]);
    expect(completed.approvedPlan).toEqual(approvedPlan);
    reopened.close();
  });

  test("uses only the latest blocking review and permits a third implementation pass", async () => {
    const directory = await mkdtemp(join(tmpdir(), "codex-auto-review-loop-"));
    createdDirectories.push(directory);
    const ledger = createLedger(join(directory, "runs.sqlite"));
    const calls: StageKind[] = [];
    const implementationContexts: Array<Extract<StageContext, { targetStage: "implement" }>> = [];
    const reviewContexts: Array<Extract<StageContext, { targetStage: "review" }>> = [];
    let reviewCalls = 0;
    const executor: StageExecutor = {
      classify: async () => localClassification,
      execute: async (request) => {
        calls.push(request.stage.kind);
        if (request.stage.kind === "implement") {
          implementationContexts.push(expectContext(request, "implement"));
          return implementationPacket(expectContext(request, "implement").planReference);
        }
        if (request.stage.kind === "review") {
          reviewContexts.push(expectContext(request, "review"));
          reviewCalls += 1;
          return reviewCalls === 1
            ? reviewPacket([{ id: "first-blocker", priority: "P1" }])
            : reviewCalls === 2
              ? reviewPacket([{ id: "second-blocker", priority: "P2" }])
              : reviewPacket();
        }
        return defaultOutput(request);
      },
    };
    const run = ledger.createRun({ task: "loop through review", repoPath: "/workspace/product", autoApprove: true });

    const completed = await new Orchestrator(ledger, executor, { createOwnerToken: () => "owner-loop" }).process(
      run.id,
    );

    expect(completed.status).toBe("completed");
    expect(calls).toEqual(["plan", "implement", "review", "implement", "review", "implement", "review"]);
    expect(implementationContexts[1]?.unresolvedFindings.map((item) => item.id)).toEqual(["first-blocker"]);
    expect(implementationContexts[2]?.unresolvedFindings.map((item) => item.id)).toEqual(["second-blocker"]);
    expect(reviewContexts[0]?.implementation.completedStepIds).toEqual(["persist-avatar", "verify-avatar"]);
    expect(reviewContexts[0]?.plan.steps[0]?.acceptanceCriteria).toEqual(["The focused persistence test passes."]);
    ledger.close();
  });

  test.each(["investigate", "plan"] as const)(
    "sends pre-approval %s escalation directly to a human",
    async (targetStage) => {
      const directory = await mkdtemp(join(tmpdir(), "codex-auto-preapproval-escalation-"));
      createdDirectories.push(directory);
      const ledger = createLedger(join(directory, "runs.sqlite"));
      const calls: StageKind[] = [];
      const executor: StageExecutor = {
        classify: async () => ({ ...localClassification, needsRepoResearch: targetStage === "investigate" }),
        execute: async (request) => {
          calls.push(request.stage.kind);
          return request.stage.kind === targetStage ? escalationPacket(targetStage) : defaultOutput(request);
        },
      };
      const run = ledger.createRun({
        task: "contradict before approval",
        repoPath: "/workspace/product",
        autoApprove: true,
      });

      const result = await new Orchestrator(ledger, executor, {
        createOwnerToken: () => `owner-${targetStage}`,
      }).process(run.id);

      expect(result.status).toBe("needs_decision");
      expect(calls).toEqual([targetStage]);
      expect(ledger.listStageAttempts(run.id).some((attempt) => attempt.kind === "resolve_escalation")).toBe(false);
      ledger.close();
    },
  );

  test("uses resolution advice only for the directly resumed implementation attempt", async () => {
    const directory = await mkdtemp(join(tmpdir(), "codex-auto-resolution-advice-"));
    createdDirectories.push(directory);
    const ledger = createLedger(join(directory, "runs.sqlite"));
    const implementationContexts: Array<Extract<StageContext, { targetStage: "implement" }>> = [];
    const reviewContexts: Array<Extract<StageContext, { targetStage: "review" }>> = [];
    let implementationCalls = 0;
    let reviewCalls = 0;
    const executor: StageExecutor = {
      classify: async () => localClassification,
      execute: async (request) => {
        if (request.stage.kind === "implement") {
          implementationContexts.push(expectContext(request, "implement"));
          implementationCalls += 1;
          if (implementationCalls === 1) return escalationPacket("implement");
          return implementationPacket(expectContext(request, "implement").planReference);
        }
        if (request.stage.kind === "review") {
          reviewContexts.push(expectContext(request, "review"));
          reviewCalls += 1;
          return reviewCalls === 1 ? reviewPacket([{ id: "after-resolution", priority: "P1" }]) : reviewPacket();
        }
        return defaultOutput(request);
      },
    };
    const run = ledger.createRun({
      task: "resolve plan contradiction",
      repoPath: "/workspace/product",
      autoApprove: true,
    });

    const result = await new Orchestrator(ledger, executor, { createOwnerToken: () => "owner-resolution" }).process(
      run.id,
    );

    expect(result.status).toBe("completed");
    expect(implementationContexts[1]?.resolutionAdvice).toEqual({
      decisions: ["Continue within the approved plan."],
      evidence: ["The approved owner is supported."],
    });
    expect(implementationContexts[2]?.resolutionAdvice).toBeNull();
    expect(reviewContexts[0]?.resolutionAdvice).toBeNull();
    expect(result.approvedPlan).toEqual(approvedPlan);
    ledger.close();
  });

  test("does not launch implementation when the approved plan is missing", async () => {
    const directory = await mkdtemp(join(tmpdir(), "codex-auto-plan-preflight-"));
    createdDirectories.push(directory);
    class PreflightLedger extends SqliteRunLedger {
      exposeFailure = false;

      override getRun(id: string): Run | null {
        const run = super.getRun(id);
        if (!this.exposeFailure || run === null) return run;
        return { ...run, approvedPlan: null, approvedPlanReference: null };
      }
    }
    const ledger = new PreflightLedger(join(directory, "runs.sqlite"), { createId: () => crypto.randomUUID() });
    const calls: StageKind[] = [];
    const executor: StageExecutor = {
      classify: async () => localClassification,
      execute: async (request) => {
        calls.push(request.stage.kind);
        return defaultOutput(request);
      },
    };
    const run = ledger.createRun({
      task: "manual plan preflight",
      repoPath: "/workspace/product",
      autoApprove: false,
    });
    const orchestrator = new Orchestrator(ledger, executor, { createOwnerToken: () => "owner-preflight" });
    expect((await orchestrator.process(run.id)).status).toBe("awaiting_approval");
    ledger.approveRun(run.id);
    ledger.exposeFailure = true;

    const result = await orchestrator.process(run.id);

    expect(result.status).toBe("needs_decision");
    expect(calls).toEqual(["plan"]);
    expect(ledger.listEvents(run.id).at(-1)?.type).toBe("context.approved_plan_missing");
    ledger.close();
  });

  test("reads a persisted plan digest mismatch and routes it to needs_decision", async () => {
    const directory = await mkdtemp(join(tmpdir(), "codex-auto-persisted-plan-mismatch-"));
    createdDirectories.push(directory);
    const path = join(directory, "runs.sqlite");
    const first = createLedger(path);
    const calls: StageKind[] = [];
    const executor: StageExecutor = {
      classify: async () => localClassification,
      execute: async (request) => {
        calls.push(request.stage.kind);
        return defaultOutput(request);
      },
    };
    const run = first.createRun({
      task: "persisted plan mismatch",
      repoPath: "/workspace/product",
      autoApprove: false,
    });
    expect(
      (await new Orchestrator(first, executor, { createOwnerToken: () => "owner-mismatch-1" }).process(run.id)).status,
    ).toBe("awaiting_approval");
    first.approveRun(run.id);
    first.close();

    const database = new Database(path);
    database
      .query<void, [string, string]>("UPDATE runs SET approved_plan_digest = ? WHERE id = ?")
      .run(mismatchedPlanReference.digest, run.id);
    database.close();
    const reopened = createLedger(path);

    const result = await new Orchestrator(reopened, executor, {
      createOwnerToken: () => "owner-mismatch-2",
    }).process(run.id);

    expect(result.status).toBe("needs_decision");
    expect(calls).toEqual(["plan"]);
    expect(reopened.listEvents(run.id).at(-1)?.type).toBe("context.plan_mismatch");
    reopened.close();
  });

  test.each(["implement", "review"] as const)("fails stale %s output without advancing", async (staleStage) => {
    const directory = await mkdtemp(join(tmpdir(), "codex-auto-stale-result-"));
    createdDirectories.push(directory);
    const ledger = createLedger(join(directory, "runs.sqlite"));
    const calls: StageKind[] = [];
    const executor: StageExecutor = {
      classify: async () => localClassification,
      execute: async (request) => {
        calls.push(request.stage.kind);
        if (request.stage.kind === "implement") {
          return implementationPacket(staleStage === "implement" ? mismatchedPlanReference : planReference);
        }
        if (request.stage.kind === "review") return reviewPacket([], mismatchedPlanReference);
        return defaultOutput(request);
      },
    };
    const run = ledger.createRun({
      task: "reject stale stage output",
      repoPath: "/workspace/product",
      autoApprove: true,
    });

    const result = await new Orchestrator(ledger, executor, {
      createOwnerToken: () => `owner-stale-${staleStage}`,
    }).process(run.id);

    expect(result.status).toBe("needs_decision");
    expect(calls).toEqual(staleStage === "implement" ? ["plan", "implement"] : ["plan", "implement", "review"]);
    expect(ledger.listStageAttempts(run.id).at(-1)).toMatchObject({ kind: staleStage, status: "failed" });
    expect(ledger.listEvents(run.id).at(-1)?.type).toBe("context.stale_result");
    expect(result.currentStageIndex).toBe(staleStage === "implement" ? 1 : 2);
    ledger.close();
  });

  test.each(["implement", "review"] as const)(
    "rejects %s escalation for an absent approved step before persistence or resolution",
    async (targetStage) => {
      const directory = await mkdtemp(join(tmpdir(), "codex-auto-invalid-escalation-step-"));
      createdDirectories.push(directory);
      const ledger = createLedger(join(directory, "runs.sqlite"));
      const calls: StageKind[] = [];
      const executor: StageExecutor = {
        classify: async () => localClassification,
        execute: async (request) => {
          calls.push(request.stage.kind);
          if (request.stage.kind !== targetStage) return defaultOutput(request);
          const validShape =
            targetStage === "implement"
              ? implementationPacket(expectContext(request, "implement").planReference, [])
              : reviewPacket([], expectContext(request, "review").planReference);
          return packet({
            ...validShape,
            outcome: "escalate",
            summary: `${targetStage} referenced an absent plan step.`,
            escalation: {
              reason: "Repository contradiction",
              evidence: ["Repository evidence"],
              affectedPlanStep: "absent-step",
              decisionRequired: "Choose a supported step.",
            },
          });
        },
      };
      const run = ledger.createRun({
        task: "reject an invalid escalation step",
        repoPath: "/workspace/product",
        autoApprove: true,
      });

      const result = await new Orchestrator(ledger, executor, {
        createOwnerToken: () => `owner-invalid-step-${targetStage}`,
      }).process(run.id);

      expect(result.status).toBe("needs_decision");
      expect(calls).not.toContain("resolve_escalation");
      expect(ledger.listStageAttempts(run.id).at(-1)).toMatchObject({
        kind: targetStage,
        status: "failed",
        output: null,
        error: expect.stringContaining("invalid structured output"),
      });
      ledger.close();
    },
  );

  test("rejects escalation with empty evidence before persistence or resolution", async () => {
    const directory = await mkdtemp(join(tmpdir(), "codex-auto-empty-escalation-evidence-"));
    createdDirectories.push(directory);
    const ledger = createLedger(join(directory, "runs.sqlite"));
    const calls: StageKind[] = [];
    const executor: StageExecutor = {
      classify: async () => localClassification,
      execute: async (request) => {
        calls.push(request.stage.kind);
        if (request.stage.kind !== "implement") return defaultOutput(request);
        return packet({
          ...implementationPacket(expectContext(request, "implement").planReference, []),
          outcome: "escalate",
          escalation: {
            reason: "Repository contradiction",
            evidence: [],
            affectedPlanStep: "persist-avatar",
            decisionRequired: "Choose the supported owner.",
          },
        });
      },
    };
    const run = ledger.createRun({
      task: "reject empty escalation evidence",
      repoPath: "/workspace/product",
      autoApprove: true,
    });

    const result = await new Orchestrator(ledger, executor, {
      createOwnerToken: () => "owner-empty-evidence",
    }).process(run.id);

    expect(result.status).toBe("needs_decision");
    expect(calls).toEqual(["plan", "implement"]);
    expect(ledger.listStageAttempts(run.id).at(-1)).toMatchObject({
      kind: "implement",
      status: "failed",
      output: null,
      error: expect.stringContaining("invalid structured output"),
    });
    ledger.close();
  });

  test("records a failed classifier attempt", async () => {
    const directory = await mkdtemp(join(tmpdir(), "codex-auto-classifier-failure-"));
    createdDirectories.push(directory);
    const ledger = createLedger(join(directory, "runs.sqlite"));
    const executor: StageExecutor = {
      classify: async () => {
        throw new Error("Classifier process failed.");
      },
      execute: async (request) => defaultOutput(request),
    };
    const run = ledger.createRun({ task: "classify this task", repoPath: "/workspace/product", autoApprove: false });

    expect(new Orchestrator(ledger, executor).process(run.id)).rejects.toThrow();
    expect(ledger.getRun(run.id)?.status).toBe("failed");
    expect(ledger.listStageAttempts(run.id)).toMatchObject([{ kind: "classify", status: "failed" }]);
    ledger.close();
  });

  test("aborts a worker that loses its lease and fences late stage writes", async () => {
    const directory = await mkdtemp(join(tmpdir(), "codex-auto-context-fencing-"));
    createdDirectories.push(directory);
    let now = "2026-08-22T10:00:00.000Z";
    const ledger = new (class extends SqliteRunLedger {
      override renewClaim(id: string, _ownerToken: string, _leaseExpiresAt: string): boolean {
        now = "2026-08-22T10:01:00.000Z";
        super.claimRun(id, "owner-b", "2026-08-22T10:06:00.000Z");
        return false;
      }
    })(join(directory, "runs.sqlite"), {
      clock: () => now,
      createId: () => crypto.randomUUID(),
    });
    const executor: StageExecutor = {
      classify: async () => localClassification,
      execute: async (request, signal) => {
        if (request.stage.kind === "plan") {
          if (signal === undefined) throw new Error("A lease signal is required.");
          await new Promise<void>((_resolve, reject) => {
            signal.addEventListener("abort", () => reject(new Error("Lease lost.")), { once: true });
          });
        }
        return defaultOutput(request);
      },
    };
    const run = ledger.createRun({ task: "test lease fencing", repoPath: "/workspace/product", autoApprove: true });
    const orchestrator = new Orchestrator(ledger, executor, {
      clock: () => now,
      createOwnerToken: () => "owner-a",
      leaseDurationMs: 1,
      heartbeatIntervalMs: 5,
    });

    expect(orchestrator.process(run.id)).rejects.toThrow();
    expect(ledger.getRun(run.id)?.status).toBe("created");
    expect(ledger.listStageAttempts(run.id).at(-1)?.status).toBe("interrupted");
    ledger.close();
  });
});
