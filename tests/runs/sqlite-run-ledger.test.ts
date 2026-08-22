import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Database } from "bun:sqlite";
import type { ApprovedPlan } from "../../src/features/context/approved-plan.ts";
import { SqliteRunLedger } from "../../src/infrastructure/sqlite/sqlite-run-ledger.ts";

const createdDirectories: string[] = [];

const proposedPlan: ApprovedPlan = {
  version: 1,
  goal: "Deliver durable team invitations.",
  scope: ["Invitation creation", "Invitation acceptance"],
  nonGoals: ["Role management"],
  constraints: ["Preserve existing invitation links."],
  steps: [
    {
      id: "invite-api",
      outcome: "The service can create invitations.",
      acceptanceCriteria: ["An invitation can be created for an email address."],
    },
  ],
  verificationCommands: ["bun test tests/runs/sqlite-run-ledger.test.ts"],
};

const proposedPlanPacket = {
  outcome: "completed" as const,
  summary: "The invitation plan is ready for approval.",
  decisions: [],
  evidence: [],
  openQuestions: [],
  artifacts: [],
  escalation: null,
  proposedPlan,
};

afterEach(async () => {
  await Promise.all(createdDirectories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

describe("SQLite run ledger", () => {
  test("upgrades a legacy run despite a shared schema v3 marker and returns it to resumable state", async () => {
    const directory = await mkdtemp(join(tmpdir(), "codex-auto-v1-migration-"));
    createdDirectories.push(directory);
    const path = join(directory, "runs.sqlite");
    const legacy = new Database(path, { create: true });
    legacy.exec(`
      CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL);
      INSERT INTO schema_migrations VALUES (1, '2026-08-20T09:00:00.000Z');
      INSERT INTO schema_migrations VALUES (3, '2026-08-20T09:00:00.000Z');
      CREATE TABLE runs (
        id TEXT PRIMARY KEY,
        task TEXT NOT NULL,
        repo_path TEXT NOT NULL,
        status TEXT NOT NULL,
        current_stage_index INTEGER NOT NULL DEFAULT 0,
        auto_approve INTEGER NOT NULL DEFAULT 0,
        implementation_approved INTEGER NOT NULL DEFAULT 0,
        classification_json TEXT,
        route_json TEXT,
        latest_packet_json TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE stage_attempts (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
        ordinal INTEGER NOT NULL,
        kind TEXT NOT NULL,
        status TEXT NOT NULL,
        model_role TEXT NOT NULL,
        effort TEXT NOT NULL,
        skill TEXT,
        access TEXT NOT NULL,
        input_text TEXT NOT NULL,
        output_json TEXT,
        error TEXT,
        started_at TEXT NOT NULL,
        completed_at TEXT
      );
      CREATE TABLE run_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
        event_type TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      INSERT INTO runs(
        id, task, repo_path, status, created_at, updated_at
      ) VALUES (
        'legacy-run', 'resume me', '/workspace/product', 'running',
        '2026-08-20T09:00:00.000Z', '2026-08-20T09:00:00.000Z'
      );
      INSERT INTO stage_attempts(
        id, run_id, ordinal, kind, status, model_role, effort, skill,
        access, input_text, started_at
      ) VALUES (
        'legacy-attempt', 'legacy-run', 0, 'classify', 'running',
        'luna', 'medium', NULL, 'read-only', '{}', '2026-08-20T09:00:00.000Z'
      );
    `);
    legacy.close();

    const ledger = new SqliteRunLedger(path, {
      clock: () => "2026-08-20T10:00:00.000Z",
      createId: () => "new-attempt",
    });

    expect(ledger.getRun("legacy-run")?.status).toBe("created");
    expect(ledger.getRun("legacy-run")).toMatchObject({ approvedPlan: null, approvedPlanReference: null });
    expect(ledger.listStageAttempts("legacy-run")[0]?.status).toBe("interrupted");
    expect(ledger.claimRun("legacy-run", "owner-new", "2026-08-20T10:05:00.000Z")).toBe(true);
    expect(
      ledger.beginStage({
        runId: "legacy-run",
        ownerToken: "owner-new",
        ordinal: 1,
        plan: {
          kind: "classify",
          skill: null,
          modelRole: "luna",
          effort: "medium",
          access: "read-only",
        },
        input: "{}",
      }),
    ).toBe("new-attempt");
    ledger.close();

    const migrated = new Database(path);
    const migration = migrated
      .query<{ version: number }, []>("SELECT MAX(version) AS version FROM schema_migrations")
      .get();
    const runColumns = migrated
      .query<{ name: string }, []>("PRAGMA table_info(runs)")
      .all()
      .map((row) => row.name);
    expect(migration?.version).toBe(4);
    expect(runColumns).toEqual(
      expect.arrayContaining([
        "owner_token",
        "lease_expires_at",
        "approved_plan_json",
        "approved_plan_digest",
        "approved_plan_version",
      ]),
    );
    migrated.close();
  });

  test("pins the same canonical plan for manual and owned automatic approval", async () => {
    const directory = await mkdtemp(join(tmpdir(), "codex-auto-plan-pinning-"));
    createdDirectories.push(directory);
    const path = join(directory, "runs.sqlite");
    const ledger = new SqliteRunLedger(path, { createId: () => crypto.randomUUID() });
    const manualRun = ledger.createRun({
      task: "add team invitations",
      repoPath: "/workspace/product",
      autoApprove: false,
    });
    const automaticRun = ledger.createRun({
      task: "add team invitations automatically",
      repoPath: "/workspace/product",
      autoApprove: true,
    });

    expect(automaticRun.implementationApproved).toBe(false);
    ledger.updateProgress(manualRun.id, "awaiting_approval", 1, proposedPlanPacket);
    ledger.approveRun(manualRun.id);
    expect(ledger.claimRun(automaticRun.id, "owner-auto", "2026-08-20T10:05:00.000Z")).toBe(true);
    expect(ledger.updateOwnedProgress(automaticRun.id, "owner-auto", "running", 0, null)).toBe(true);
    expect(ledger.pinOwnedApprovedPlan(automaticRun.id, "owner-auto", proposedPlan, 1, proposedPlanPacket)).toBe(true);

    const manual = ledger.getRun(manualRun.id);
    const automatic = ledger.getRun(automaticRun.id);
    expect(manual).toMatchObject({
      status: "created",
      implementationApproved: true,
      approvedPlan: proposedPlan,
    });
    expect(automatic).toMatchObject({
      status: "running",
      currentStageIndex: 1,
      latestPacket: proposedPlanPacket,
      implementationApproved: true,
      approvedPlan: proposedPlan,
    });
    expect(manual?.approvedPlan).toEqual(automatic?.approvedPlan);
    expect(manual?.approvedPlanReference).toEqual(automatic?.approvedPlanReference);
    const approvalEvent = ledger.listEvents(manualRun.id).find((event) => event.type === "plan.approved");
    expect(approvalEvent).toMatchObject({
      type: "plan.approved",
      payload: JSON.stringify(manual?.approvedPlanReference),
    });
    ledger.close();
  });

  test("preserves an approved plan and its reference after reopening", async () => {
    const directory = await mkdtemp(join(tmpdir(), "codex-auto-approved-plan-reopen-"));
    createdDirectories.push(directory);
    const path = join(directory, "runs.sqlite");
    const first = new SqliteRunLedger(path, { createId: () => "approved-plan-run" });
    const run = first.createRun({
      task: "add team invitations",
      repoPath: "/workspace/product",
      autoApprove: false,
    });
    first.updateProgress(run.id, "awaiting_approval", 1, proposedPlanPacket);
    first.approveRun(run.id);
    const expected = first.getRun(run.id);
    first.close();

    const reopened = new SqliteRunLedger(path);
    expect(reopened.getRun(run.id)).toMatchObject({
      approvedPlan: expected?.approvedPlan,
      approvedPlanReference: expected?.approvedPlanReference,
    });
    reopened.close();
  });

  test("returns separately valid mismatched approved-plan fields for orchestration preflight", async () => {
    const directory = await mkdtemp(join(tmpdir(), "codex-auto-approved-plan-mismatch-"));
    createdDirectories.push(directory);
    const path = join(directory, "runs.sqlite");
    const first = new SqliteRunLedger(path, { createId: () => "mismatched-plan-run" });
    const run = first.createRun({
      task: "detect a persisted plan mismatch",
      repoPath: "/workspace/product",
      autoApprove: false,
    });
    first.updateProgress(run.id, "awaiting_approval", 1, proposedPlanPacket);
    first.approveRun(run.id);
    first.close();

    const database = new Database(path);
    const mismatchedDigest = "sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
    database
      .query<void, [string, string]>("UPDATE runs SET approved_plan_digest = ? WHERE id = ?")
      .run(mismatchedDigest, run.id);
    database.close();

    const reopened = new SqliteRunLedger(path);
    expect(reopened.getRun(run.id)).toMatchObject({
      approvedPlan: proposedPlan,
      approvedPlanReference: { version: 1, digest: mismatchedDigest },
    });
    reopened.close();

    const malformed = new Database(path);
    malformed.query<void, [string]>("UPDATE runs SET approved_plan_json = '{}' WHERE id = ?").run(run.id);
    malformed.close();
    const invalid = new SqliteRunLedger(path);
    expect(() => invalid.getRun(run.id)).toThrow();
    invalid.close();
  });

  test("rejects manual approval without a valid latest proposed plan", async () => {
    const directory = await mkdtemp(join(tmpdir(), "codex-auto-invalid-approved-plan-"));
    createdDirectories.push(directory);
    const ledger = new SqliteRunLedger(join(directory, "runs.sqlite"), { createId: () => "invalid-plan-run" });
    const run = ledger.createRun({
      task: "add team invitations",
      repoPath: "/workspace/product",
      autoApprove: false,
    });
    ledger.updateProgress(run.id, "awaiting_approval", 1, {
      outcome: "completed",
      summary: "Planning finished without a plan.",
      decisions: [],
      evidence: [],
      openQuestions: [],
      artifacts: [],
      escalation: null,
    });

    expect(() => ledger.approveRun(run.id)).toThrow("valid proposed plan");
    expect(ledger.getRun(run.id)).toMatchObject({ implementationApproved: false, approvedPlan: null });
    ledger.close();
  });

  test("does not overwrite an immutable approved plan", async () => {
    const directory = await mkdtemp(join(tmpdir(), "codex-auto-immutable-approved-plan-"));
    createdDirectories.push(directory);
    const ledger = new SqliteRunLedger(join(directory, "runs.sqlite"), { createId: () => "immutable-plan-run" });
    const run = ledger.createRun({
      task: "add team invitations",
      repoPath: "/workspace/product",
      autoApprove: true,
    });
    expect(ledger.claimRun(run.id, "owner-auto", "2026-08-20T10:05:00.000Z")).toBe(true);
    expect(ledger.updateOwnedProgress(run.id, "owner-auto", "running", 1, proposedPlanPacket)).toBe(true);
    expect(ledger.pinOwnedApprovedPlan(run.id, "owner-lost", proposedPlan, 1, proposedPlanPacket)).toBe(false);
    expect(ledger.pinOwnedApprovedPlan(run.id, "owner-auto", proposedPlan, 1, proposedPlanPacket)).toBe(true);
    const first = ledger.getRun(run.id);
    const replacementPlan: ApprovedPlan = { ...proposedPlan, goal: "Replace the invitation plan." };
    const replacementPacket = { ...proposedPlanPacket, proposedPlan: replacementPlan };

    expect(ledger.pinOwnedApprovedPlan(run.id, "owner-auto", proposedPlan, 1, proposedPlanPacket)).toBe(true);
    expect(ledger.pinOwnedApprovedPlan(run.id, "owner-auto", replacementPlan, 2, replacementPacket)).toBe(false);
    expect(ledger.getRun(run.id)).toMatchObject({
      approvedPlan: first?.approvedPlan,
      approvedPlanReference: first?.approvedPlanReference,
      currentStageIndex: 1,
      latestPacket: proposedPlanPacket,
    });
    ledger.close();
  });

  test("does not pin an owned plan unless the run is actively running", async () => {
    const directory = await mkdtemp(join(tmpdir(), "codex-auto-owned-plan-status-"));
    createdDirectories.push(directory);
    const ledger = new SqliteRunLedger(join(directory, "runs.sqlite"), { createId: () => "owned-plan-status-run" });
    const run = ledger.createRun({
      task: "add team invitations",
      repoPath: "/workspace/product",
      autoApprove: true,
    });
    expect(ledger.claimRun(run.id, "owner-auto", "2026-08-20T10:05:00.000Z")).toBe(true);

    for (const status of ["created", "failed", "completed", "needs_decision"] as const) {
      expect(ledger.updateOwnedProgress(run.id, "owner-auto", status, 1, null)).toBe(true);
      expect(ledger.pinOwnedApprovedPlan(run.id, "owner-auto", proposedPlan, 2, proposedPlanPacket)).toBe(false);
      expect(ledger.getRun(run.id)).toMatchObject({
        status,
        implementationApproved: false,
        approvedPlan: null,
        approvedPlanReference: null,
      });
      expect(ledger.listEvents(run.id)).not.toContainEqual(expect.objectContaining({ type: "plan.approved" }));
    }
    ledger.close();
  });

  test("reopens a durable run with its route and classification", async () => {
    const directory = await mkdtemp(join(tmpdir(), "codex-auto-ledger-"));
    createdDirectories.push(directory);
    const path = join(directory, "runs.sqlite");
    const clock = () => "2026-08-20T10:00:00.000Z";
    const first = new SqliteRunLedger(path, { clock, createId: () => "run-001" });

    const created = first.createRun({
      task: "add team invitations",
      repoPath: "/workspace/product",
      autoApprove: false,
    });
    first.saveClassificationAndRoute(
      created.id,
      {
        taskType: "feature",
        scope: "medium",
        ambiguity: 4,
        architectureRisk: 5,
        needsRepoResearch: true,
        securitySensitive: false,
        concurrencySensitive: false,
        irreversibleChange: false,
      },
      {
        stages: [
          {
            kind: "plan",
            skill: "to-spec",
            modelRole: "terra",
            effort: "high",
            access: "read-only",
          },
        ],
        receipts: [
          {
            ruleId: "plan-specification",
            stage: "plan",
            reason: "A specification is required.",
          },
        ],
      },
    );
    first.close();

    const reopened = new SqliteRunLedger(path, { clock, createId: () => "unused" });
    const run = reopened.getRun("run-001");

    expect(run).toMatchObject({
      id: "run-001",
      task: "add team invitations",
      repoPath: "/workspace/product",
      status: "created",
      currentStageIndex: 0,
      autoApprove: false,
    });
    expect(run?.classification?.scope).toBe("medium");
    expect(run?.route?.stages[0]?.kind).toBe("plan");
    reopened.close();
  });

  test("allows only one live owner to claim a run", async () => {
    const directory = await mkdtemp(join(tmpdir(), "codex-auto-claim-"));
    createdDirectories.push(directory);
    const path = join(directory, "runs.sqlite");
    const ledger = new SqliteRunLedger(path, {
      clock: () => "2026-08-20T10:00:00.000Z",
      createId: () => "run-002",
    });
    const run = ledger.createRun({
      task: "fix an upload race",
      repoPath: "/workspace/product",
      autoApprove: false,
    });

    expect(ledger.claimRun(run.id, "owner-a", "2026-08-20T10:05:00.000Z")).toBe(true);
    expect(ledger.claimRun(run.id, "owner-b", "2026-08-20T10:05:00.000Z")).toBe(false);
    ledger.releaseRun(run.id, "owner-a");
    expect(ledger.claimRun(run.id, "owner-b", "2026-08-20T10:05:00.000Z")).toBe(true);
    ledger.close();
  });

  test("marks a stale attempt interrupted and records recovery before reclaiming", async () => {
    const directory = await mkdtemp(join(tmpdir(), "codex-auto-recovery-"));
    createdDirectories.push(directory);
    const path = join(directory, "runs.sqlite");
    let now = "2026-08-20T10:00:00.000Z";
    const ledger = new SqliteRunLedger(path, {
      clock: () => now,
      createId: () => crypto.randomUUID(),
    });
    const run = ledger.createRun({
      task: "recover an interrupted task",
      repoPath: "/workspace/product",
      autoApprove: true,
    });
    expect(ledger.claimRun(run.id, "owner-a", "2026-08-20T10:01:00.000Z")).toBe(true);
    const attemptId = ledger.beginStage({
      runId: run.id,
      ownerToken: "owner-a",
      ordinal: 0,
      plan: {
        kind: "plan",
        skill: "to-spec",
        modelRole: "terra",
        effort: "high",
        access: "read-only",
      },
      input: "planning input",
    });

    now = "2026-08-20T10:02:00.000Z";
    expect(ledger.claimRun(run.id, "owner-b", "2026-08-20T10:07:00.000Z")).toBe(true);

    expect(ledger.listStageAttempts(run.id)[0]?.status).toBe("interrupted");
    expect(ledger.listEvents(run.id).map((event) => event.type)).toContain("run.recovered");
    expect(
      ledger.completeStage(attemptId, "owner-a", {
        outcome: "completed",
        summary: "Old worker finished late.",
        decisions: [],
        evidence: [],
        openQuestions: [],
        artifacts: [],
        escalation: null,
      }),
    ).toBe(false);
    expect(ledger.updateOwnedProgress(run.id, "owner-a", "completed", 1, null)).toBe(false);
    expect(ledger.listStageAttempts(run.id)[0]?.status).toBe("interrupted");
    ledger.close();
  });

  test("persists process events across ledger reopen", async () => {
    const directory = await mkdtemp(join(tmpdir(), "codex-auto-events-"));
    createdDirectories.push(directory);
    const path = join(directory, "runs.sqlite");
    const first = new SqliteRunLedger(path, { createId: () => "run-events" });
    const run = first.createRun({
      task: "persist process activity",
      repoPath: "/workspace/product",
      autoApprove: false,
    });
    first.appendEvent({
      runId: run.id,
      type: "codex.thread.started",
      payload: '{"thread_id":"thread-001"}',
    });
    first.close();

    const reopened = new SqliteRunLedger(path);
    expect(reopened.listEvents(run.id)).toMatchObject([
      {
        runId: "run-events",
        type: "codex.thread.started",
        payload: '{"thread_id":"thread-001"}',
      },
    ]);
    reopened.close();
  });
});
