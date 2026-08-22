# Structured Stage Context Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Pin one immutable approved plan per run and give each fresh Codex stage a small, strict, stage-specific context so implementation and review share the approved contract without replaying transcripts or unrelated packets.

**Architecture:** Add a self-contained `features/context` module for approved-plan identity, execution-context schemas, projections, and metrics. Keep SQLite as durable storage, keep assembly pure and independent of SQLite, and let orchestration validate/persist stage results before the executor renders a stable prompt. Investigation is projected once into planning; after approval, downstream stages receive only the approved plan and the latest relevant incremental result.

**Tech Stack:** Bun, TypeScript, Zod, `bun:sqlite`, `node:crypto`, `bun:test`, injected `StageExecutor` and `Terminal` seams.

---

## Delivery constraints and file map

- Authoritative design: `docs/superpowers/specs/2026-08-22-structured-stage-context-design.md`.
- Preserve all accepted changes already present in the dirty worktree. Do not stash, discard, or rewrite unrelated edits.
- Do not create a commit unless the user separately authorizes commits. Every task ends with a diff checkpoint instead.
- New TypeScript must use strict Zod schemas and inferred types. The two prohibited top-type tokens must not appear in source TypeScript.
- Do not add a numeric retry or revision-attempt cap.
- Keep runtime skill/plugin isolation outside this feature.

Primary files:

- Create `src/features/context/approved-plan.ts`.
- Create `src/features/context/stage-context.ts`.
- Create `src/features/context/context-assembler.ts`.
- Modify `src/features/runs/run.ts` and `src/features/runs/run-ledger.ts`.
- Modify `src/infrastructure/sqlite/sqlite-run-ledger.ts`.
- Modify `src/features/orchestration/orchestrator.ts`.
- Modify `src/infrastructure/codex/codex-stage-executor.ts`.
- Modify `src/features/benchmark/benchmark.ts`, `src/app/auto-benchmark-participant.ts`, and `src/features/benchmark/report.ts`.
- Create `tests/context/approved-plan.test.ts` and `tests/context/context-assembler.test.ts`.
- Modify existing ledger, orchestration, executor, and benchmark tests.
- Update `CONTEXT.md`, `docs/architecture.md`, and `docs/specs/mvp.md` only after the implementation contract is passing.

## Task 1: Add approved-plan identity with deterministic hashing

**Files:**

- Create: `src/features/context/approved-plan.ts`
- Create: `tests/context/approved-plan.test.ts`
- Test: `tests/context/approved-plan.test.ts`

- [ ] **Step 1: Write failing schema and identity tests**

Create tests that establish the exact v1 contract:

```typescript
import { describe, expect, test } from "bun:test";
import {
  ApprovedPlanSchema,
  createPlanReference,
  serializeApprovedPlan,
} from "../../src/features/context/approved-plan.ts";

const plan = {
  version: 1,
  goal: "Prevent duplicate pending invitations.",
  scope: ["Invitation creation path"],
  nonGoals: ["Redesign team membership"],
  constraints: ["Preserve the public CLI"],
  steps: [
    {
      id: "validate-pending-invitation",
      outcome: "Duplicate pending invitations are rejected.",
      acceptanceCriteria: ["The focused test passes."],
    },
  ],
  verificationCommands: ["bun test tests/invitations.test.ts"],
};

describe("approved plan", () => {
  test("produces a stable v1 SHA-256 reference", () => {
    const first = ApprovedPlanSchema.parse(plan);
    const reordered = ApprovedPlanSchema.parse({
      verificationCommands: plan.verificationCommands,
      steps: plan.steps,
      constraints: plan.constraints,
      nonGoals: plan.nonGoals,
      scope: plan.scope,
      goal: plan.goal,
      version: plan.version,
    });

    expect(serializeApprovedPlan(first)).toBe(serializeApprovedPlan(reordered));
    expect(createPlanReference(first)).toEqual(createPlanReference(reordered));
    expect(createPlanReference(first).digest).toMatch(/^sha256:[a-f0-9]{64}$/);
  });

  test("rejects duplicate step IDs and extra fields", () => {
    expect(() => ApprovedPlanSchema.parse({ ...plan, steps: [plan.steps[0], plan.steps[0]] })).toThrow();
    expect(() => ApprovedPlanSchema.parse({ ...plan, transcript: "not durable plan data" })).toThrow();
  });
});
```

- [ ] **Step 2: Run the focused test and verify the red state**

Run:

```bash
rtk bun test tests/context/approved-plan.test.ts
```

Expected: FAIL because the approved-plan module does not exist.

- [ ] **Step 3: Implement strict plan schemas and canonical serialization**

Create `src/features/context/approved-plan.ts` with this public contract:

```typescript
import { createHash } from "node:crypto";
import { z } from "zod";

export const PlanStepSchema = z
  .object({
    id: z.string().min(1),
    outcome: z.string().min(1),
    acceptanceCriteria: z.array(z.string().min(1)).min(1),
  })
  .strict();

const ApprovedPlanObjectSchema = z
  .object({
    version: z.literal(1),
    goal: z.string().min(1),
    scope: z.array(z.string().min(1)).min(1),
    nonGoals: z.array(z.string().min(1)),
    constraints: z.array(z.string().min(1)),
    steps: z.array(PlanStepSchema).min(1),
    verificationCommands: z.array(z.string().min(1)).min(1),
  })
  .strict();

export const ApprovedPlanSchema = ApprovedPlanObjectSchema.superRefine((plan, context) => {
  const ids = new Set<string>();
  for (const [index, step] of plan.steps.entries()) {
    if (ids.has(step.id)) {
      context.addIssue({
        code: "custom",
        path: ["steps", index, "id"],
        message: `Plan step ID must be unique: ${step.id}`,
      });
    }
    ids.add(step.id);
  }
});

export const PlanReferenceSchema = z
  .object({
    version: z.literal(1),
    digest: z.string().regex(/^sha256:[a-f0-9]{64}$/),
  })
  .strict();

export const ApprovedPlanProjectionSchema = ApprovedPlanObjectSchema.pick({
  version: true,
  goal: true,
  scope: true,
  nonGoals: true,
  constraints: true,
  steps: true,
});

export type ApprovedPlan = z.infer<typeof ApprovedPlanSchema>;
export type PlanReference = z.infer<typeof PlanReferenceSchema>;

export function serializeApprovedPlan(plan: ApprovedPlan): string {
  return JSON.stringify(ApprovedPlanSchema.parse(plan));
}

export function createPlanReference(plan: ApprovedPlan): PlanReference {
  const canonical = serializeApprovedPlan(plan);
  return PlanReferenceSchema.parse({
    version: 1,
    digest: `sha256:${createHash("sha256").update(canonical).digest("hex")}`,
  });
}

export function samePlanReference(left: PlanReference, right: PlanReference): boolean {
  const first = PlanReferenceSchema.parse(left);
  const second = PlanReferenceSchema.parse(right);
  return first.version === second.version && first.digest === second.digest;
}
```

Zod parsing supplies schema-order property insertion before hashing, so semantically identical strict inputs with different input key order serialize identically.

- [ ] **Step 4: Run the focused test and verify the green state**

Run:

```bash
rtk bun test tests/context/approved-plan.test.ts
```

Expected: PASS.

- [ ] **Step 5: Check the diff without committing**

Run:

```bash
rtk git status --short src/features/context/approved-plan.ts tests/context/approved-plan.test.ts
```

Expected: only the approved-plan module and its focused tests are present.

## Task 2: Define strict stage contexts and stage result contracts

**Files:**

- Create: `src/features/context/stage-context.ts`
- Modify: `src/features/runs/run.ts`
- Modify: `tests/codex/codex-stage-executor.test.ts`
- Test: `tests/context/approved-plan.test.ts`
- Test: `tests/codex/codex-stage-executor.test.ts`

- [ ] **Step 1: Add failing contract tests for plan, implementation, and review packets**

Add tests proving:

- plan output requires `proposedPlan`;
- implementation output requires `planReference` and `implementationResult`;
- review output requires `planReference` and `reviewFindings`;
- escalation resolution output requires `planReference`;
- review finding IDs are unique within one review;
- telemetry/failure payloads reject malformed or extra fields;
- extra fields are rejected by every new schema;
- old generic non-plan packets remain readable.

Use this representative result shape in the tests:

```typescript
const implementationResult = {
  completedStepIds: ["validate-pending-invitation"],
  changedArtifacts: ["src/invitations.ts"],
  verificationEvidence: ["bun test tests/invitations.test.ts: exit 0"],
};

const finding = {
  id: "duplicate-invitation-check-missing",
  planStepId: "validate-pending-invitation",
  priority: "P1",
  summary: "The duplicate check is missing.",
  evidence: ["src/invitations.ts:12"],
  requiredChange: "Reject a duplicate pending invitation.",
};
```

- [ ] **Step 2: Run the focused contract tests and verify the red state**

Run:

```bash
rtk bun test tests/context/approved-plan.test.ts tests/codex/codex-stage-executor.test.ts
```

Expected: FAIL because stage-context and result schemas are missing.

- [ ] **Step 3: Create the context and metric schemas**

Create `src/features/context/stage-context.ts`. Keep review-domain types here so `run.ts` consumes context contracts rather than the context feature importing run persistence types.

```typescript
import { z } from "zod";
import { StageKindSchema } from "../routing/route-policy.ts";
import { ApprovedPlanProjectionSchema, ApprovedPlanSchema, PlanReferenceSchema } from "./approved-plan.ts";

export const ReviewFindingPrioritySchema = z.enum(["P0", "P1", "P2", "P3"]);

export const ReviewFindingSchema = z
  .object({
    id: z.string().min(1),
    planStepId: z.string().min(1).nullable(),
    priority: ReviewFindingPrioritySchema,
    summary: z.string().min(1),
    evidence: z.array(z.string().min(1)).min(1),
    requiredChange: z.string().min(1),
  })
  .strict();

export const ImplementationResultSchema = z
  .object({
    completedStepIds: z.array(z.string().min(1)),
    changedArtifacts: z.array(z.string().min(1)),
    verificationEvidence: z.array(z.string().min(1)).min(1),
  })
  .strict();

export const ResolutionAdviceSchema = z
  .object({
    decisions: z.array(z.string().min(1)).min(1),
    evidence: z.array(z.string().min(1)),
  })
  .strict();

const InvestigationProjectionSchema = z
  .object({
    summary: z.string().min(1),
    decisions: z.array(z.string()),
    evidence: z.array(z.string()),
    openQuestions: z.array(z.string()),
    artifacts: z.array(z.string()),
  })
  .strict();

export const PlanInputContextSchema = z
  .object({
    targetStage: z.literal("plan"),
    investigation: InvestigationProjectionSchema.nullable(),
  })
  .strict();

export const ImplementationStageContextSchema = z
  .object({
    targetStage: z.literal("implement"),
    planReference: PlanReferenceSchema,
    approvedPlan: ApprovedPlanSchema,
    openStepIds: z.array(z.string().min(1)),
    unresolvedFindings: z.array(ReviewFindingSchema),
    resolutionAdvice: ResolutionAdviceSchema.nullable(),
  })
  .strict();

export const ReviewStageContextSchema = z
  .object({
    targetStage: z.literal("review"),
    planReference: PlanReferenceSchema,
    plan: ApprovedPlanProjectionSchema,
    implementation: ImplementationResultSchema,
    resolutionAdvice: ResolutionAdviceSchema.nullable(),
  })
  .strict();

export const EscalationStageContextSchema = z
  .object({
    targetStage: z.literal("resolve_escalation"),
    planReference: PlanReferenceSchema,
    approvedPlan: ApprovedPlanSchema,
    affectedStepId: z.string().min(1),
    contradictionEvidence: z.array(z.string().min(1)).min(1),
    decisionRequired: z.string().min(1),
  })
  .strict();

export const StageContextSchema = z.discriminatedUnion("targetStage", [
  PlanInputContextSchema,
  ImplementationStageContextSchema,
  ReviewStageContextSchema,
  EscalationStageContextSchema,
]);

export const IncludedContextSectionSchema = z.enum([
  "investigation",
  "approved_plan",
  "plan_projection",
  "open_step_ids",
  "unresolved_findings",
  "implementation_result",
  "escalation",
  "resolution_advice",
]);

export const ContextAssemblyMetricsSchema = z
  .object({
    serializedBytes: z.number().int().min(0),
    sourcePacketCount: z.number().int().min(0),
    includedSections: z.array(IncludedContextSectionSchema),
  })
  .strict();

export const StageAttemptInputRecordSchema = z
  .object({
    targetStage: StageKindSchema,
    planReference: PlanReferenceSchema.nullable(),
    context: ContextAssemblyMetricsSchema,
  })
  .strict();

export const ContextAssembledEventPayloadSchema = z
  .object({
    plan_version: z.literal(1).nullable(),
    plan_digest: z
      .string()
      .regex(/^sha256:[a-f0-9]{64}$/)
      .nullable(),
    serialized_bytes: z.number().int().min(0),
    source_packet_count: z.number().int().min(0),
    included_sections: z.array(IncludedContextSectionSchema),
    target_stage: StageKindSchema,
  })
  .strict();

export const ContextFailureEventPayloadSchema = z
  .object({
    targetStage: StageKindSchema,
    reason: z.string().min(1),
    expectedPlanReference: PlanReferenceSchema.nullable(),
    actualPlanReference: PlanReferenceSchema.nullable(),
  })
  .strict();

export type ReviewFinding = z.infer<typeof ReviewFindingSchema>;
export type StageContext = z.infer<typeof StageContextSchema>;
export type ContextAssemblyMetrics = z.infer<typeof ContextAssemblyMetricsSchema>;
```

`PlanInputContextSchema` is the narrow bridge required by the approved design statement that investigation evidence is consumed by planning. It does not survive approval and is never included in implementation or review context.

- [ ] **Step 4: Extend `run.ts` with stage-specific output schemas**

Import the approved-plan and stage-context schemas. Extend the strict packet base with optional typed fields so legacy generic packets still parse:

```typescript
const ContextPacketBaseSchema = z
  .object({
    summary: z.string().min(1),
    decisions: z.array(z.string()),
    evidence: z.array(z.string()),
    openQuestions: z.array(z.string()),
    artifacts: z.array(z.string()),
    outcome: z.enum(["completed", "escalate"]),
    escalation: EscalationSchema.nullable(),
    proposedPlan: ApprovedPlanSchema.optional(),
    planReference: PlanReferenceSchema.optional(),
    implementationResult: ImplementationResultSchema.optional(),
    reviewFindings: z.array(ReviewFindingSchema).optional(),
  })
  .strict();
```

Export dedicated schemas:

```typescript
export const PlanContextPacketSchema = ContextPacketBaseSchema.extend({
  proposedPlan: ApprovedPlanSchema,
}).superRefine(validateEscalation);

export const ImplementationContextPacketSchema = ContextPacketBaseSchema.extend({
  planReference: PlanReferenceSchema,
  implementationResult: ImplementationResultSchema,
}).superRefine(validateEscalation);

export const ReviewContextPacketSchema = ContextPacketBaseSchema.extend({
  planReference: PlanReferenceSchema,
  reviewFindings: z.array(ReviewFindingSchema),
})
  .superRefine(validateEscalation)
  .superRefine((packet, context) => {
    const ids = new Set<string>();
    for (const [index, finding] of packet.reviewFindings.entries()) {
      if (ids.has(finding.id)) {
        context.addIssue({
          code: "custom",
          path: ["reviewFindings", index, "id"],
          message: `Review finding ID must be unique: ${finding.id}`,
        });
      }
      ids.add(finding.id);
    }
  });

export const EscalationResolutionContextPacketSchema = ContextPacketBaseSchema.extend({
  planReference: PlanReferenceSchema,
}).superRefine(validateEscalation);
```

Re-export review types from `run.ts` for source compatibility with existing callers. Add `approvedPlan` and `approvedPlanReference` as nullable fields on `RunSchema`; Task 4 will persist them.

- [ ] **Step 5: Update executor schema tests to use the new required fields**

For implementation and review fake outputs, add a valid plan reference. For implementation, add `implementationResult`. For review findings, add `id` and `planStepId`. Retain the legacy generic packet test unchanged.

- [ ] **Step 6: Run the focused tests and verify the green state**

Run:

```bash
rtk bun test tests/context/approved-plan.test.ts tests/codex/codex-stage-executor.test.ts
```

Expected: PASS.

- [ ] **Step 7: Check the diff without committing**

Run:

```bash
rtk git diff -- src/features/context/stage-context.ts src/features/runs/run.ts tests/codex/codex-stage-executor.test.ts
```

Expected: strict context/result contracts only; no orchestration behavior change yet.

## Task 3: Implement the pure context assembler

**Files:**

- Create: `src/features/context/context-assembler.ts`
- Create: `tests/context/context-assembler.test.ts`
- Test: `tests/context/context-assembler.test.ts`

- [ ] **Step 1: Write failing projection and lifecycle tests**

Build typed `StageAttempt` fixtures with monotonically increasing ordinals. Cover these cases:

1. Planning receives only the latest completed investigation projection.
2. First implementation receives every approved step in `openStepIds`, no findings, and no investigation content.
3. Revision implementation receives only P0/P1/P2 findings from the latest completed review.
4. A finding omitted by the next review is resolved; a repeated stable ID remains unresolved.
5. A blocking finding with `planStepId: null` remains in `unresolvedFindings` without adding an open step.
6. Review receives the plan projection, latest implementation result, and only a pending one-time resolution advice projection.
7. A non-null finding step reference outside the approved plan is rejected.
8. The first retry after escalation receives only the latest resolution decisions/evidence; later stages do not keep replaying it.
9. Repeated implementation/review cycles keep `sourcePacketCount` at three or less, including one pending resolution advice packet.
10. Plan digest mismatch is rejected before a context is returned.

The core assertion for bounded revision context should be:

```typescript
const assembled = assembleStageContext({
  targetStage: "implement",
  approvedPlan: plan,
  planReference: createPlanReference(plan),
  attempts,
  escalation: null,
});

expect(assembled.context).toMatchObject({
  targetStage: "implement",
  openStepIds: ["verify-invitation"],
  unresolvedFindings: [{ id: "verification-missing", priority: "P2" }],
  resolutionAdvice: null,
});
expect(assembled.metrics.sourcePacketCount).toBeLessThanOrEqual(3);
expect(JSON.stringify(assembled.context)).not.toContain("investigation transcript");
```

- [ ] **Step 2: Run the assembler test and verify the red state**

Run:

```bash
rtk bun test tests/context/context-assembler.test.ts
```

Expected: FAIL because `context-assembler.ts` does not exist.

- [ ] **Step 3: Implement plan-input projection and context measurement**

Export these functions:

```typescript
export function assemblePlanInputContext(attempts: StageAttempt[]): AssembledStageContext;

export function assembleStageContext(input: AssembleStageContextInput): AssembledStageContext;

export function validateStageResultAgainstPlan(input: StageResultValidationInput): void;
```

Define the function inputs/results from strict Zod schemas in the same module:

```typescript
const DownstreamStageKindSchema = z.enum(["implement", "review", "resolve_escalation"]);

export const AssembleStageContextInputSchema = z
  .object({
    targetStage: DownstreamStageKindSchema,
    approvedPlan: ApprovedPlanSchema,
    planReference: PlanReferenceSchema,
    attempts: z.array(StageAttemptSchema),
    escalation: EscalationSchema.nullable(),
  })
  .strict();

export const StageResultValidationInputSchema = z
  .object({
    targetStage: DownstreamStageKindSchema,
    approvedPlan: ApprovedPlanSchema,
    planReference: PlanReferenceSchema,
    packet: ContextPacketSchema,
  })
  .strict();

export const AssembledStageContextSchema = z
  .object({
    context: StageContextSchema,
    metrics: ContextAssemblyMetricsSchema,
  })
  .strict();

export type AssembleStageContextInput = z.infer<typeof AssembleStageContextInputSchema>;
export type StageResultValidationInput = z.infer<typeof StageResultValidationInputSchema>;
export type AssembledStageContext = z.infer<typeof AssembledStageContextSchema>;
```

Inside the result validator, narrow `packet` with the dedicated implementation, review, or escalation-resolution schema selected by `targetStage`.

Use one shared measurement helper:

```typescript
function measureContext(
  context: StageContext,
  sourcePacketCount: number,
  includedSections: ContextAssemblyMetrics["includedSections"],
): AssembledStageContext {
  const validated = StageContextSchema.parse(context);
  return {
    context: validated,
    metrics: ContextAssemblyMetricsSchema.parse({
      serializedBytes: new TextEncoder().encode(JSON.stringify(validated)).byteLength,
      sourcePacketCount,
      includedSections,
    }),
  };
}
```

`assemblePlanInputContext` selects only the latest completed `investigate` output and projects `summary`, `decisions`, `evidence`, `openQuestions`, and `artifacts`. It returns `investigation: null` when the route has no investigation stage.

- [ ] **Step 4: Implement downstream selection rules**

At the start of `assembleStageContext`, parse the plan and reference, recalculate the reference, and throw on mismatch:

```typescript
const approvedPlan = ApprovedPlanSchema.parse(input.approvedPlan);
const planReference = PlanReferenceSchema.parse(input.planReference);
if (!samePlanReference(createPlanReference(approvedPlan), planReference)) {
  throw new Error("Approved plan digest does not match the pinned plan reference.");
}
```

Use latest completed attempt outputs by ordinal. For implementation:

```typescript
const completedIds = new Set(latestImplementation?.implementationResult.completedStepIds ?? []);
const unresolvedFindings = (latestReview?.reviewFindings ?? []).filter((finding) => finding.priority !== "P3");
const openIds = new Set(approvedPlan.steps.filter((step) => !completedIds.has(step.id)).map((step) => step.id));
for (const finding of unresolvedFindings) {
  if (finding.planStepId !== null) openIds.add(finding.planStepId);
}
const openStepIds = approvedPlan.steps.map((step) => step.id).filter((id) => openIds.has(id));
```

Before returning, validate every implementation `completedStepId` and every non-null finding `planStepId` against the approved step set. For review, require the latest completed implementation result and include no earlier packet. For escalation, require an escalation packet, resolve its `affectedPlanStep` to an exact approved step ID, and project only contradiction evidence plus `decisionRequired`.

The latest review is authoritative. Do not merge older review arrays. That rule is what resolves findings without adding a retry counter.

Project `resolutionAdvice` only when the latest completed `resolve_escalation` attempt is newer than the latest completed attempt for the target stage. Include its non-empty decisions and evidence, then naturally stop including it after the resumed target stage completes. This is the narrow transport implied by the approved design statement that Sol may advise continuation within the immutable plan; it does not mutate the plan.

`validateStageResultAgainstPlan` recalculates the plan reference and, before persistence, checks the dedicated implementation/review/resolution packet schema. It rejects a stale reference, an implementation result step outside the plan, and a review finding whose non-null step reference is outside the plan.

- [ ] **Step 5: Run the assembler tests and verify the green state**

Run:

```bash
rtk bun test tests/context/context-assembler.test.ts
```

Expected: PASS, including the repeated-cycle source bound.

- [ ] **Step 6: Run the context feature tests together**

Run:

```bash
rtk bun test tests/context/approved-plan.test.ts tests/context/context-assembler.test.ts
```

Expected: PASS.

- [ ] **Step 7: Check the diff without committing**

Run:

```bash
rtk git status --short src/features/context tests/context
```

Expected: the context feature has no SQLite, process-runner, or CLI dependency.

## Task 4: Pin approved plans atomically in SQLite

**Files:**

- Modify: `src/features/runs/run-ledger.ts`
- Modify: `src/infrastructure/sqlite/sqlite-run-ledger.ts`
- Modify: `tests/runs/sqlite-run-ledger.test.ts`
- Test: `tests/runs/sqlite-run-ledger.test.ts`

- [ ] **Step 1: Add failing ledger tests**

Add tests for:

- migration v2 to v3 adds the three nullable approved-plan columns and leaves a legacy run readable;
- manual `approveRun` parses the latest `PlanContextPacket`, pins its canonical JSON/reference, sets implementation approval, and records `plan.approved`;
- automatic owned pinning creates the same JSON/reference as manual approval;
- reopening the database preserves both the approved plan and its reference;
- manual approval rejects an awaiting run whose latest packet has no valid proposed plan;
- a second pin with a different plan cannot overwrite the first pinned plan.

Use one shared `proposedPlan` fixture and assert:

```typescript
expect(manual.approvedPlan).toEqual(automatic.approvedPlan);
expect(manual.approvedPlanReference).toEqual(automatic.approvedPlanReference);
expect(ledger.listEvents(manual.id)).toContainEqual(expect.objectContaining({ type: "plan.approved" }));
```

- [ ] **Step 2: Run the focused ledger test and verify the red state**

Run:

```bash
rtk bun test tests/runs/sqlite-run-ledger.test.ts
```

Expected: FAIL because plan columns and owned pinning do not exist.

- [ ] **Step 3: Extend the ledger port and run record**

Add this method to `RunLedger`:

```typescript
pinOwnedApprovedPlan(id: string, ownerToken: string, proposedPlan: ApprovedPlan): boolean;
```

Keep `approveRun(id)` as the manual CLI-facing operation. Change `createRun` so `implementationApproved` starts `false` for both modes; automatic approval becomes true only after the plan is successfully pinned.

- [ ] **Step 4: Add migration v3 and row decoding**

Add columns to the current `runs` table definition for fresh databases:

```sql
approved_plan_json TEXT,
approved_plan_digest TEXT,
approved_plan_version INTEGER,
```

For existing databases, after v2 migration is complete, inspect `PRAGMA table_info(runs)` and add each missing column inside one immediate transaction. Then insert schema migration version 3. Do not return early at version 2; use independent `if (version < 2)` and `if (version < 3)` blocks.

Extend `RunRowSchema`, `RUN_COLUMNS`, and `#decodeRunRow`. Decode the plan from JSON with `ApprovedPlanSchema`; reconstruct the nullable reference from version/digest with `PlanReferenceSchema`. Reject partially populated plan columns rather than silently treating them as a valid pinned plan.

- [ ] **Step 5: Implement one shared atomic pin operation**

Use a private transaction-backed method for both approval paths. Its update must write all plan fields together:

```sql
UPDATE runs
SET
  approved_plan_json = ?,
  approved_plan_digest = ?,
  approved_plan_version = ?,
  implementation_approved = 1,
  status = ?,
  updated_at = ?
WHERE id = ?
```

Manual approval must, inside the same transaction:

1. select and validate the run status as `awaiting_approval`;
2. parse `latest_packet_json` with `PlanContextPacketSchema`;
3. parse/hash `proposedPlan`;
4. pin the plan and change status to `created`;
5. insert `plan.approved` containing `JSON.stringify(planReference)`.

Owned automatic pinning must require the active `owner_token`, keep status `running`, and insert the same event payload. If a plan is already pinned, return true only when the stored reference matches the proposed plan; never replace an immutable plan.

- [ ] **Step 6: Run the ledger tests and verify the green state**

Run:

```bash
rtk bun test tests/runs/sqlite-run-ledger.test.ts
```

Expected: PASS for fresh, migrated, manual, automatic, and reopened ledgers.

- [ ] **Step 7: Check the migration diff without committing**

Run:

```bash
rtk git diff -- src/features/runs/run-ledger.ts src/infrastructure/sqlite/sqlite-run-ledger.ts tests/runs/sqlite-run-ledger.test.ts
```

Expected: one additive v3 migration, no destructive table rebuild, and no unrelated benchmark schema changes.

## Task 5: Replace generic packet forwarding in orchestration and prompts

**Files:**

- Modify: `src/features/orchestration/orchestrator.ts`
- Modify: `src/infrastructure/codex/codex-stage-executor.ts`
- Modify: `tests/orchestration/orchestrator.test.ts`
- Modify: `tests/codex/codex-stage-executor.test.ts`
- Test: `tests/orchestration/orchestrator.test.ts`
- Test: `tests/codex/codex-stage-executor.test.ts`

- [ ] **Step 1: Rewrite orchestration tests against stage-specific context**

Replace assertions on `request.priorPackets` with assertions on `request.stageContext`.

Add explicit tests that prove:

- plan receives the latest investigation projection;
- manual approval survives closing and reopening SQLite before implementation;
- automatic approval pins immediately after plan and before implementation;
- first implementation receives the pinned full plan and all step IDs open;
- revision implementation receives only the latest blocking review findings;
- review receives the latest implementation result and plan acceptance criteria;
- a missing approved plan before implementation emits `context.approved_plan_missing` and enters `needs_decision` without launching the executor;
- stored plan/digest mismatch emits `context.plan_mismatch` and enters `needs_decision`;
- stale implementation/review output emits `context.stale_result`, fails that attempt, and does not advance;
- `context.assembled` is recorded before the Codex process event;
- no numeric attempt limit is introduced: two consecutive blocking reviews still produce a third implementation pass.

Update fake plan output to return a real `proposedPlan`. Update fake implementation and review outputs to echo `request.stageContext.planReference`.

- [ ] **Step 2: Run orchestration and executor tests and verify the red state**

Run:

```bash
rtk bun test tests/orchestration/orchestrator.test.ts tests/codex/codex-stage-executor.test.ts
```

Expected: FAIL because requests still carry `priorPackets` and plan pinning is not orchestrated.

- [ ] **Step 3: Replace `priorPackets` with a validated execution context**

Change `StageExecutionRequestSchema` to:

```typescript
export const StageExecutionRequestSchema = z
  .object({
    runId: z.string().min(1),
    task: z.string().min(1),
    repoPath: z.string().min(1),
    stage: StagePlanSchema,
    classification: TaskClassificationSchema,
    stageContext: StageContextSchema.nullable(),
  })
  .strict()
  .superRefine((request, context) => {
    const required = ["plan", "implement", "review", "resolve_escalation"].includes(request.stage.kind);
    if (required && request.stageContext?.targetStage !== request.stage.kind) {
      context.addIssue({
        code: "custom",
        path: ["stageContext"],
        message: `Stage context must target ${request.stage.kind}.`,
      });
    }
    if (!required && request.stageContext !== null) {
      context.addIssue({
        code: "custom",
        path: ["stageContext"],
        message: `${request.stage.kind} does not accept stage context.`,
      });
    }
  });
```

Investigation uses `null`. Plan uses `assemblePlanInputContext`. Implementation/review use `assembleStageContext`. Resolution uses the triggering escalation packet and requires an already pinned plan; pre-approval escalation remains a human `needs_decision` because there is no approved contract for Sol to reinterpret.

- [ ] **Step 4: Add orchestration preflight and automatic pinning**

After a successful plan result and before advancing:

```typescript
if (current.kind === "plan" && run.autoApprove) {
  const planned = PlanContextPacketSchema.parse(result.packet);
  if (!this.#ledger.pinOwnedApprovedPlan(run.id, ownerToken, planned.proposedPlan)) {
    throw new Error(`Run ownership lost or approved plan changed: ${run.id}`);
  }
}
```

Before implementation/review/resolution assembly:

- require both `approvedPlan` and `approvedPlanReference`;
- recompute and compare the digest;
- append the matching failure event and return a typed `needs_decision` outcome without calling `StageExecutor` when invalid.

Use an internal orchestration result union so missing/mismatched/stale context is not converted into a generic failed run. The `needs_decision` branch may preserve the last valid packet as nullable state.

- [ ] **Step 5: Store only compact attempt input and emit context telemetry**

Create this persisted input record for every stage. Structured plan/downstream stages use the assembler metrics:

```typescript
const inputRecord = StageAttemptInputRecordSchema.parse({
  targetStage: stage.kind,
  planReference: assembled.context.targetStage === "plan" ? null : assembled.context.planReference,
  context: assembled.metrics,
});
```

Classification and investigation use the same record with a null plan reference and explicit zero metrics:

```typescript
const emptyContextMetrics = ContextAssemblyMetricsSchema.parse({
  serializedBytes: 0,
  sourcePacketCount: 0,
  includedSections: [],
});
```

Pass the full `stageContext` only in the in-memory executor request. Pass `JSON.stringify(inputRecord)` to `beginStage`; do not persist the task request or full approved plan again in `stage_attempts.input_text`. The run row already owns the task and approved plan.

Before `executor.execute`, append:

```typescript
this.#ledger.appendEvent({
  runId: run.id,
  type: "context.assembled",
  payload: JSON.stringify(
    ContextAssembledEventPayloadSchema.parse({
      plan_version: inputRecord.planReference?.version ?? null,
      plan_digest: inputRecord.planReference?.digest ?? null,
      serialized_bytes: inputRecord.context.serializedBytes,
      source_packet_count: inputRecord.context.sourcePacketCount,
      included_sections: inputRecord.context.includedSections,
      target_stage: stage.kind,
    }),
  ),
});
```

Emit the same event for classify and investigate with null plan fields and the explicit zero metrics. This preserves the design rule that every stage start has context-size evidence while still distinguishing legacy records that have no typed input record.

- [ ] **Step 6: Validate downstream plan references before completing attempts**

Select the output schema by stage kind:

```typescript
function packetSchemaFor(stage: StageKind) {
  switch (stage) {
    case "plan":
      return PlanContextPacketSchema;
    case "implement":
      return ImplementationContextPacketSchema;
    case "review":
      return ReviewContextPacketSchema;
    case "resolve_escalation":
      return EscalationResolutionContextPacketSchema;
    default:
      return ContextPacketSchema;
  }
}
```

For implementation, review, and escalation resolution, call `validateStageResultAgainstPlan` before `completeStage`. This compares the output `planReference` with the pinned reference and validates result/finding step IDs. On mismatch, call `failStage` with a stable error, append a Zod-parsed `context.stale_result` payload, and return `needs_decision`; do not persist it as a completed attempt.

- [ ] **Step 7: Render a stable, stage-specific prompt**

In `CodexStageExecutor`, remove every use of `priorPackets`. Build prompt sections in this exact order:

```typescript
const prompt = [
  "Codex Auto structured stage execution v1.",
  `Task: ${value.task}`,
  `Approved Plan Context: ${planContextJson}`,
  `Incremental Context: ${incrementalContextJson}`,
  `Stage Instruction: Execute ${value.stage.kind}.`,
  skillInstruction,
  "Do not silently redesign the approved contract. If repository evidence contradicts it, return an escalation packet with the evidence and decision required.",
  "Return only the required Context Packet.",
].join("\n\n");
```

For planning, `Approved Plan Context` is absent and the investigation projection occupies `Incremental Context`. For implementation, canonical approved-plan JSON is the stable plan section and only `openStepIds`, `unresolvedFindings`, and nullable one-time `resolutionAdvice` are incremental. For review, the plan projection is stable and the latest implementation result plus nullable one-time resolution advice are incremental. For escalation, the full approved plan is stable and contradiction data is incremental.

Use `serializeApprovedPlan` for the full plan. Repeated compatible attempts with the same task/plan must produce byte-identical text up to `Incremental Context:`. Add an executor test that splits captured prompts at that marker and compares the prefixes.

The plan-stage output schema must be `PlanContextPacketSchema`; implementation, review, and escalation resolution use their dedicated schemas. The review prompt must require stable finding IDs and nullable plan step IDs. Implementation must report cumulative completed step IDs, changed artifacts, and verification evidence.

- [ ] **Step 8: Run focused orchestration and executor tests**

Run:

```bash
rtk bun test tests/orchestration/orchestrator.test.ts tests/codex/codex-stage-executor.test.ts
```

Expected: PASS for approval/resume, repeated review loops, missing/mismatched/stale failures, output schemas, and prompt stability.

- [ ] **Step 9: Run all run/context tests**

Run:

```bash
rtk bun test tests/context tests/runs tests/orchestration tests/codex
```

Expected: PASS.

- [ ] **Step 10: Check the orchestration diff without committing**

Run:

```bash
rtk git diff -- src/features/orchestration/orchestrator.ts src/infrastructure/codex/codex-stage-executor.ts tests/orchestration/orchestrator.test.ts tests/codex/codex-stage-executor.test.ts
```

Expected: generic packet forwarding is removed; no model routing or effort policy changes are included.

## Task 6: Expose structured-context cost in benchmark evidence

**Files:**

- Modify: `src/features/benchmark/benchmark.ts`
- Modify: `src/app/auto-benchmark-participant.ts`
- Modify: `src/features/benchmark/report.ts`
- Modify: `tests/benchmark/auto-benchmark-participant.test.ts`
- Modify: `tests/benchmark/report.test.ts`
- Test: `tests/benchmark/auto-benchmark-participant.test.ts`
- Test: `tests/benchmark/report.test.ts`

- [ ] **Step 1: Add failing benchmark metric and rendering tests**

Extend an Auto participant fixture with a completed stage attempt whose `input` is a valid `StageAttemptInputRecord`. Assert that its stage metric contains:

```typescript
context: {
  serializedBytes: 842,
  sourcePacketCount: 2,
  includedSections: ["approved_plan", "open_step_ids", "unresolved_findings"],
}
```

Add a report test that expects `Context bytes` and `Sources` columns in the Auto stage table, plus a `Structured context bytes` summary column. Normal trials have no Auto stage contexts and therefore aggregate zero structured-context bytes; this is not a claim that their full prompt is empty.

- [ ] **Step 2: Run focused benchmark tests and verify the red state**

Run:

```bash
rtk bun test tests/benchmark/auto-benchmark-participant.test.ts tests/benchmark/report.test.ts
```

Expected: FAIL because `StageMetricsSchema` has no context field and the report omits it.

- [ ] **Step 3: Extend benchmark metrics without mixing evaluator cost**

Import `ContextAssemblyMetricsSchema` and extend `StageMetricsSchema`:

```typescript
export const StageMetricsSchema = z.object({
  stage: z.string().min(1),
  modelRole: z.enum(["luna", "terra", "sol"]),
  effort: BenchmarkEffortSchema,
  tokens: TokenMetricsSchema,
  reconnectCount: z.number().int().min(0),
  executionMs: z.number().min(0),
  context: ContextAssemblyMetricsSchema.nullable().default(null),
});
```

Keep participant and evaluator token metrics unchanged and separate.

- [ ] **Step 4: Populate context metrics from compact attempt inputs**

In `AutoBenchmarkParticipant`, parse each completed attempt input with `StageAttemptInputRecordSchema.safeParse(JSON.parse(attempt.input))`. New classification and investigation attempts produce zero-valued context metrics; use `null` only for legacy attempt records that do not parse. Add the parsed `context` to the existing `StageMetricsSchema.parse` call.

Do not scan full run history or copy `context.assembled` payloads back into stage records; the compact attempt input already provides a deterministic one-to-one association. Retain the run event as audit evidence.

- [ ] **Step 5: Aggregate and render structured context**

Add `structuredContextBytesMedian` to `VariantSummarySchema`. Calculate the per-trial value as the sum of `stage.context?.serializedBytes ?? 0` over the final attempt's stage metrics, then take the median across passing trials.

Extend the summary table with `Structured context bytes`. Extend the Auto stage table to:

```text
| Stage | Model role | Effort | Execution ms | Context bytes | Sources | Input | Cached | Output | Reasoning | Reconnects |
```

Render `-` for a stage whose context is null. Keep the existing quality-first ordering and evaluator-cost section.

- [ ] **Step 6: Run focused benchmark tests and verify the green state**

Run:

```bash
rtk bun test tests/benchmark/auto-benchmark-participant.test.ts tests/benchmark/report.test.ts
```

Expected: PASS.

- [ ] **Step 7: Run the complete benchmark test directory**

Run:

```bash
rtk bun test tests/benchmark
```

Expected: PASS with existing token, reconnect, quality, and status behavior preserved.

- [ ] **Step 8: Check the benchmark diff without committing**

Run:

```bash
rtk git diff -- src/features/benchmark/benchmark.ts src/app/auto-benchmark-participant.ts src/features/benchmark/report.ts tests/benchmark
```

Expected: only structured-context evidence is added; model selection and benchmark trial ordering are unchanged.

## Task 7: Update current-truth docs and verify the complete feature

**Files:**

- Modify: `CONTEXT.md`
- Modify: `docs/architecture.md`
- Modify: `docs/specs/mvp.md`
- Reference: `docs/superpowers/specs/2026-08-22-structured-stage-context-design.md`
- Test: full repository

- [ ] **Step 1: Update the domain language**

Add concise definitions to `CONTEXT.md` for:

- Proposed Plan: structured plan output before approval.
- Approved Plan: immutable v1 snapshot pinned to a run.
- Plan Reference: version plus canonical SHA-256 digest.
- Stage Context: target-specific projection, not a transcript or source of truth.
- Unresolved Finding: P0/P1/P2 finding present in the latest completed review.

State that a clean later review resolves an omitted finding and that no attempt count controls the loop.

- [ ] **Step 2: Update architecture and MVP behavior**

In `docs/architecture.md`, document the dependency direction:

```text
SQLite RunLedger -> Orchestrator -> ContextAssembler -> typed StageContext -> StageExecutor
```

Clarify that `ContextAssembler` is pure and SQLite-independent, and that the executor never receives generic packet history.

In `docs/specs/mvp.md`, update approval/resume, missing-plan `needs_decision`, stale-result handling, prompt ordering, and benchmark context telemetry. Keep global skills/plugins optimization explicitly deferred.

- [ ] **Step 3: Format the source and tests**

Run:

```bash
rtk bun run format
```

Expected: formatter completes successfully.

- [ ] **Step 4: Scan TypeScript for the prohibited top-type tokens**

Run the repository's existing lint/type checks through the standard check command; do not add a fragile text scan that flags prose, dependencies, or generated files.

- [ ] **Step 5: Run focused vertical verification**

Run:

```bash
rtk bun test tests/context tests/runs/sqlite-run-ledger.test.ts tests/orchestration/orchestrator.test.ts tests/codex/codex-stage-executor.test.ts tests/benchmark/auto-benchmark-participant.test.ts tests/benchmark/report.test.ts
```

Expected: PASS.

- [ ] **Step 6: Run the required repository check**

Run:

```bash
rtk bun run check
```

Expected: type checking, linting, formatting check, and the complete test suite all pass.

- [ ] **Step 7: Perform two-axis final review**

Review the final diff twice:

1. Contract axis: every requirement in the approved design maps to code and tests; no transcript replay, plan mutation, retry cap, or runtime-profile work slipped in.
2. Quality axis: schemas are strict, context selection is bounded, SQLite pinning is atomic, ownership fences remain intact, prompt prefix tests are byte-level, and benchmark evidence remains attributable.

Run:

```bash
rtk git diff --check
rtk git status --short
```

Expected: no whitespace errors; only intended feature files plus pre-existing accepted worktree changes are listed.

- [ ] **Step 8: Report completion without committing**

Report:

- implemented behavior;
- focused and full verification commands with results;
- migration/backward-compatibility behavior;
- remaining benchmark experiment: rerun the same real task Auto versus Normal and compare uncached input, structured context bytes, execution time, and quality;
- explicit note that runtime skill/plugin isolation remains the next independent optimization.

Do not claim token reduction until the post-change real-task benchmark provides evidence.
