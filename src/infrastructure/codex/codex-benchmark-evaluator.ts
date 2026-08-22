import { z } from "zod";
import { BenchmarkEffortSchema, QualityEvaluationSchema } from "../../features/benchmark/benchmark.ts";
import { EvaluationInputSchema, type EvaluationPort, ParticipantEventSchema } from "../../features/benchmark/ports.ts";
import type { CodexProcessRunner } from "./codex-stage-executor.ts";

const EvaluatorConfigSchema = z.object({ model: z.string().min(1), effort: BenchmarkEffortSchema });
type EvaluatorConfig = z.infer<typeof EvaluatorConfigSchema>;

export class CodexBenchmarkEvaluator implements EvaluationPort {
  readonly #runner: CodexProcessRunner;
  readonly #config: EvaluatorConfig;
  constructor(runner: CodexProcessRunner, config: EvaluatorConfig) {
    this.#runner = runner;
    this.#config = EvaluatorConfigSchema.parse(config);
  }
  async evaluate(
    input: Parameters<EvaluationPort["evaluate"]>[0],
    emitEvent: Parameters<EvaluationPort["evaluate"]>[1],
    signal?: AbortSignal,
  ): ReturnType<EvaluationPort["evaluate"]> {
    const value = EvaluationInputSchema.parse(input);
    const prompt = [
      "Evaluate this candidate patch independently.",
      "Rate correctness, scope discipline, and maintainability as separate integers from 0 through 4.",
      "Return a short rationale and a blocking defect when one exists.",
      `Task:\n${value.task}`,
      `Acceptance evidence:\n${JSON.stringify(value.verification)}`,
      `Patch:\n${value.diffPatch}`,
    ].join("\n\n");
    const result = await this.#runner.run(
      {
        model: this.#config.model,
        effort: this.#config.effort,
        sandbox: "read-only",
        cwd: process.cwd(),
        prompt,
        outputSchemaJson: JSON.stringify(z.toJSONSchema(QualityEvaluationSchema)),
      },
      (event) => emitEvent(ParticipantEventSchema.parse({ type: event.type, payload: JSON.stringify(event) })),
      signal,
    );
    return QualityEvaluationSchema.parse(JSON.parse(result.finalOutput));
  }
}
