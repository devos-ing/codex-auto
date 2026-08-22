import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { runCli, type Terminal } from "../../src/app/cli-app.ts";
import type { ApprovedPlan } from "../../src/features/context/approved-plan.ts";
import { Orchestrator, type StageExecutor } from "../../src/features/orchestration/orchestrator.ts";
import type { StageKind } from "../../src/features/routing/route-policy.ts";
import { SqliteRunLedger } from "../../src/infrastructure/sqlite/sqlite-run-ledger.ts";

const createdDirectories: string[] = [];
const approvedPlan: ApprovedPlan = {
  version: 1,
  goal: "Add an avatar field.",
  scope: ["Profile avatar"],
  nonGoals: [],
  constraints: ["Preserve the CLI"],
  steps: [
    {
      id: "add-avatar",
      outcome: "Profiles expose an avatar field.",
      acceptanceCriteria: ["The profile test passes."],
    },
  ],
  verificationCommands: ["bun test tests/profile.test.ts"],
};

afterEach(async () => {
  await Promise.all(createdDirectories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

describe("CLI application", () => {
  test("renders help for the short help option", async () => {
    const lines: string[] = [];

    const exitCode = await runCli(["-h"], {
      ledger: {} as SqliteRunLedger,
      orchestrator: {} as Orchestrator,
      terminal: {
        write: (line) => lines.push(line),
        writeError: (line) => lines.push(`ERROR: ${line}`),
      },
      doctor: async () => ({ ok: true, checks: [] }),
      benchmark: async () => 0,
    });

    expect(exitCode).toBe(0);
    expect(lines.join("\n")).toContain('codex-auto "task"');
    expect(lines.join("\n")).not.toContain("ERROR:");
  });

  test("supports the task-first shortcut and explains the approval pause", async () => {
    const directory = await mkdtemp(join(tmpdir(), "codex-auto-cli-"));
    createdDirectories.push(directory);
    const ledger = new SqliteRunLedger(join(directory, "runs.sqlite"));
    const calls: StageKind[] = [];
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
        return {
          outcome: "completed",
          summary: `${request.stage.kind} finished`,
          decisions: [],
          evidence: [],
          openQuestions: [],
          artifacts: [],
          escalation: null,
          proposedPlan: approvedPlan,
        };
      },
    };
    const orchestrator = new Orchestrator(ledger, executor);
    const lines: string[] = [];
    const terminal: Terminal = {
      write: (line) => lines.push(line),
      writeError: (line) => lines.push(`ERROR: ${line}`),
    };

    const exitCode = await runCli(["add an avatar field", "--repo", "/workspace/product", "--explain"], {
      ledger,
      orchestrator,
      terminal,
      doctor: async () => ({ ok: true, checks: [] }),
      benchmark: async () => 0,
    });

    expect(exitCode).toBe(0);
    expect(calls).toEqual(["plan"]);
    expect(lines.join("\n")).toContain("awaiting_approval");
    expect(lines.join("\n")).toContain("codex-auto approve");
    expect(lines.join("\n")).toContain("implementation-local");
    ledger.close();
  });

  test("dry-run displays a conservative route without invoking Codex", async () => {
    const directory = await mkdtemp(join(tmpdir(), "codex-auto-dry-run-"));
    createdDirectories.push(directory);
    const ledger = new SqliteRunLedger(join(directory, "runs.sqlite"));
    const executor: StageExecutor = {
      classify: async () => {
        throw new Error("Classifier must not run during dry-run.");
      },
      execute: async () => {
        throw new Error("Stage must not run during dry-run.");
      },
    };
    const lines: string[] = [];

    const exitCode = await runCli(["run", "design a billing workflow", "--repo", "/workspace/product", "--dry-run"], {
      ledger,
      orchestrator: new Orchestrator(ledger, executor),
      terminal: {
        write: (line) => lines.push(line),
        writeError: (line) => lines.push(`ERROR: ${line}`),
      },
      doctor: async () => ({ ok: true, checks: [] }),
      benchmark: async () => 0,
    });

    expect(exitCode).toBe(0);
    expect(lines.join("\n")).toContain("dry_run");
    expect(lines.join("\n")).toContain("terra/high");
    ledger.close();
  });
});
