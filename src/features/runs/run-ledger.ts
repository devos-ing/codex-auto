import type {
  BeginStage,
  AppendRunEvent,
  ContextPacket,
  CreateRun,
  Run,
  RunStatus,
  RunEvent,
  StageAttempt,
} from "./run.ts";
import type { ApprovedPlan } from "../context/approved-plan.ts";
import type { TaskClassification } from "../routing/classification.ts";
import type { RoutePlan } from "../routing/route-policy.ts";

export type RunLedger = {
  createRun(input: CreateRun): Run;
  getRun(id: string): Run | null;
  listRuns(limit?: number): Run[];
  saveClassificationAndRoute(id: string, classification: TaskClassification, route: RoutePlan): void;
  saveOwnedClassificationAndRoute(
    id: string,
    ownerToken: string,
    classification: TaskClassification,
    route: RoutePlan,
  ): boolean;
  updateProgress(id: string, status: RunStatus, currentStageIndex: number, latestPacket: ContextPacket | null): void;
  updateOwnedProgress(
    id: string,
    ownerToken: string,
    status: RunStatus,
    currentStageIndex: number,
    latestPacket: ContextPacket | null,
  ): boolean;
  approveRun(id: string): void;
  pinOwnedApprovedPlan(
    id: string,
    ownerToken: string,
    proposedPlan: ApprovedPlan,
    nextStageIndex: number,
    latestPlanPacket: ContextPacket,
  ): boolean;
  claimRun(id: string, ownerToken: string, leaseExpiresAt: string): boolean;
  releaseRun(id: string, ownerToken: string): void;
  renewClaim(id: string, ownerToken: string, leaseExpiresAt: string): boolean;
  beginStage(input: BeginStage): string;
  completeClassificationStage(id: string, ownerToken: string, output: TaskClassification): boolean;
  completeStage(id: string, ownerToken: string, output: ContextPacket): boolean;
  failStage(id: string, ownerToken: string, error: string): boolean;
  listStageAttempts(runId: string): StageAttempt[];
  appendEvent(input: AppendRunEvent): void;
  listEvents(runId: string): RunEvent[];
};
