import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { z } from "zod";
import {
  AutoRunStartedPayloadSchema,
  AppendTrialEventSchema,
  BenchmarkAttemptSchema,
  BenchmarkEventSchema,
  BenchmarkRunSchema,
  BenchmarkTrialSchema,
  CompleteEvaluationSchema,
  FinishParticipantSchema,
  InvalidateTrialSchema,
  UpdateBenchmarkAttemptSchema,
  type AppendTrialEvent,
  type BenchmarkCreate,
  type BenchmarkEvent,
  type BenchmarkRun,
  type BenchmarkStatus,
  type BenchmarkTrial,
  type CompleteEvaluation,
  type FinishParticipant,
  type InvalidateTrial,
  type UpdateBenchmarkAttempt,
} from "../../features/benchmark/benchmark.ts";
import type { BenchmarkLedger, InterruptedMetricsAggregator } from "../../features/benchmark/benchmark-ledger.ts";
import type { TrialScheduleItem } from "../../features/benchmark/schedule.ts";

const BenchmarkRunRowSchema = z.object({
  id: z.string(),
  task: z.string(),
  repoPath: z.string(),
  baseCommit: z.string(),
  mode: z.string(),
  repetitionCount: z.number(),
  orderSeed: z.number(),
  controllerVersion: z.string(),
  controllerCommit: z.string(),
  codexVersion: z.string(),
  baselineJson: z.string(),
  acceptanceJson: z.string(),
  keepWorktrees: z.number(),
  status: z.string(),
  ownerToken: z.string().nullable(),
  leaseExpiresAt: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
const BenchmarkTrialRowSchema = z.object({
  id: z.string(),
  benchmarkId: z.string(),
  variant: z.string(),
  repetition: z.number(),
  orderIndex: z.number(),
  status: z.string(),
  autoRunId: z.string().nullable(),
  attemptJson: z.string(),
  participantMetricsJson: z.string().nullable(),
  verificationJson: z.string().nullable(),
  qualityJson: z.string().nullable(),
  evaluatorMetricsJson: z.string().nullable(),
  diffPatch: z.string(),
  error: z.string().nullable(),
  startedAt: z.string().nullable(),
  completedAt: z.string().nullable(),
});
const BenchmarkEventRowSchema = z.object({
  id: z.number(),
  benchmarkId: z.string(),
  trialId: z.string(),
  type: z.string(),
  payload: z.string(),
  createdAt: z.string(),
});
const ClaimRowSchema = z.object({ ownerToken: z.string().nullable(), leaseExpiresAt: z.string().nullable() });
type BenchmarkRunRow = z.infer<typeof BenchmarkRunRowSchema>;
type BenchmarkTrialRow = z.infer<typeof BenchmarkTrialRowSchema>;
type BenchmarkEventRow = z.infer<typeof BenchmarkEventRowSchema>;
type LedgerOptions = {
  clock?: () => string;
  createId?: () => string;
  aggregateInterruptedMetrics?: InterruptedMetricsAggregator;
};

const RUN_COLUMNS = `
  id, task, repo_path AS repoPath, base_commit AS baseCommit, mode,
  repetition_count AS repetitionCount, order_seed AS orderSeed,
  controller_version AS controllerVersion, controller_commit AS controllerCommit,
  codex_version AS codexVersion, baseline_json AS baselineJson, acceptance_json AS acceptanceJson,
  keep_worktrees AS keepWorktrees, status, owner_token AS ownerToken,
  lease_expires_at AS leaseExpiresAt, created_at AS createdAt, updated_at AS updatedAt`;
const TRIAL_COLUMNS = `
  id, benchmark_id AS benchmarkId, variant, repetition, order_index AS orderIndex, status,
  auto_run_id AS autoRunId, attempt_json AS attemptJson, participant_metrics_json AS participantMetricsJson,
  verification_json AS verificationJson, quality_json AS qualityJson,
  evaluator_metrics_json AS evaluatorMetricsJson, diff_patch AS diffPatch, error,
  started_at AS startedAt, completed_at AS completedAt`;

export class SqliteBenchmarkLedger implements BenchmarkLedger {
  readonly #database: Database;
  readonly #clock: () => string;
  readonly #createId: () => string;
  readonly #aggregateInterruptedMetrics: InterruptedMetricsAggregator | null;

  constructor(path: string, options: LedgerOptions = {}) {
    mkdirSync(dirname(path), { recursive: true });
    this.#database = new Database(path, { create: true, strict: true });
    this.#clock = options.clock ?? (() => new Date().toISOString());
    this.#createId = options.createId ?? (() => crypto.randomUUID());
    this.#aggregateInterruptedMetrics = options.aggregateInterruptedMetrics ?? null;
    this.#migrate();
  }

  close(): void {
    this.#database.close();
  }

  #migrate(): void {
    this.#database.exec("PRAGMA foreign_keys = ON");
    this.#database.exec("PRAGMA journal_mode = WAL");
    const migrate = this.#database.transaction(() => {
      this.#database.exec(`
        CREATE TABLE IF NOT EXISTS schema_migrations (
          version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS benchmark_runs (
          id TEXT PRIMARY KEY, task TEXT NOT NULL, repo_path TEXT NOT NULL, base_commit TEXT NOT NULL,
          mode TEXT NOT NULL, repetition_count INTEGER NOT NULL, order_seed INTEGER NOT NULL,
          controller_version TEXT NOT NULL, controller_commit TEXT NOT NULL, codex_version TEXT NOT NULL,
          baseline_json TEXT NOT NULL, acceptance_json TEXT NOT NULL, keep_worktrees INTEGER NOT NULL DEFAULT 0,
          status TEXT NOT NULL, owner_token TEXT, lease_expires_at TEXT,
          created_at TEXT NOT NULL, updated_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS benchmark_trials (
          id TEXT PRIMARY KEY, benchmark_id TEXT NOT NULL REFERENCES benchmark_runs(id) ON DELETE CASCADE,
          variant TEXT NOT NULL, repetition INTEGER NOT NULL, order_index INTEGER NOT NULL, status TEXT NOT NULL,
          auto_run_id TEXT, attempt_json TEXT NOT NULL, participant_metrics_json TEXT,
          verification_json TEXT, quality_json TEXT, evaluator_metrics_json TEXT,
          diff_patch TEXT NOT NULL DEFAULT '', error TEXT, started_at TEXT, completed_at TEXT,
          UNIQUE(benchmark_id, variant, repetition)
        );
        CREATE TABLE IF NOT EXISTS benchmark_events (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          benchmark_id TEXT NOT NULL REFERENCES benchmark_runs(id) ON DELETE CASCADE,
          trial_id TEXT NOT NULL REFERENCES benchmark_trials(id) ON DELETE CASCADE,
          event_type TEXT NOT NULL, payload_json TEXT NOT NULL, created_at TEXT NOT NULL
        );
      `);
      this.#database
        .query<void, [string]>("INSERT OR IGNORE INTO schema_migrations(version, applied_at) VALUES (3, ?)")
        .run(this.#clock());
    });
    migrate.immediate();
  }

  createBenchmark(input: BenchmarkCreate, schedule: TrialScheduleItem[]): BenchmarkRun {
    const value = BenchmarkRunSchema.omit({ id: true, status: true, createdAt: true, updatedAt: true }).parse(input);
    const id = this.#createId();
    const now = this.#clock();
    const create = this.#database.transaction(() => {
      this.#database
        .query<
          void,
          [
            string,
            string,
            string,
            string,
            string,
            number,
            number,
            string,
            string,
            string,
            string,
            string,
            number,
            string,
            string,
          ]
        >(
          `
        INSERT INTO benchmark_runs(id, task, repo_path, base_commit, mode, repetition_count, order_seed,
          controller_version, controller_commit, codex_version, baseline_json, acceptance_json,
          keep_worktrees, status, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'awaiting_approval', ?, ?)
      `,
        )
        .run(
          id,
          value.task,
          value.repoPath,
          value.baseCommit,
          value.mode,
          value.repetitionCount,
          value.orderSeed,
          value.controllerVersion,
          value.controllerCommit,
          value.codexVersion,
          JSON.stringify(value.baseline),
          JSON.stringify(value.acceptanceCommands),
          value.keepWorktrees ? 1 : 0,
          now,
          now,
        );
      const insertTrial = this.#database.query<void, [string, string, string, number, number]>(`
        INSERT INTO benchmark_trials(id, benchmark_id, variant, repetition, order_index, status, attempt_json)
        VALUES (?, ?, ?, ?, ?, 'scheduled', '[]')`);
      for (const item of schedule)
        insertTrial.run(this.#createId(), id, item.variant, item.repetition, item.orderIndex);
    });
    create.immediate();
    return BenchmarkRunSchema.parse({ id, ...value, status: "awaiting_approval", createdAt: now, updatedAt: now });
  }

  getBenchmark(id: string): BenchmarkRun | null {
    const row = this.#database
      .query<BenchmarkRunRow, [string]>(`SELECT ${RUN_COLUMNS} FROM benchmark_runs WHERE id = ?`)
      .get(id);
    return row === null ? null : this.#decodeRun(row);
  }
  listTrials(benchmarkId: string): BenchmarkTrial[] {
    return this.#database
      .query<BenchmarkTrialRow, [string]>(
        `SELECT ${TRIAL_COLUMNS} FROM benchmark_trials WHERE benchmark_id = ? ORDER BY order_index ASC`,
      )
      .all(benchmarkId)
      .map((row) => this.#decodeTrial(row));
  }
  approveBenchmark(id: string): void {
    const result = this.#database
      .query<void, [string, string]>(
        `UPDATE benchmark_runs SET status = 'created', updated_at = ? WHERE id = ? AND status = 'awaiting_approval'`,
      )
      .run(this.#clock(), id);
    if (result.changes !== 1) throw new Error(`Benchmark ${id} is not awaiting approval.`);
  }
  claimBenchmark(id: string, ownerToken: string, leaseExpiresAt: string): boolean {
    const claim = this.#database.transaction(() => {
      const row = this.#database
        .query<z.infer<typeof ClaimRowSchema>, [string]>(
          `SELECT owner_token AS ownerToken, lease_expires_at AS leaseExpiresAt FROM benchmark_runs WHERE id = ?`,
        )
        .get(id);
      if (row === null) throw new Error(`Benchmark not found: ${id}`);
      const current = ClaimRowSchema.parse(row);
      const now = this.#clock();
      const stale =
        current.ownerToken !== null &&
        current.ownerToken !== ownerToken &&
        current.leaseExpiresAt !== null &&
        current.leaseExpiresAt <= now;
      if (current.ownerToken !== null && current.ownerToken !== ownerToken && !stale) return false;
      if (stale && current.ownerToken !== null) this.#recoverStaleTrials(id, current.ownerToken, now);
      this.#database
        .query<void, [string, string, string, string]>(
          `UPDATE benchmark_runs SET owner_token = ?, lease_expires_at = ?, status = 'running', updated_at = ? WHERE id = ?`,
        )
        .run(ownerToken, leaseExpiresAt, now, id);
      return true;
    });
    return claim.immediate();
  }
  renewBenchmarkClaim(id: string, ownerToken: string, leaseExpiresAt: string): boolean {
    return (
      this.#database
        .query<void, [string, string, string, string]>(
          `UPDATE benchmark_runs SET lease_expires_at = ?, updated_at = ? WHERE id = ? AND owner_token = ?`,
        )
        .run(leaseExpiresAt, this.#clock(), id, ownerToken).changes === 1
    );
  }
  releaseBenchmark(id: string, ownerToken: string): void {
    this.#database
      .query<void, [string, string, string]>(
        `UPDATE benchmark_runs SET owner_token = NULL, lease_expires_at = NULL, updated_at = ? WHERE id = ? AND owner_token = ?`,
      )
      .run(this.#clock(), id, ownerToken);
  }
  startTrial(trialId: string, ownerToken: string, attemptId: string, startedAt: string): boolean {
    const row = this.#database
      .query<BenchmarkTrialRow, [string]>(`SELECT ${TRIAL_COLUMNS} FROM benchmark_trials WHERE id = ?`)
      .get(trialId);
    if (row === null) return false;
    const trial = this.#decodeTrial(row);
    if (trial.status !== "scheduled" && trial.status !== "interrupted") return false;
    const attempts = [
      ...trial.attempts,
      BenchmarkAttemptSchema.parse({
        id: attemptId,
        worktreePath: null,
        status: "running",
        startedAt,
        completedAt: null,
        error: null,
        participantMetrics: null,
        verification: null,
        diffPatch: "",
      }),
    ];
    const result = this.#database
      .query<void, [string, string, string, string]>(
        `UPDATE benchmark_trials SET status = 'running', attempt_json = ?, started_at = ? WHERE id = ? AND EXISTS (SELECT 1 FROM benchmark_runs WHERE id = benchmark_trials.benchmark_id AND owner_token = ?)`,
      )
      .run(JSON.stringify(attempts), startedAt, trialId, ownerToken);
    return result.changes === 1;
  }
  finishParticipant(input: FinishParticipant): boolean {
    const value = FinishParticipantSchema.parse(input);
    return (
      this.#database
        .query<void, [string | null, string, string, string, string, string, string, string]>(
          `UPDATE benchmark_trials SET status = 'ready_for_evaluation', auto_run_id = ?, attempt_json = ?, participant_metrics_json = ?, verification_json = ?, diff_patch = ?, completed_at = ? WHERE id = ? AND status = 'running' AND EXISTS (SELECT 1 FROM benchmark_runs WHERE id = benchmark_trials.benchmark_id AND owner_token = ?)`,
        )
        .run(
          value.autoRunId,
          JSON.stringify(this.#replaceAttempt(value.trialId, value.attempt)),
          JSON.stringify(value.participantMetrics),
          JSON.stringify(value.verification),
          value.diffPatch,
          value.completedAt,
          value.trialId,
          value.ownerToken,
        ).changes === 1
    );
  }
  completeEvaluation(input: CompleteEvaluation): boolean {
    const value = CompleteEvaluationSchema.parse(input);
    const trial = this.#trialForUpdate(value.trialId);
    if (trial === null || trial.verification === null) return false;
    const status = trial.verification.passed ? "passed" : "failed";
    return (
      this.#database
        .query<void, [string, string, string | null, string, string, string]>(
          `UPDATE benchmark_trials SET status = ?, quality_json = ?, evaluator_metrics_json = ?, completed_at = ? WHERE id = ? AND status = 'ready_for_evaluation' AND EXISTS (SELECT 1 FROM benchmark_runs WHERE id = benchmark_trials.benchmark_id AND owner_token = ?)`,
        )
        .run(
          status,
          JSON.stringify(value.quality),
          value.evaluatorMetrics === null ? null : JSON.stringify(value.evaluatorMetrics),
          value.completedAt,
          value.trialId,
          value.ownerToken,
        ).changes === 1
    );
  }
  invalidateTrial(input: InvalidateTrial): boolean {
    const value = InvalidateTrialSchema.parse(input);
    return (
      this.#database
        .query<void, [string, string | null, string | null, string, string, string, string, string]>(
          `UPDATE benchmark_trials SET status = 'invalid', attempt_json = ?, participant_metrics_json = ?, verification_json = ?, diff_patch = ?, error = ?, completed_at = ? WHERE id = ? AND EXISTS (SELECT 1 FROM benchmark_runs WHERE id = benchmark_trials.benchmark_id AND owner_token = ?)`,
        )
        .run(
          JSON.stringify(this.#replaceAttempt(value.trialId, value.attempt)),
          value.attempt.participantMetrics === null ? null : JSON.stringify(value.attempt.participantMetrics),
          value.attempt.verification === null ? null : JSON.stringify(value.attempt.verification),
          value.attempt.diffPatch,
          value.error,
          value.completedAt,
          value.trialId,
          value.ownerToken,
        ).changes === 1
    );
  }
  updateAttempt(input: UpdateBenchmarkAttempt): boolean {
    const value = UpdateBenchmarkAttemptSchema.parse(input);
    return (
      this.#database
        .query<void, [string, string, string]>(
          `UPDATE benchmark_trials SET attempt_json = ? WHERE id = ? AND EXISTS (SELECT 1 FROM benchmark_runs WHERE id = benchmark_trials.benchmark_id AND owner_token = ?)`,
        )
        .run(JSON.stringify(this.#replaceAttempt(value.trialId, value.attempt)), value.trialId, value.ownerToken)
        .changes === 1
    );
  }
  appendTrialEvent(input: AppendTrialEvent): boolean {
    const value = AppendTrialEventSchema.parse(input);
    return (
      this.#database
        .query<void, [string, string, string, string, string, string, string, string]>(
          `INSERT INTO benchmark_events(benchmark_id, trial_id, event_type, payload_json, created_at) SELECT ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM benchmark_trials AS trial JOIN benchmark_runs AS benchmark ON benchmark.id = trial.benchmark_id WHERE trial.id = ? AND trial.benchmark_id = ? AND benchmark.owner_token = ?)`,
        )
        .run(
          value.benchmarkId,
          value.trialId,
          value.type,
          value.payload,
          this.#clock(),
          value.trialId,
          value.benchmarkId,
          value.ownerToken,
        ).changes === 1
    );
  }
  listTrialEvents(trialId: string): BenchmarkEvent[] {
    return this.#database
      .query<BenchmarkEventRow, [string]>(
        `SELECT id, benchmark_id AS benchmarkId, trial_id AS trialId, event_type AS type, payload_json AS payload, created_at AS createdAt FROM benchmark_events WHERE trial_id = ? ORDER BY id ASC`,
      )
      .all(trialId)
      .map((row) => BenchmarkEventSchema.parse(BenchmarkEventRowSchema.parse(row)));
  }
  finishBenchmark(id: string, ownerToken: string, status: BenchmarkStatus): boolean {
    return (
      this.#database
        .query<void, [string, string, string, string]>(
          `UPDATE benchmark_runs SET status = ?, updated_at = ? WHERE id = ? AND owner_token = ?`,
        )
        .run(status, this.#clock(), id, ownerToken).changes === 1
    );
  }

  #decodeRun(row: BenchmarkRunRow): BenchmarkRun {
    const value = BenchmarkRunRowSchema.parse(row);
    return BenchmarkRunSchema.parse({
      id: value.id,
      task: value.task,
      repoPath: value.repoPath,
      baseCommit: value.baseCommit,
      mode: value.mode,
      repetitionCount: value.repetitionCount,
      orderSeed: value.orderSeed,
      controllerVersion: value.controllerVersion,
      controllerCommit: value.controllerCommit,
      codexVersion: value.codexVersion,
      baseline: JSON.parse(value.baselineJson),
      acceptanceCommands: JSON.parse(value.acceptanceJson),
      keepWorktrees: value.keepWorktrees === 1,
      status: value.status,
      createdAt: value.createdAt,
      updatedAt: value.updatedAt,
    });
  }
  #decodeTrial(row: BenchmarkTrialRow): BenchmarkTrial {
    const value = BenchmarkTrialRowSchema.parse(row);
    return BenchmarkTrialSchema.parse({
      id: value.id,
      benchmarkId: value.benchmarkId,
      variant: value.variant,
      repetition: value.repetition,
      orderIndex: value.orderIndex,
      status: value.status,
      autoRunId: value.autoRunId,
      attempts: JSON.parse(value.attemptJson),
      participantMetrics: value.participantMetricsJson === null ? null : JSON.parse(value.participantMetricsJson),
      verification: value.verificationJson === null ? null : JSON.parse(value.verificationJson),
      quality: value.qualityJson === null ? null : JSON.parse(value.qualityJson),
      evaluatorMetrics: value.evaluatorMetricsJson === null ? null : JSON.parse(value.evaluatorMetricsJson),
      diffPatch: value.diffPatch,
      error: value.error,
      startedAt: value.startedAt,
      completedAt: value.completedAt,
    });
  }
  #trialForUpdate(id: string): BenchmarkTrial | null {
    const row = this.#database
      .query<BenchmarkTrialRow, [string]>(`SELECT ${TRIAL_COLUMNS} FROM benchmark_trials WHERE id = ?`)
      .get(id);
    return row === null ? null : this.#decodeTrial(row);
  }
  #replaceAttempt(
    trialId: string,
    attempt: z.infer<typeof BenchmarkAttemptSchema>,
  ): z.infer<typeof BenchmarkAttemptSchema>[] {
    const trial = this.#trialForUpdate(trialId);
    if (trial === null) return [attempt];
    const found = trial.attempts.findIndex((item) => item.id === attempt.id);
    return found < 0
      ? [...trial.attempts, attempt]
      : trial.attempts.map((item, index) => (index === found ? attempt : item));
  }
  #recoverStaleTrials(benchmarkId: string, previousOwner: string, now: string): void {
    for (const trial of this.listTrials(benchmarkId).filter((item) => item.status === "running")) {
      const events = this.listTrialEvents(trial.id);
      let eventStart = 0;
      for (let index = 0; index < events.length; index += 1) {
        if (events[index]?.type === "benchmark.recovered") eventStart = index + 1;
      }
      const currentEvents = events.slice(eventStart);
      const payloads = currentEvents.map((event) => event.payload);
      const runningAttempt = trial.attempts.find((attempt) => attempt.status === "running");
      const totalWallMs =
        runningAttempt === undefined ? 0 : Math.max(0, Date.parse(now) - Date.parse(runningAttempt.startedAt));
      const participantExecutionMs =
        runningAttempt?.participantStartedAt === null || runningAttempt?.participantStartedAt === undefined
          ? null
          : Math.max(0, Date.parse(now) - Date.parse(runningAttempt.participantStartedAt));
      const participantMetrics =
        participantExecutionMs === null
          ? null
          : (this.#aggregateInterruptedMetrics?.(payloads, participantExecutionMs) ?? null);
      let autoRunId = trial.autoRunId;
      for (const event of currentEvents) {
        if (event.type === "auto.run.started")
          autoRunId = AutoRunStartedPayloadSchema.parse(JSON.parse(event.payload)).autoRunId;
      }
      const attempts = trial.attempts.map((attempt) =>
        attempt.status === "running"
          ? BenchmarkAttemptSchema.parse({
              ...attempt,
              status: "interrupted",
              completedAt: now,
              error: "Recovered after stale lease.",
              participantMetrics,
              totalWallMs,
            })
          : attempt,
      );
      this.#database
        .query<void, [string, string | null, string | null, string, string]>(
          `UPDATE benchmark_trials SET status = 'interrupted', attempt_json = ?, participant_metrics_json = ?, auto_run_id = ?, error = 'Recovered after stale lease.', completed_at = ? WHERE id = ?`,
        )
        .run(
          JSON.stringify(attempts),
          participantMetrics === null ? null : JSON.stringify(participantMetrics),
          autoRunId,
          now,
          trial.id,
        );
      this.#database
        .query<void, [string, string, string, string]>(
          `INSERT INTO benchmark_events(benchmark_id, trial_id, event_type, payload_json, created_at) VALUES (?, ?, 'benchmark.recovered', ?, ?)`,
        )
        .run(benchmarkId, trial.id, JSON.stringify({ previousOwner, reason: "stale_lease" }), now);
    }
  }
}
