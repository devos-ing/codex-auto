import {
  type BenchmarkParticipant,
  ParticipantEventSchema,
  ParticipantInputSchema,
  ParticipantResultSchema,
} from "../../features/benchmark/ports.ts";
import type { CodexProcessRunner } from "./codex-stage-executor.ts";

export class DirectBenchmarkParticipant implements BenchmarkParticipant {
  readonly #runner: CodexProcessRunner;
  constructor(runner: CodexProcessRunner) {
    this.#runner = runner;
  }
  async run(
    input: Parameters<BenchmarkParticipant["run"]>[0],
    emitEvent: Parameters<BenchmarkParticipant["run"]>[1],
    signal?: AbortSignal,
  ): ReturnType<BenchmarkParticipant["run"]> {
    const value = ParticipantInputSchema.parse(input);
    await this.#runner.run(
      {
        model: value.baseline.model,
        effort: value.baseline.effort,
        sandbox: "workspace-write",
        cwd: value.worktreePath,
        prompt: value.task,
        outputSchemaJson: null,
      },
      (event) => emitEvent(ParticipantEventSchema.parse({ type: event.type, payload: JSON.stringify(event) })),
      signal,
    );
    return ParticipantResultSchema.parse({ autoRunId: null, invocationCount: 1, stageMetrics: [] });
  }
}
