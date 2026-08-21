# Real-task dogfooding benchmark

Status: approved design

Date: 2026-08-21

## Purpose

Codex Auto needs evidence that its additional classification, research, planning,
implementation, and review stages improve real software-development outcomes enough
to justify their token and time cost. The benchmark will compare Codex Auto with one
ordinary direct `codex exec` run while developing real Codex Auto enhancements.

The primary decision rule is quality first. A cheaper run does not win when it fails
the task. When both variants meet the same acceptance checks, the report compares
token usage and elapsed time.

## Goals

- Turn a real development ticket into a paired Auto-versus-Normal experiment.
- Start both variants from the same immutable repository commit.
- Record participant token usage, elapsed time, verification results, and result
  quality.
- Keep evaluator cost separate from participant cost.
- Produce a durable Markdown and JSON report that explains how each result was
  obtained.
- Resume an interrupted benchmark without silently duplicating completed trials.

## Non-goals

- A synthetic coding leaderboard.
- Automatic merging of the winning implementation.
- A single weighted score that hides quality, cost, or time trade-offs.
- Dollar-cost estimates in V1; model pricing changes independently of a stored run.
- Parallel participant execution, which would make rate-limit and network conditions
  harder to compare.
- Multiple Normal baselines or configurable evaluator panels in V1.

## User workflow

The user supplies a real task, a committed base revision, and one or more acceptance
commands:

```bash
codex-auto benchmark task \
  "Add per-stage Codex context isolation" \
  --repo . \
  --base HEAD \
  --verify "bun run check" \
  --mode trial
```

`trial` mode runs one Auto and one Normal trial. `publish` mode defaults to three
repetitions per variant and reports medians. The CLI prints the number of Codex runs
and asks for one benchmark-level confirmation before allowing writes inside temporary
worktrees. `--yes` is available for explicitly authorized non-interactive use.

The CLI returns a durable benchmark ID. The user can then run:

```bash
codex-auto benchmark status <benchmark-id>
codex-auto benchmark approve <benchmark-id>
codex-auto benchmark resume <benchmark-id>
codex-auto benchmark report <benchmark-id> --format markdown
```

The report never merges a candidate. It preserves both patches and leaves adoption
to the user.

## Experimental protocol

Before execution, the coordinator records:

- the task and acceptance commands;
- the target repository and resolved base commit;
- the Codex CLI version;
- the Codex Auto package version and controller Git commit;
- the Normal baseline model and reasoning effort;
- the benchmark mode, repetition count, and order seed.

The controller runs outside both candidate worktrees and must remain unchanged for
the experiment. For each repetition it creates two fresh worktrees from the same base
commit. The order seed determines whether Auto or Normal runs first, and the order
alternates across repetitions.

The Auto variant runs the complete route, including classification, investigation,
planning, implementation, and review. It may automatically cross its implementation
approval gate only because the user approved the benchmark and all candidate writes
are confined to its temporary worktree.

The Normal variant performs one ordinary workspace-writing `codex exec` with the same
task text. It uses the manifest's fixed baseline model and effort and receives no Auto
route or explicit methodology skill. Both variants inherit the same repository
instructions, Codex installation, and user configuration.

After each participant finishes, the coordinator runs the same acceptance commands
inside that participant's worktree and captures its Git diff. A fresh read-only
evaluator receives the task, acceptance results, and an unlabeled patch. It does not
receive the participant's route, model, transcript, or A/B identity.

Participant runs are sequential. Evaluation occurs after both participants have
finished so evaluator activity cannot affect their ordering.

## Measurements

### Token usage

Token metrics are derived from Codex `turn.completed` JSONL events and summed across
all participant invocations:

- input tokens;
- cached input tokens;
- uncached input tokens, calculated as input minus cached input;
- output tokens;
- reasoning output tokens;
- Codex invocation count;
- reconnect and retry event count.

Auto totals include every route stage. Normal totals include its single direct run.
Evaluator tokens are recorded under evaluator metrics and never added to either
participant total.

### Time

The report separates:

- participant execution time, from the first Codex process start to its final exit;
- acceptance-verification time;
- evaluator time;
- worktree setup and cleanup time;
- total benchmark wall time.

The primary time comparison uses participant execution time. Auto stage durations are
also shown so its overhead is attributable rather than opaque.

### Result quality

Deterministic quality evidence includes every acceptance command, exit code, duration,
and captured output. A participant passes the deterministic gate only when every
acceptance command succeeds.

The blind evaluator returns separate integer ratings from 0 through 4 for:

- correctness;
- scope discipline;
- maintainability.

It also returns a short rationale and any blocking defect. Reviewer ratings remain
separate dimensions; V1 does not combine them with tokens or time into one score.

Results are classified as:

- `passed`: the participant completed and all acceptance commands passed;
- `failed`: the participant completed but its implementation or verification failed;
- `invalid`: authentication, network, process startup, or benchmark infrastructure
  prevented a valid quality observation;
- `interrupted`: execution stopped before a terminal result and can be explicitly
  resumed.

`ready_for_evaluation` is the internal post-verification state. It retains participant evidence until the blind evaluation completes.

Summary comparison proceeds in this order:

1. valid-task pass rate;
2. blind quality dimensions;
3. median participant token usage among passing trials;
4. median participant execution time among passing trials;
5. invalid-run and reconnect counts.

## Architecture

The benchmark is a large feature module with infrastructure injected at the CLI
composition root.

```text
CLI composition root
  -> benchmark feature coordinator
       -> worktree contract       <- Git infrastructure adapter
       -> participant contract    <- Auto and direct Codex adapters
       -> verification contract   <- system-process adapter
       -> evaluator contract      <- read-only Codex adapter
       -> benchmark ledger        <- SQLite adapter
       -> report renderer
```

`features/benchmark` owns Zod schemas, experiment scheduling, state transitions,
metric aggregation, comparison rules, and report models. It does not import Bun
SQLite, access the filesystem, run Git, or spawn a process.

`infrastructure/git` owns temporary worktree creation, diff capture, and cleanup.
`infrastructure/codex` supplies both participant adapters and the blind evaluator by
reusing the argument-safe Codex process boundary. `infrastructure/system` executes
acceptance commands. `infrastructure/sqlite` implements the benchmark ledger. The CLI
is the only module that wires these concrete implementations.

All runtime boundaries and persisted JSON use Zod schemas. TypeScript source continues
to ban both `any` and `unknown`.

## Persistence

SQLite schema migration V3 adds three tables:

```text
benchmark_runs
  id, task, repo_path, base_commit, mode, repetition_count, order_seed,
  controller_version, controller_commit, codex_version, baseline_json,
  acceptance_json, status, created_at, updated_at

benchmark_trials
  id, benchmark_id, variant, repetition, order_index, status,
  auto_run_id, attempt_json, participant_metrics_json, verification_json,
  quality_json, evaluator_metrics_json, diff_patch, error,
  started_at, completed_at

benchmark_events
  id, benchmark_id, trial_id, event_type, payload_json, created_at
```

The ledger enforces:

```text
UNIQUE(benchmark_id, variant, repetition)
```

Structured attempt history remains in `attempt_json` in V1 to avoid adding another
table before query needs justify it. Every update parses the complete value through
its Zod schema.

Auto trials link to their ordinary durable run through `auto_run_id`. Normal trials
store equivalent Codex JSONL events in `benchmark_events` so both variants use the
same metrics parser.

## Recovery and cleanup

The benchmark coordinator uses the existing lease and owner-token pattern. A resume
operation never recreates a completed trial. A stale running trial is marked
`interrupted`, its partial attempt and metrics are retained, and an explicit resume
starts a fresh attempt from the same base commit in a fresh worktree.

Only the final valid attempt enters pass-rate, quality, token, and time comparison.
Invalid and interrupted attempt cost remains visible as operational overhead. There
is no silent retry.

Before removing a worktree, the adapter persists its patch, participant events,
verification output, and error. Successful worktrees for both variants are removed automatically.
`--keep-worktrees` retains them for debugging. A doctor check reports abandoned
benchmark worktrees after crashes and offers their explicit paths for manual cleanup.

## Reporting

The Markdown report contains:

1. task, acceptance criteria, immutable versions, base commit, and order seed;
2. a quality-first summary table for Auto and Normal;
3. per-trial token, time, verification, retry, and reviewer evidence;
4. Auto stage-level cost and duration;
5. evaluator cost shown separately;
6. invalid or interrupted attempts;
7. links or paths to both patches.

The JSON report exposes the same validated report model for later visualization. V1
does not declare a universal winner when quality dimensions conflict; it explains the
trade-off.

## Testing strategy

Unit tests cover manifest parsing, schedule ordering, state transitions, metrics
aggregation, status classification, median calculation, and report rendering.

Integration tests use a temporary Git repository plus injected fake participants,
verifier, evaluator, clock, and ID source. They prove that both variants start from the
same commit, writes remain isolated, completed trials are not duplicated on resume,
invalid trials do not reduce quality pass rate, and evaluator metrics do not enter
participant totals.

SQLite migration tests start from both V1 and V2 databases. CLI tests cover task,
status, resume, report, confirmation, and invalid-manifest behavior. `bun run check`
must remain green, and the source-policy test continues enforcing the `any` and
`unknown` ban.

A live Codex benchmark is opt-in and excluded from normal CI. The first live trial
uses the real context-isolation enhancement because it has measurable token cost,
meaningful architecture work, and deterministic repository checks.

## Delivery sequence

1. Add benchmark domain schemas, scheduling, metrics, and report-model tests.
2. Add the V3 SQLite migration and benchmark ledger contract tests.
3. Add the Git worktree and acceptance-command infrastructure adapters.
4. Add Auto, Normal, and blind-evaluator participant adapters.
5. Add coordinator state transitions, leases, resume behavior, and integration tests.
6. Add `benchmark task`, `status`, `resume`, and `report` CLI composition.
7. Add Markdown and JSON report renderers plus a fake-run demonstration fixture.
8. Create a clean repository baseline commit.
9. Run the first real paired benchmark on the context-isolation enhancement.
10. Review both patches and publish the first dogfooding report.

## First real benchmark

The initial ticket is:

> Isolate each Codex stage's skills and plugin context so it loads only the selected
> methodology skill and required MCP capabilities while preserving authentication,
> structured events, durable recovery, and current routing behavior.

Its acceptance evidence includes `bun run check`, focused process-argument and context
selection tests, before-and-after token telemetry, and an architecture review. Token
reduction is reported as an outcome rather than a hard correctness threshold because
network conditions and upstream Codex context can vary.

## Prerequisites and rollout

Real paired execution requires a clean committed base revision. The current repository
does not yet have an initial commit, so implementation can be tested with temporary
fixtures but the first live dogfooding run must wait for an explicitly approved
baseline commit.

The benchmark feature itself is bootstrap infrastructure and is not used to benchmark
its own implementation. Starting with the following context-isolation ticket avoids a
circular experiment and gives the long-term history a clear first sample.
