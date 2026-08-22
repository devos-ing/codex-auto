import { Database } from "bun:sqlite";
import { dirname } from "node:path";
import { mkdirSync } from "node:fs";
import { z } from "zod";
import {
  AppendRunEventSchema,
  BeginStageSchema,
  ContextPacketSchema,
  CreateRunSchema,
  PlanContextPacketSchema,
  RunSchema,
  RunEventSchema,
  StageAttemptSchema,
  type AppendRunEvent,
  type BeginStage,
  type CreateRun,
  type ContextPacket,
  type Run,
  type RunEvent,
  type RunStatus,
  type StageAttempt,
} from "../../features/runs/run.ts";
import type { RunLedger } from "../../features/runs/run-ledger.ts";
import {
  ApprovedPlanSchema,
  PlanReferenceSchema,
  createPlanReference,
  samePlanReference,
  serializeApprovedPlan,
  type ApprovedPlan,
  type PlanReference,
} from "../../features/context/approved-plan.ts";
import { TaskClassificationSchema, type TaskClassification } from "../../features/routing/classification.ts";
import { RoutePlanSchema, type RoutePlan } from "../../features/routing/route-policy.ts";

const RunRowSchema = z.object({
  id: z.string(),
  task: z.string(),
  repoPath: z.string(),
  status: z.string(),
  currentStageIndex: z.number(),
  autoApprove: z.number(),
  implementationApproved: z.number(),
  approvedPlanJson: z.string().nullable(),
  approvedPlanDigest: z.string().nullable(),
  approvedPlanVersion: z.number().nullable(),
  classificationJson: z.string().nullable(),
  routeJson: z.string().nullable(),
  latestPacketJson: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
  ownerToken: z.string().nullable(),
  leaseExpiresAt: z.string().nullable(),
});

const ClaimRowSchema = z.object({
  ownerToken: z.string().nullable(),
  leaseExpiresAt: z.string().nullable(),
});

const StageAttemptRowSchema = z.object({
  id: z.string(),
  runId: z.string(),
  ownerToken: z.string(),
  ordinal: z.number(),
  kind: z.string(),
  status: z.string(),
  modelRole: z.string(),
  effort: z.string(),
  skill: z.string().nullable(),
  access: z.string(),
  input: z.string(),
  outputJson: z.string().nullable(),
  error: z.string().nullable(),
  startedAt: z.string(),
  completedAt: z.string().nullable(),
});

const RunEventRowSchema = z.object({
  id: z.number(),
  runId: z.string(),
  type: z.string(),
  payload: z.string(),
  createdAt: z.string(),
});

const TableColumnRowSchema = z.object({ name: z.string() });
const MigrationRowSchema = z.object({ version: z.number() });

const ApprovalRunRowSchema = z.object({
  status: z.string(),
  latestPacketJson: z.string().nullable(),
  ownerToken: z.string().nullable(),
  approvedPlanJson: z.string().nullable(),
  approvedPlanDigest: z.string().nullable(),
  approvedPlanVersion: z.number().nullable(),
});

type RunRow = z.infer<typeof RunRowSchema>;
type ClaimRow = z.infer<typeof ClaimRowSchema>;
type StageAttemptRow = z.infer<typeof StageAttemptRowSchema>;
type RunEventRow = z.infer<typeof RunEventRowSchema>;
type ApprovalRunRow = z.infer<typeof ApprovalRunRowSchema>;
type ApprovedPlanColumns = Pick<RunRow, "approvedPlanJson" | "approvedPlanDigest" | "approvedPlanVersion">;

const RUN_COLUMNS = `
  id,
  task,
  repo_path AS repoPath,
  status,
  current_stage_index AS currentStageIndex,
  auto_approve AS autoApprove,
  implementation_approved AS implementationApproved,
  approved_plan_json AS approvedPlanJson,
  approved_plan_digest AS approvedPlanDigest,
  approved_plan_version AS approvedPlanVersion,
  classification_json AS classificationJson,
  route_json AS routeJson,
  latest_packet_json AS latestPacketJson,
  created_at AS createdAt,
  updated_at AS updatedAt,
  owner_token AS ownerToken,
  lease_expires_at AS leaseExpiresAt
`;

type LedgerOptions = {
  clock?: () => string;
  createId?: () => string;
};

export class SqliteRunLedger implements RunLedger {
  readonly #database: Database;
  readonly #clock: () => string;
  readonly #createId: () => string;

  constructor(path: string, options: LedgerOptions = {}) {
    mkdirSync(dirname(path), { recursive: true });
    this.#database = new Database(path, { create: true, strict: true });
    this.#clock = options.clock ?? (() => new Date().toISOString());
    this.#createId = options.createId ?? (() => crypto.randomUUID());
    this.#migrate();
  }

  #migrate(): void {
    this.#database.exec("PRAGMA foreign_keys = ON");
    this.#database.exec("PRAGMA journal_mode = WAL");
    this.#database.exec(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version INTEGER PRIMARY KEY,
        applied_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS runs (
        id TEXT PRIMARY KEY,
        task TEXT NOT NULL,
        repo_path TEXT NOT NULL,
        status TEXT NOT NULL,
        current_stage_index INTEGER NOT NULL DEFAULT 0,
        auto_approve INTEGER NOT NULL DEFAULT 0,
        implementation_approved INTEGER NOT NULL DEFAULT 0,
        approved_plan_json TEXT,
        approved_plan_digest TEXT,
        approved_plan_version INTEGER,
        classification_json TEXT,
        route_json TEXT,
        latest_packet_json TEXT,
        owner_token TEXT,
        lease_expires_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS stage_attempts (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
        owner_token TEXT NOT NULL,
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

      CREATE TABLE IF NOT EXISTS run_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
        event_type TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      INSERT OR IGNORE INTO schema_migrations(version, applied_at)
      VALUES (1, CURRENT_TIMESTAMP);
    `);

    const v2Applied = this.#hasMigration(2);
    const migrateV2 = this.#database.transaction(() => {
      const runColumns = this.#tableColumns("runs");
      const stageAttemptColumns = this.#tableColumns("stage_attempts");
      const requiresV2 =
        !v2Applied ||
        !runColumns.includes("owner_token") ||
        !runColumns.includes("lease_expires_at") ||
        !stageAttemptColumns.includes("owner_token");
      if (!requiresV2) return;
      if (!runColumns.includes("owner_token")) {
        this.#database.exec("ALTER TABLE runs ADD COLUMN owner_token TEXT");
      }
      if (!runColumns.includes("lease_expires_at")) {
        this.#database.exec("ALTER TABLE runs ADD COLUMN lease_expires_at TEXT");
      }
      if (!stageAttemptColumns.includes("owner_token")) {
        this.#database.exec("ALTER TABLE stage_attempts ADD COLUMN owner_token TEXT");
      }
      const now = this.#clock();
      this.#database
        .query<void, [string]>(
          `
          INSERT INTO run_events(run_id, event_type, payload_json, created_at)
          SELECT id, 'run.recovered', '{"reason":"schema_migration_v2"}', ?
          FROM runs
          WHERE status = 'running' AND owner_token IS NULL
        `,
        )
        .run(now);
      this.#database
        .query<void, [string]>(
          `
          UPDATE stage_attempts
          SET
            owner_token = COALESCE(owner_token, 'legacy-migration-v2'),
            status = CASE WHEN status = 'running' THEN 'interrupted' ELSE status END,
            error = CASE
              WHEN status = 'running' THEN 'Recovered during schema migration v2.'
              ELSE error
            END,
            completed_at = CASE
              WHEN status = 'running' THEN COALESCE(completed_at, ?)
              ELSE completed_at
            END
        `,
        )
        .run(now);
      this.#database
        .query<void, [string]>(
          `
          UPDATE runs
          SET status = 'created', updated_at = ?
          WHERE status = 'running' AND owner_token IS NULL
        `,
        )
        .run(now);
      this.#database
        .query<void, [string]>(
          `
          INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES (2, ?)
        `,
        )
        .run(now);
    });
    migrateV2.immediate();

    const v4Applied = this.#hasMigration(4);
    const migrateV4 = this.#database.transaction(() => {
      const runColumns = this.#tableColumns("runs");
      const requiresV4 =
        !v4Applied ||
        !runColumns.includes("approved_plan_json") ||
        !runColumns.includes("approved_plan_digest") ||
        !runColumns.includes("approved_plan_version");
      if (!requiresV4) return;
      if (!runColumns.includes("approved_plan_json")) {
        this.#database.exec("ALTER TABLE runs ADD COLUMN approved_plan_json TEXT");
      }
      if (!runColumns.includes("approved_plan_digest")) {
        this.#database.exec("ALTER TABLE runs ADD COLUMN approved_plan_digest TEXT");
      }
      if (!runColumns.includes("approved_plan_version")) {
        this.#database.exec("ALTER TABLE runs ADD COLUMN approved_plan_version INTEGER");
      }
      this.#database
        .query<void, [string]>(
          `
          INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES (4, ?)
        `,
        )
        .run(this.#clock());
    });
    migrateV4.immediate();
  }

  #tableColumns(table: "runs" | "stage_attempts"): string[] {
    return this.#database
      .query<z.infer<typeof TableColumnRowSchema>, []>(`PRAGMA table_info(${table})`)
      .all()
      .map((row) => TableColumnRowSchema.parse(row).name);
  }

  #hasMigration(version: number): boolean {
    const row = this.#database
      .query<z.infer<typeof MigrationRowSchema>, [number]>("SELECT version FROM schema_migrations WHERE version = ?")
      .get(version);
    return row !== null && MigrationRowSchema.parse(row).version === version;
  }

  createRun(input: CreateRun): Run {
    const value = CreateRunSchema.parse(input);
    const id = this.#createId();
    const now = this.#clock();
    this.#database
      .query<void, [string, string, string, number, number, string, string]>(
        `
        INSERT INTO runs(
          id, task, repo_path, status, auto_approve, implementation_approved, created_at, updated_at
        )
        VALUES (?, ?, ?, 'created', ?, ?, ?, ?)
      `,
      )
      .run(id, value.task, value.repoPath, value.autoApprove ? 1 : 0, 0, now, now);
    return RunSchema.parse({
      id,
      ...value,
      status: "created",
      currentStageIndex: 0,
      implementationApproved: false,
      approvedPlan: null,
      approvedPlanReference: null,
      classification: null,
      route: null,
      latestPacket: null,
      createdAt: now,
      updatedAt: now,
    });
  }

  getRun(id: string): Run | null {
    const row = this.#database
      .query<RunRow, [string]>(
        `
        SELECT ${RUN_COLUMNS}
        FROM runs
        WHERE id = ?
      `,
      )
      .get(id);
    if (row === null) return null;
    return this.#decodeRunRow(row);
  }

  listRuns(limit = 20): Run[] {
    return this.#database
      .query<RunRow, [number]>(
        `
        SELECT ${RUN_COLUMNS}
        FROM runs
        ORDER BY created_at DESC
        LIMIT ?
      `,
      )
      .all(limit)
      .map((row) => this.#decodeRunRow(row));
  }

  #decodeRunRow(row: RunRow): Run {
    const value = RunRowSchema.parse(row);
    const plan = this.#decodeApprovedPlan(value);
    return RunSchema.parse({
      id: value.id,
      task: value.task,
      repoPath: value.repoPath,
      status: value.status,
      currentStageIndex: value.currentStageIndex,
      autoApprove: value.autoApprove === 1,
      implementationApproved: value.implementationApproved === 1,
      ...plan,
      classification:
        value.classificationJson === null ? null : TaskClassificationSchema.parse(JSON.parse(value.classificationJson)),
      route: value.routeJson === null ? null : RoutePlanSchema.parse(JSON.parse(value.routeJson)),
      latestPacket:
        value.latestPacketJson === null ? null : RunSchema.shape.latestPacket.parse(JSON.parse(value.latestPacketJson)),
      createdAt: value.createdAt,
      updatedAt: value.updatedAt,
    });
  }

  #decodeApprovedPlan(value: RunRow): {
    approvedPlan: ApprovedPlan | null;
    approvedPlanReference: PlanReference | null;
  } {
    const pinnedPlan = this.#readPinnedPlan(value.id, value);
    return pinnedPlan === null
      ? { approvedPlan: null, approvedPlanReference: null }
      : { approvedPlan: pinnedPlan.plan, approvedPlanReference: pinnedPlan.reference };
  }

  saveClassificationAndRoute(id: string, classification: TaskClassification, route: RoutePlan): void {
    const validatedClassification = TaskClassificationSchema.parse(classification);
    const validatedRoute = RoutePlanSchema.parse(route);
    const result = this.#database
      .query<void, [string, string, string, string]>(
        `
        UPDATE runs
        SET classification_json = ?, route_json = ?, updated_at = ?
        WHERE id = ?
      `,
      )
      .run(JSON.stringify(validatedClassification), JSON.stringify(validatedRoute), this.#clock(), id);
    if (result.changes !== 1) throw new Error(`Run not found: ${id}`);
  }

  saveOwnedClassificationAndRoute(
    id: string,
    ownerToken: string,
    classification: TaskClassification,
    route: RoutePlan,
  ): boolean {
    const validatedClassification = TaskClassificationSchema.parse(classification);
    const validatedRoute = RoutePlanSchema.parse(route);
    const result = this.#database
      .query<void, [string, string, string, string, string]>(
        `
        UPDATE runs
        SET classification_json = ?, route_json = ?, updated_at = ?
        WHERE id = ? AND owner_token = ?
      `,
      )
      .run(JSON.stringify(validatedClassification), JSON.stringify(validatedRoute), this.#clock(), id, ownerToken);
    return result.changes === 1;
  }

  updateProgress(id: string, status: RunStatus, currentStageIndex: number, latestPacket: ContextPacket | null): void {
    const values = RunSchema.pick({
      status: true,
      currentStageIndex: true,
      latestPacket: true,
    }).parse({ status, currentStageIndex, latestPacket });
    const result = this.#database
      .query<void, [string, number, string | null, string, string]>(
        `
        UPDATE runs
        SET status = ?, current_stage_index = ?, latest_packet_json = ?, updated_at = ?
        WHERE id = ?
      `,
      )
      .run(
        values.status,
        values.currentStageIndex,
        values.latestPacket === null ? null : JSON.stringify(values.latestPacket),
        this.#clock(),
        id,
      );
    if (result.changes !== 1) throw new Error(`Run not found: ${id}`);
  }

  updateOwnedProgress(
    id: string,
    ownerToken: string,
    status: RunStatus,
    currentStageIndex: number,
    latestPacket: ContextPacket | null,
  ): boolean {
    const values = RunSchema.pick({
      status: true,
      currentStageIndex: true,
      latestPacket: true,
    }).parse({ status, currentStageIndex, latestPacket });
    const result = this.#database
      .query<void, [string, number, string | null, string, string, string]>(
        `
        UPDATE runs
        SET status = ?, current_stage_index = ?, latest_packet_json = ?, updated_at = ?
        WHERE id = ? AND owner_token = ?
      `,
      )
      .run(
        values.status,
        values.currentStageIndex,
        values.latestPacket === null ? null : JSON.stringify(values.latestPacket),
        this.#clock(),
        id,
        ownerToken,
      );
    return result.changes === 1;
  }

  approveRun(id: string): void {
    const approve = this.#database.transaction(() => {
      const run = this.#selectApprovalRun(id);
      if (run === null) throw new Error(`Run not found: ${id}`);
      if (run.status !== "awaiting_approval") {
        throw new Error(`Run ${id} is not awaiting approval.`);
      }
      if (run.latestPacketJson === null) {
        throw new Error(`Run ${id} has no valid proposed plan to approve.`);
      }
      let proposedPlan: ApprovedPlan;
      try {
        proposedPlan = PlanContextPacketSchema.parse(JSON.parse(run.latestPacketJson)).proposedPlan;
      } catch {
        throw new Error(`Run ${id} has no valid proposed plan to approve.`);
      }
      if (!this.#pinApprovedPlan(id, null, proposedPlan, "created", null, null)) {
        throw new Error(`Run ${id} already has a different approved plan.`);
      }
    });
    approve.immediate();
  }

  pinOwnedApprovedPlan(
    id: string,
    ownerToken: string,
    proposedPlan: ApprovedPlan,
    nextStageIndex: number,
    latestPlanPacket: ContextPacket,
  ): boolean {
    const plan = ApprovedPlanSchema.parse(proposedPlan);
    const stageIndex = z.number().int().min(0).parse(nextStageIndex);
    const packet = PlanContextPacketSchema.parse(latestPlanPacket);
    if (!samePlanReference(createPlanReference(plan), createPlanReference(packet.proposedPlan))) return false;
    const pin = this.#database.transaction(() =>
      this.#pinApprovedPlan(id, ownerToken, plan, "running", stageIndex, packet),
    );
    return pin.immediate();
  }

  #selectApprovalRun(id: string): ApprovalRunRow | null {
    const row = this.#database
      .query<ApprovalRunRow, [string]>(
        `
        SELECT
          status,
          latest_packet_json AS latestPacketJson,
          owner_token AS ownerToken,
          approved_plan_json AS approvedPlanJson,
          approved_plan_digest AS approvedPlanDigest,
          approved_plan_version AS approvedPlanVersion
        FROM runs
        WHERE id = ?
      `,
      )
      .get(id);
    return row === null ? null : ApprovalRunRowSchema.parse(row);
  }

  #pinApprovedPlan(
    id: string,
    ownerToken: string | null,
    proposedPlan: ApprovedPlan,
    status: "created" | "running",
    nextStageIndex: number | null,
    latestPlanPacket: ContextPacket | null,
  ): boolean {
    const current = this.#selectApprovalRun(id);
    if (current === null) return false;
    if (ownerToken !== null && current.ownerToken !== ownerToken) return false;
    if (ownerToken !== null && current.status !== "running") return false;

    const canonicalPlan = serializeApprovedPlan(proposedPlan);
    const planReference = createPlanReference(proposedPlan);
    const latestPacketJson = latestPlanPacket === null ? null : JSON.stringify(latestPlanPacket);
    const existingReference = this.#storedPlanReference(id, current);
    if (existingReference !== null) {
      if (!samePlanReference(existingReference, planReference)) return false;
      const existingResult = this.#database
        .query<void, [string, number | null, string | null, string, string, string | null, string | null]>(
          `
          UPDATE runs
          SET
            implementation_approved = 1,
            status = ?,
            current_stage_index = COALESCE(?, current_stage_index),
            latest_packet_json = COALESCE(?, latest_packet_json),
            updated_at = ?
          WHERE id = ? AND (? IS NULL OR (owner_token = ? AND status = 'running'))
        `,
        )
        .run(status, nextStageIndex, latestPacketJson, this.#clock(), id, ownerToken, ownerToken);
      return existingResult.changes === 1;
    }

    const result = this.#database
      .query<
        void,
        [string, string, number, string, number | null, string | null, string, string, string | null, string | null]
      >(
        `
        UPDATE runs
        SET
          approved_plan_json = ?,
          approved_plan_digest = ?,
          approved_plan_version = ?,
          implementation_approved = 1,
          status = ?,
          current_stage_index = COALESCE(?, current_stage_index),
          latest_packet_json = COALESCE(?, latest_packet_json),
          updated_at = ?
        WHERE id = ? AND (? IS NULL OR (owner_token = ? AND status = 'running'))
      `,
      )
      .run(
        canonicalPlan,
        planReference.digest,
        planReference.version,
        status,
        nextStageIndex,
        latestPacketJson,
        this.#clock(),
        id,
        ownerToken,
        ownerToken,
      );
    if (result.changes !== 1) return false;
    this.#database
      .query<void, [string, string, string]>(
        `
        INSERT INTO run_events(run_id, event_type, payload_json, created_at)
        VALUES (?, 'plan.approved', ?, ?)
      `,
      )
      .run(id, JSON.stringify(planReference), this.#clock());
    return true;
  }

  #storedPlanReference(id: string, row: ApprovalRunRow): PlanReference | null {
    return this.#readPinnedPlan(id, row)?.reference ?? null;
  }

  #readPinnedPlan(id: string, row: ApprovedPlanColumns): { plan: ApprovedPlan; reference: PlanReference } | null {
    const planColumnsAreEmpty =
      row.approvedPlanJson === null && row.approvedPlanDigest === null && row.approvedPlanVersion === null;
    if (planColumnsAreEmpty) return null;
    if (row.approvedPlanJson === null || row.approvedPlanDigest === null || row.approvedPlanVersion === null) {
      throw new Error(`Run ${id} has partially populated approved-plan columns.`);
    }
    const plan = ApprovedPlanSchema.parse(JSON.parse(row.approvedPlanJson));
    const reference = PlanReferenceSchema.parse({
      digest: row.approvedPlanDigest,
      version: row.approvedPlanVersion,
    });
    return { plan, reference };
  }

  claimRun(id: string, ownerToken: string, leaseExpiresAt: string): boolean {
    const claim = this.#database.transaction(() => {
      const row = this.#database
        .query<ClaimRow, [string]>(
          `
          SELECT owner_token AS ownerToken, lease_expires_at AS leaseExpiresAt
          FROM runs
          WHERE id = ?
        `,
        )
        .get(id);
      if (row === null) throw new Error(`Run not found: ${id}`);
      const current = ClaimRowSchema.parse(row);
      const now = this.#clock();
      const stale =
        current.ownerToken !== null &&
        current.ownerToken !== ownerToken &&
        current.leaseExpiresAt !== null &&
        current.leaseExpiresAt <= now;
      const available = current.ownerToken === null || current.ownerToken === ownerToken || stale;
      if (!available) return false;
      if (stale) {
        this.#database
          .query<void, [string, string]>(
            `
            UPDATE stage_attempts
            SET status = 'interrupted', error = 'Recovered after stale lease.', completed_at = ?
            WHERE run_id = ? AND status = 'running'
          `,
          )
          .run(now, id);
        this.#database
          .query<void, [string, string, string]>(
            `
            INSERT INTO run_events(run_id, event_type, payload_json, created_at)
            VALUES (?, 'run.recovered', ?, ?)
          `,
          )
          .run(id, JSON.stringify({ previousOwner: current.ownerToken, reason: "stale_lease" }), now);
      }
      this.#database
        .query<void, [string, string, string, number, string]>(
          `
          UPDATE runs
          SET
            owner_token = ?,
            lease_expires_at = ?,
            updated_at = ?,
            status = CASE WHEN ? = 1 AND status = 'running' THEN 'created' ELSE status END
          WHERE id = ?
        `,
        )
        .run(ownerToken, leaseExpiresAt, now, stale ? 1 : 0, id);
      return true;
    });
    return claim.immediate();
  }

  releaseRun(id: string, ownerToken: string): void {
    this.#database
      .query<void, [string, string, string]>(
        `
        UPDATE runs
        SET owner_token = NULL, lease_expires_at = NULL, updated_at = ?
        WHERE id = ? AND owner_token = ?
      `,
      )
      .run(this.#clock(), id, ownerToken);
  }

  renewClaim(id: string, ownerToken: string, leaseExpiresAt: string): boolean {
    const result = this.#database
      .query<void, [string, string, string, string]>(
        `
        UPDATE runs
        SET lease_expires_at = ?, updated_at = ?
        WHERE id = ? AND owner_token = ?
      `,
      )
      .run(leaseExpiresAt, this.#clock(), id, ownerToken);
    return result.changes === 1;
  }

  beginStage(input: BeginStage): string {
    const value = BeginStageSchema.parse(input);
    const id = this.#createId();
    const now = this.#clock();
    this.#database
      .query<
        void,
        [string, string, string, number, string, string, string, string | null, string, string, string, string, string]
      >(
        `
        INSERT INTO stage_attempts(
          id, run_id, owner_token, ordinal, kind, status,
          model_role, effort, skill, access, input_text, started_at
        )
        SELECT ?, ?, ?, ?, ?, 'running', ?, ?, ?, ?, ?, ?
        FROM runs
        WHERE id = ? AND owner_token = ?
      `,
      )
      .run(
        id,
        value.runId,
        value.ownerToken,
        value.ordinal,
        value.plan.kind,
        value.plan.modelRole,
        value.plan.effort,
        value.plan.skill,
        value.plan.access,
        value.input,
        now,
        value.runId,
        value.ownerToken,
      );
    const inserted = this.#database
      .query<{ present: number }, [string]>(
        `
      SELECT COUNT(*) AS present FROM stage_attempts WHERE id = ?
    `,
      )
      .get(id);
    if (inserted?.present !== 1) throw new Error(`Run ownership lost: ${value.runId}`);
    return id;
  }

  completeStage(id: string, ownerToken: string, output: ContextPacket): boolean {
    const value = ContextPacketSchema.parse(output);
    const result = this.#database
      .query<void, [string, string, string, string, string]>(
        `
        UPDATE stage_attempts
        SET status = 'completed', output_json = ?, completed_at = ?
        WHERE id = ? AND owner_token = ? AND status = 'running'
          AND EXISTS (
            SELECT 1 FROM runs
            WHERE runs.id = stage_attempts.run_id AND runs.owner_token = ?
          )
      `,
      )
      .run(JSON.stringify(value), this.#clock(), id, ownerToken, ownerToken);
    return result.changes === 1;
  }

  completeClassificationStage(id: string, ownerToken: string, output: TaskClassification): boolean {
    const value = TaskClassificationSchema.parse(output);
    const result = this.#database
      .query<void, [string, string, string, string, string]>(
        `
        UPDATE stage_attempts
        SET status = 'completed', output_json = ?, completed_at = ?
        WHERE id = ? AND owner_token = ? AND kind = 'classify' AND status = 'running'
          AND EXISTS (
            SELECT 1 FROM runs
            WHERE runs.id = stage_attempts.run_id AND runs.owner_token = ?
          )
      `,
      )
      .run(JSON.stringify(value), this.#clock(), id, ownerToken, ownerToken);
    return result.changes === 1;
  }

  failStage(id: string, ownerToken: string, error: string): boolean {
    const result = this.#database
      .query<void, [string, string, string, string, string]>(
        `
        UPDATE stage_attempts
        SET status = 'failed', error = ?, completed_at = ?
        WHERE id = ? AND owner_token = ? AND status = 'running'
          AND EXISTS (
            SELECT 1 FROM runs
            WHERE runs.id = stage_attempts.run_id AND runs.owner_token = ?
          )
      `,
      )
      .run(error, this.#clock(), id, ownerToken, ownerToken);
    return result.changes === 1;
  }

  listStageAttempts(runId: string): StageAttempt[] {
    return this.#database
      .query<StageAttemptRow, [string]>(
        `
        SELECT
          id,
          run_id AS runId,
          owner_token AS ownerToken,
          ordinal,
          kind,
          status,
          model_role AS modelRole,
          effort,
          skill,
          access,
          input_text AS input,
          output_json AS outputJson,
          error,
          started_at AS startedAt,
          completed_at AS completedAt
        FROM stage_attempts
        WHERE run_id = ?
        ORDER BY ordinal ASC
      `,
      )
      .all(runId)
      .map((row) => {
        const value = StageAttemptRowSchema.parse(row);
        return StageAttemptSchema.parse({
          id: value.id,
          runId: value.runId,
          ownerToken: value.ownerToken,
          ordinal: value.ordinal,
          kind: value.kind,
          status: value.status,
          plan: {
            kind: value.kind,
            modelRole: value.modelRole,
            effort: value.effort,
            skill: value.skill,
            access: value.access,
          },
          input: value.input,
          classification:
            value.kind === "classify" && value.outputJson !== null
              ? TaskClassificationSchema.parse(JSON.parse(value.outputJson))
              : null,
          output:
            value.outputJson === null || value.kind === "classify"
              ? null
              : ContextPacketSchema.parse(JSON.parse(value.outputJson)),
          error: value.error,
          startedAt: value.startedAt,
          completedAt: value.completedAt,
        });
      });
  }

  appendEvent(input: AppendRunEvent): void {
    const value = AppendRunEventSchema.parse(input);
    this.#database
      .query<void, [string, string, string, string]>(
        `
        INSERT INTO run_events(run_id, event_type, payload_json, created_at)
        VALUES (?, ?, ?, ?)
      `,
      )
      .run(value.runId, value.type, value.payload, this.#clock());
  }

  listEvents(runId: string): RunEvent[] {
    return this.#database
      .query<RunEventRow, [string]>(
        `
        SELECT
          id,
          run_id AS runId,
          event_type AS type,
          payload_json AS payload,
          created_at AS createdAt
        FROM run_events
        WHERE run_id = ?
        ORDER BY id ASC
      `,
      )
      .all(runId)
      .map((row) => RunEventSchema.parse(RunEventRowSchema.parse(row)));
  }

  close(): void {
    this.#database.close();
  }
}
