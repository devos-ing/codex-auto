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
    const prompt = [
      "This benchmark candidate is already approved to implement the task as written with workspace-write access.",
      "Treat the task as the approved design and implementation authorization.",
      "Do not pause to ask for additional plan, design, or workspace-write approval. Implement and verify it now.",
      `Task:\n${value.task}`,
    ].join("\n\n");
    await this.#runner.run(
      {
        model: value.baseline.model,
        effort: value.baseline.effort,
        sandbox: "workspace-write",
        cwd: value.worktreePath,
        prompt,
        outputSchemaJson: null,
      },
      (event) => emitEvent(ParticipantEventSchema.parse({ type: event.type, payload: JSON.stringify(event) })),
      signal,
    );
    return ParticipantResultSchema.parse({ autoRunId: null, invocationCount: 1, stageMetrics: [] });
  }
}
