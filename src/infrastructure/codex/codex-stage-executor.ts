import { z } from "zod";
import {
  ClassificationRequestSchema,
  StageExecutionRequestSchema,
  type ClassificationRequest,
  type StageExecutionRequest,
  type StageExecutor,
} from "../../features/orchestration/orchestrator.ts";
import { ContextPacketSchema, ReviewContextPacketSchema, type ContextPacket } from "../../features/runs/run.ts";
import { TaskClassificationSchema, type TaskClassification } from "../../features/routing/classification.ts";
import { classifierStage } from "../../features/routing/route-policy.ts";
import {
  CodexProcessRequestSchema,
  CodexProcessResultSchema,
  type CodexJsonEvent,
  type CodexProcessRequest,
  type CodexProcessResult,
} from "./codex-process.ts";

const ModelConfigSchema = z.object({
  luna: z.string().min(1),
  terra: z.string().min(1),
  sol: z.string().min(1),
});

type ModelConfig = z.infer<typeof ModelConfigSchema>;

export type CodexProcessRunner = {
  run(
    request: CodexProcessRequest,
    emitEvent: (event: CodexJsonEvent) => void,
    signal?: AbortSignal,
  ): Promise<CodexProcessResult>;
};

export type CodexEventSink = (runId: string, event: CodexJsonEvent) => void;

const defaultModels: ModelConfig = {
  luna: "gpt-5.6-luna",
  terra: "gpt-5.6-terra",
  sol: "gpt-5.6-sol",
};

export class CodexStageExecutor implements StageExecutor {
  readonly #runner: CodexProcessRunner;
  readonly #models: ModelConfig;
  readonly #eventSink: CodexEventSink;

  constructor(
    runner: CodexProcessRunner,
    modelOverrides: Partial<ModelConfig> = {},
    eventSink: CodexEventSink = () => undefined,
  ) {
    this.#runner = runner;
    this.#models = ModelConfigSchema.parse({ ...defaultModels, ...modelOverrides });
    this.#eventSink = eventSink;
  }

  async classify(request: ClassificationRequest, signal?: AbortSignal): Promise<TaskClassification> {
    const value = ClassificationRequestSchema.parse(request);
    const selected = classifierStage();
    const prompt = [
      "You are the Codex Auto task classifier.",
      "Report task properties only. Do not choose a model, skill, workflow, or budget.",
      "Use repository evidence when available and return only the required structured result.",
      `Task: ${value.task}`,
    ].join("\n\n");
    const result = CodexProcessResultSchema.parse(
      await this.#runner.run(
        {
          model: this.#models[selected.modelRole],
          effort: selected.effort,
          sandbox: selected.access,
          cwd: value.repoPath,
          prompt,
          outputSchemaJson: JSON.stringify(z.toJSONSchema(TaskClassificationSchema)),
        },
        (event) => this.#eventSink(value.runId, event),
        signal,
      ),
    );
    return TaskClassificationSchema.parse(JSON.parse(result.finalOutput));
  }

  async execute(request: StageExecutionRequest, signal?: AbortSignal): Promise<ContextPacket> {
    const value = StageExecutionRequestSchema.parse(request);
    const skillInstruction =
      value.stage.skill === null
        ? "No methodology skill is selected for this stage."
        : `Use the $${value.stage.skill} skill for this stage. Auto owns routing; the skill owns methodology.`;
    const stageInstructions: string[] = [];
    if (value.stage.kind === "review") {
      stageInstructions.push(
        "Report every review finding in reviewFindings with priority P0, P1, P2, or P3, a concise summary, concrete evidence, and the required change. Return an empty reviewFindings array when the review is clean.",
        "P0, P1, and P2 require another implementation pass. P3 is advisory and does not block completion.",
      );
    }
    if (value.stage.kind === "implement") {
      const blockingFindings = value.priorPackets.flatMap((packet) =>
        (packet.reviewFindings ?? []).filter((finding) => finding.priority !== "P3"),
      );
      if (blockingFindings.length > 0) {
        stageInstructions.push(
          `This is a revision implementation pass. Resolve every blocking review finding and provide verification evidence: ${JSON.stringify(blockingFindings)}`,
        );
      }
    }
    const prompt = [
      `You are executing the ${value.stage.kind} stage for Codex Auto run ${value.runId}.`,
      skillInstruction,
      ...stageInstructions,
      `Task: ${value.task}`,
      `Classification: ${JSON.stringify(value.classification)}`,
      `Prior Context Packets: ${JSON.stringify(value.priorPackets)}`,
      "Do not silently redesign the approved contract. If repository evidence contradicts it, return an escalation packet with the evidence and decision required.",
      "Return only the required Context Packet.",
    ].join("\n\n");
    const processRequest = CodexProcessRequestSchema.parse({
      model: this.#models[value.stage.modelRole],
      effort: value.stage.effort,
      sandbox: value.stage.access,
      cwd: value.repoPath,
      prompt,
      outputSchemaJson: JSON.stringify(
        z.toJSONSchema(value.stage.kind === "review" ? ReviewContextPacketSchema : ContextPacketSchema),
      ),
    });
    const result = CodexProcessResultSchema.parse(
      await this.#runner.run(processRequest, (event) => this.#eventSink(value.runId, event), signal),
    );
    const output = JSON.parse(result.finalOutput);
    return value.stage.kind === "review" ? ReviewContextPacketSchema.parse(output) : ContextPacketSchema.parse(output);
  }
}
