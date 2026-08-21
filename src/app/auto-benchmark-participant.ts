import { StageMetricsSchema } from "../features/benchmark/benchmark.ts";
import { aggregateParticipantMetrics } from "../features/benchmark/metrics.ts";
import { type BenchmarkParticipant, ParticipantEventSchema, ParticipantInputSchema, ParticipantResultSchema } from "../features/benchmark/ports.ts";
import type { Orchestrator } from "../features/orchestration/orchestrator.ts";
import type { RunLedger } from "../features/runs/run-ledger.ts";

export class AutoBenchmarkParticipant implements BenchmarkParticipant {
  readonly #ledger: RunLedger;
  readonly #orchestrator: Orchestrator;
  constructor(ledger: RunLedger, orchestrator: Orchestrator) { this.#ledger = ledger; this.#orchestrator = orchestrator; }
  async run(input: Parameters<BenchmarkParticipant["run"]>[0], emitEvent: Parameters<BenchmarkParticipant["run"]>[1], signal?: AbortSignal): ReturnType<BenchmarkParticipant["run"]> {
    if (signal?.aborted) throw new Error("Benchmark participant aborted.");
    const value = ParticipantInputSchema.parse(input);
    const run = this.#ledger.createRun({ task: value.task, repoPath: value.worktreePath, autoApprove: true });
    const completed = await this.#orchestrator.process(run.id, signal);
    if (completed.status !== "completed") throw new Error(`Auto benchmark run did not complete: ${completed.status}`);
    const events = this.#ledger.listEvents(run.id);
    const attempts = this.#ledger.listStageAttempts(run.id).filter((attempt) => attempt.status === "completed");
    for (const event of events) emitEvent(ParticipantEventSchema.parse({ type: event.type, payload: event.payload }));
    let eventStart = 0;
    const stageMetrics = attempts.map((attempt) => {
      const relativeEnd = events.slice(eventStart).findIndex((event) => event.type === "turn.completed" || event.type === "codex.turn.completed");
      const eventEnd = relativeEnd < 0 ? eventStart : eventStart + relativeEnd + 1;
      const payloads = events.slice(eventStart, eventEnd).map((event) => event.payload);
      eventStart = eventEnd;
      const durationMs = attempt.completedAt === null ? 0 : Math.max(0, Date.parse(attempt.completedAt) - Date.parse(attempt.startedAt));
      const metrics = aggregateParticipantMetrics(payloads, 1, durationMs);
      return StageMetricsSchema.parse({ stage: attempt.kind, modelRole: attempt.plan.modelRole, effort: attempt.plan.effort, tokens: metrics.tokens, reconnectCount: metrics.reconnectCount, executionMs: durationMs });
    });
    return ParticipantResultSchema.parse({ autoRunId: run.id, invocationCount: attempts.length, stageMetrics });
  }
}
