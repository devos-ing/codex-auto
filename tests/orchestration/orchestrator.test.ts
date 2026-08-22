import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { ContextPacket } from "../../src/features/runs/run.ts";
import type { StageKind } from "../../src/features/routing/route-policy.ts";
import { Orchestrator, type StageExecutor } from "../../src/features/orchestration/orchestrator.ts";
import { SqliteRunLedger } from "../../src/infrastructure/sqlite/sqlite-run-ledger.ts";

const createdDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(createdDirectories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

function completedPacket(stage: StageKind): ContextPacket {
  return {
    outcome: "completed",
    summary: `${stage} finished`,
    decisions: [],
    evidence: [`${stage} evidence`],
    openQuestions: [],
    artifacts: [],
    escalation: null,
  };
}

function reviewPacket(priority: "P0" | "P1" | "P2" | "P3"): ContextPacket {
  return {
    ...completedPacket("review"),
    reviewFindings: [
      {
        priority,
        summary: `${priority} review finding`,
        evidence: ["tests/review-target.test.ts:42"],
        requiredChange: `Resolve the ${priority} finding.`,
      },
    ],
  };
}

describe("orchestrator", () => {
  test("pauses before workspace writes and resumes after approval", async () => {
    const directory = await mkdtemp(join(tmpdir(), "codex-auto-orchestrator-"));
    createdDirectories.push(directory);
    const ledger = new SqliteRunLedger(join(directory, "runs.sqlite"), {
      clock: () => "2026-08-20T10:00:00.000Z",
      createId: () => crypto.randomUUID(),
    });
    const calls: StageKind[] = [];
    const executor: StageExecutor = {
      classify: async () => ({
        taskType: "feature",
        scope: "local",
        ambiguity: 2,
        architectureRisk: 2,
        needsRepoResearch: true,
        securitySensitive: false,
        concurrencySensitive: false,
        irreversibleChange: false,
      }),
      execute: async (request) => {
        calls.push(request.stage.kind);
        return completedPacket(request.stage.kind);
      },
    };
    const orchestrator = new Orchestrator(ledger, executor, {
      clock: () => "2026-08-20T10:00:00.000Z",
      createOwnerToken: () => "owner-001",
    });
    const run = ledger.createRun({
      task: "add an avatar field",
      repoPath: "/workspace/product",
      autoApprove: false,
    });

    const paused = await orchestrator.process(run.id);

    expect(paused.status).toBe("awaiting_approval");
    expect(paused.currentStageIndex).toBe(2);
    expect(calls).toEqual(["investigate", "plan"]);

    ledger.approveRun(run.id);
    const completed = await orchestrator.process(run.id);

    expect(completed.status).toBe("completed");
    expect(calls).toEqual(["investigate", "plan", "implement", "review"]);
    expect(ledger.listStageAttempts(run.id).map((attempt) => attempt.kind)).toEqual(["classify", ...calls]);
    ledger.close();
  });

  test("records a failed classifier attempt and failed run state", async () => {
    const directory = await mkdtemp(join(tmpdir(), "codex-auto-classifier-failure-"));
    createdDirectories.push(directory);
    const ledger = new SqliteRunLedger(join(directory, "runs.sqlite"), {
      clock: () => "2026-08-20T10:00:00.000Z",
      createId: () => crypto.randomUUID(),
    });
    const executor: StageExecutor = {
      classify: async () => {
        throw new Error("Classifier process failed.");
      },
      execute: async (request) => completedPacket(request.stage.kind),
    };
    const orchestrator = new Orchestrator(ledger, executor);
    const run = ledger.createRun({
      task: "classify this task",
      repoPath: "/workspace/product",
      autoApprove: false,
    });

    expect(orchestrator.process(run.id)).rejects.toThrow();
    expect(ledger.getRun(run.id)?.status).toBe("failed");
    expect(ledger.listStageAttempts(run.id)).toMatchObject([{ kind: "classify", status: "failed" }]);
    ledger.close();
  });

  test("routes a stage escalation to Sol and resumes the interrupted stage", async () => {
    const directory = await mkdtemp(join(tmpdir(), "codex-auto-escalation-"));
    createdDirectories.push(directory);
    const ledger = new SqliteRunLedger(join(directory, "runs.sqlite"), {
      clock: () => "2026-08-20T10:00:00.000Z",
      createId: () => crypto.randomUUID(),
    });
    const calls: StageKind[] = [];
    let implementationCalls = 0;
    const executor: StageExecutor = {
      classify: async () => ({
        taskType: "feature",
        scope: "local",
        ambiguity: 1,
        architectureRisk: 1,
        needsRepoResearch: false,
        securitySensitive: false,
        concurrencySensitive: false,
        irreversibleChange: false,
      }),
      execute: async (request) => {
        calls.push(request.stage.kind);
        if (request.stage.kind === "implement") {
          implementationCalls += 1;
          if (implementationCalls === 1) {
            return {
              outcome: "escalate",
              summary: "The plan conflicts with a repository invariant.",
              decisions: [],
              evidence: ["The write path has two owners."],
              openQuestions: [],
              artifacts: [],
              escalation: {
                reason: "Architectural contradiction",
                evidence: ["The write path has two owners."],
                affectedPlanStep: "Implement the write path",
                decisionRequired: "Choose one owner.",
              },
            };
          }
        }
        return completedPacket(request.stage.kind);
      },
    };
    const orchestrator = new Orchestrator(ledger, executor, {
      clock: () => "2026-08-20T10:00:00.000Z",
      createOwnerToken: () => "owner-002",
    });
    const run = ledger.createRun({
      task: "add an avatar field",
      repoPath: "/workspace/product",
      autoApprove: true,
    });

    const completed = await orchestrator.process(run.id);

    expect(completed.status).toBe("completed");
    expect(calls).toEqual(["plan", "implement", "resolve_escalation", "implement", "review"]);
    const escalationAttempt = ledger.listStageAttempts(run.id).find((attempt) => attempt.kind === "resolve_escalation");
    expect(escalationAttempt?.plan).toMatchObject({
      modelRole: "sol",
      effort: "high",
      skill: "cto",
    });
    ledger.close();
  });

  test.each(["P0", "P1", "P2"] as const)(
    "returns a %s review finding to implementation with durable bounded context",
    async (priority) => {
      const directory = await mkdtemp(join(tmpdir(), "codex-auto-review-revision-"));
      createdDirectories.push(directory);
      const ledger = new SqliteRunLedger(join(directory, "runs.sqlite"), {
        clock: () => "2026-08-20T10:00:00.000Z",
        createId: () => crypto.randomUUID(),
      });
      const calls: StageKind[] = [];
      let implementationCalls = 0;
      let reviewCalls = 0;
      let runId = "";
      const executor: StageExecutor = {
        classify: async () => ({
          taskType: "bug",
          scope: "local",
          ambiguity: 1,
          architectureRisk: 1,
          needsRepoResearch: false,
          securitySensitive: false,
          concurrencySensitive: false,
          irreversibleChange: false,
        }),
        execute: async (request) => {
          calls.push(request.stage.kind);
          if (request.stage.kind === "implement") {
            implementationCalls += 1;
            if (implementationCalls > 1) {
              expect(ledger.getRun(runId)).toMatchObject({
                status: "running",
                currentStageIndex: 1,
                latestPacket: { reviewFindings: [{ priority }] },
              });
              expect(request.priorPackets).toHaveLength(3);
              expect(request.priorPackets.at(-1)).toMatchObject({
                reviewFindings: [{ priority, requiredChange: `Resolve the ${priority} finding.` }],
              });
            }
          }
          if (request.stage.kind === "review") {
            reviewCalls += 1;
            return reviewCalls <= 2 ? reviewPacket(priority) : { ...completedPacket("review"), reviewFindings: [] };
          }
          return completedPacket(request.stage.kind);
        },
      };
      const orchestrator = new Orchestrator(ledger, executor, {
        clock: () => "2026-08-20T10:00:00.000Z",
        createOwnerToken: () => `owner-${priority}`,
      });
      const run = ledger.createRun({
        task: `resolve a ${priority} review finding`,
        repoPath: "/workspace/product",
        autoApprove: true,
      });
      runId = run.id;

      const completed = await orchestrator.process(run.id);

      expect(completed.status).toBe("completed");
      expect(calls).toEqual(["plan", "implement", "review", "implement", "review", "implement", "review"]);
      expect(ledger.listStageAttempts(run.id).map((attempt) => attempt.kind)).toEqual(["classify", ...calls]);
      ledger.close();
    },
  );

  test("does not revise a P3-only review", async () => {
    const directory = await mkdtemp(join(tmpdir(), "codex-auto-review-advisory-"));
    createdDirectories.push(directory);
    const ledger = new SqliteRunLedger(join(directory, "runs.sqlite"), {
      clock: () => "2026-08-20T10:00:00.000Z",
      createId: () => crypto.randomUUID(),
    });
    const calls: StageKind[] = [];
    const executor: StageExecutor = {
      classify: async () => ({
        taskType: "bug",
        scope: "local",
        ambiguity: 1,
        architectureRisk: 1,
        needsRepoResearch: false,
        securitySensitive: false,
        concurrencySensitive: false,
        irreversibleChange: false,
      }),
      execute: async (request) => {
        calls.push(request.stage.kind);
        return request.stage.kind === "review" ? reviewPacket("P3") : completedPacket(request.stage.kind);
      },
    };
    const orchestrator = new Orchestrator(ledger, executor, {
      clock: () => "2026-08-20T10:00:00.000Z",
      createOwnerToken: () => "owner-p3",
    });
    const run = ledger.createRun({
      task: "keep an advisory review finding",
      repoPath: "/workspace/product",
      autoApprove: true,
    });

    const completed = await orchestrator.process(run.id);

    expect(completed.status).toBe("completed");
    expect(calls).toEqual(["plan", "implement", "review"]);
    ledger.close();
  });

  test("aborts a worker that loses its lease and fences its late writes", async () => {
    const directory = await mkdtemp(join(tmpdir(), "codex-auto-fencing-"));
    createdDirectories.push(directory);
    let now = "2026-08-20T10:00:00.000Z";
    const ledger = new (class extends SqliteRunLedger {
      override renewClaim(id: string, _ownerToken: string, _leaseExpiresAt: string): boolean {
        now = "2026-08-20T10:01:00.000Z";
        super.claimRun(id, "owner-b", "2026-08-20T10:06:00.000Z");
        return false;
      }
    })(join(directory, "runs.sqlite"), {
      clock: () => now,
      createId: () => crypto.randomUUID(),
    });
    const executor: StageExecutor = {
      classify: async () => ({
        taskType: "feature",
        scope: "local",
        ambiguity: 1,
        architectureRisk: 1,
        needsRepoResearch: false,
        securitySensitive: false,
        concurrencySensitive: false,
        irreversibleChange: false,
      }),
      execute: async (request, signal) => {
        if (request.stage.kind === "plan") {
          if (signal === undefined) throw new Error("A lease signal is required.");
          await new Promise<void>((_resolve, reject) => {
            signal.addEventListener("abort", () => reject(new Error("Lease lost.")), { once: true });
          });
        }
        return completedPacket(request.stage.kind);
      },
    };
    const orchestrator = new Orchestrator(ledger, executor, {
      clock: () => now,
      createOwnerToken: () => "owner-a",
      leaseDurationMs: 1,
      heartbeatIntervalMs: 5,
    });
    const run = ledger.createRun({
      task: "test lease fencing",
      repoPath: "/workspace/product",
      autoApprove: true,
    });

    expect(orchestrator.process(run.id)).rejects.toThrow();

    expect(ledger.getRun(run.id)?.status).toBe("created");
    expect(ledger.listStageAttempts(run.id).at(-1)?.status).toBe("interrupted");
    ledger.close();
  });
});
