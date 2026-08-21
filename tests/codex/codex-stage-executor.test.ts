import { describe, expect, test } from "bun:test";
import { z } from "zod";
import { ContextPacketSchema } from "../../src/features/runs/run.ts";
import type { CodexProcessRequest } from "../../src/infrastructure/codex/codex-process.ts";
import {
  CodexStageExecutor,
  type CodexProcessRunner,
} from "../../src/infrastructure/codex/codex-stage-executor.ts";

describe("Codex stage executor", () => {
  test("publishes a root-object schema for structured stage output", () => {
    const schema = z.toJSONSchema(ContextPacketSchema);

    expect(schema).toMatchObject({ type: "object" });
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

  test("injects the selected skill and workspace access into implementation", async () => {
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
          }),
        };
      },
    };
    const executor = new CodexStageExecutor(runner);

    await executor.execute({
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
      priorPackets: [],
    });

    expect(requests[0]).toMatchObject({
      model: "gpt-5.6-terra",
      effort: "high",
      sandbox: "workspace-write",
    });
    expect(requests[0]?.prompt).toContain("$tdd");
    expect(requests[0]?.prompt).toContain("Do not silently redesign");
  });
});
