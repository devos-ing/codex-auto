import { z } from "zod";
import { serializeApprovedPlan } from "../../features/context/approved-plan.ts";
import type { StageContext } from "../../features/context/stage-context.ts";
import {
  ClassificationRequestSchema,
  StageExecutionRequestSchema,
  stageMethodologyInstruction,
  type ClassificationRequest,
  type StageExecutionRequest,
  type StageExecutor,
} from "../../features/orchestration/orchestrator.ts";
import {
  EscalationResolutionContextPacketSchema,
  ImplementationContextPacketSchema,
  PlanContextPacketSchema,
  PrePlanContextPacketSchema,
  ReviewContextPacketSchema,
  type ContextPacket,
} from "../../features/runs/run.ts";
import { TaskClassificationSchema, type TaskClassification } from "../../features/routing/classification.ts";
import { classifierStage, type StageKind } from "../../features/routing/route-policy.ts";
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

function packetSchemaFor(stage: StageKind): z.ZodType<ContextPacket> {
  switch (stage) {
    case "classify":
    case "grill":
    case "investigate":
    case "architecture":
      return PrePlanContextPacketSchema;
    case "plan":
      return PlanContextPacketSchema;
    case "implement":
      return ImplementationContextPacketSchema;
    case "review":
      return ReviewContextPacketSchema;
    case "resolve_escalation":
      return EscalationResolutionContextPacketSchema;
  }
}

function renderContext(context: StageContext | null): {
  planReference: string | null;
  plan: string | null;
  incremental: string;
} {
  if (context === null) return { planReference: null, plan: null, incremental: "null" };
  switch (context.targetStage) {
    case "plan":
      return { planReference: null, plan: null, incremental: JSON.stringify(context.investigation) };
    case "implement":
      return {
        planReference: JSON.stringify(context.planReference),
        plan: serializeApprovedPlan(context.approvedPlan),
        incremental: JSON.stringify({
          openStepIds: context.openStepIds,
          unresolvedFindings: context.unresolvedFindings,
          resolutionAdvice: context.resolutionAdvice,
        }),
      };
    case "review":
      return {
        planReference: JSON.stringify(context.planReference),
        plan: JSON.stringify(context.plan),
        incremental: JSON.stringify({
          implementation: context.implementation,
          resolutionAdvice: context.resolutionAdvice,
        }),
      };
    case "resolve_escalation":
      return {
        planReference: JSON.stringify(context.planReference),
        plan: serializeApprovedPlan(context.approvedPlan),
        incremental: JSON.stringify({
          affectedStepId: context.affectedStepId,
          contradictionEvidence: context.contradictionEvidence,
          decisionRequired: context.decisionRequired,
        }),
      };
  }
}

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
    const context = renderContext(value.stageContext);
    const prompt = [
      "Codex Auto structured stage execution v1.",
      `Task: ${value.task}`,
      ...(context.planReference === null ? [] : [`Pinned Plan Reference: ${context.planReference}`]),
      ...(context.plan === null ? [] : [`Approved Plan Context: ${context.plan}`]),
      `Incremental Context: ${context.incremental}`,
      `Stage Instruction: Execute ${value.stage.kind}.`,
      stageMethodologyInstruction(value),
      "Do not silently redesign the approved contract. If repository evidence contradicts it, return an escalation packet with the evidence and decision required.",
      "Return only the required Context Packet.",
    ].join("\n\n");
    const outputSchema = packetSchemaFor(value.stage.kind);
    const processRequest = CodexProcessRequestSchema.parse({
      model: this.#models[value.stage.modelRole],
      effort: value.stage.effort,
      sandbox: value.stage.access,
      cwd: value.repoPath,
      prompt,
      outputSchemaJson: JSON.stringify(z.toJSONSchema(outputSchema)),
    });
    const result = CodexProcessResultSchema.parse(
      await this.#runner.run(processRequest, (event) => this.#eventSink(value.runId, event), signal),
    );
    return outputSchema.parse(JSON.parse(result.finalOutput));
  }
}
