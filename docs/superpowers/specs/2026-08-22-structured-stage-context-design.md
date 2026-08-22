# Structured Stage Context Design

Status: approved design

Date: 2026-08-22

## Purpose

Give implementation, review, and escalation stages the approved plan they need without resuming a shared transcript or forwarding every earlier Context Packet. Preserve full history in SQLite while injecting a small, typed, stage-specific context into each fresh Codex process.

The approved plan is an immutable snapshot. A stage that finds contradictory repository evidence must escalate; it may not silently rewrite the plan.

## Current problem

The orchestrator currently loads the latest completed packet for each stage kind and passes them as an unlabeled `priorPackets` array. Once parsed by `StageExecutionRequestSchema`, the packets no longer identify their source stage. Implementation and review therefore cannot reliably distinguish the approved plan from investigation or earlier execution output.

This also sends more context than each consumer needs. Investigation conclusions, classification properties, old implementation summaries, resolved review findings, and generic packet fields can be repeated across fresh processes. The benchmark showed that avoiding Sol alone does not reduce total tokens when several Terra processes repeatedly rebuild overlapping context.

## Goals

- Pin one approved plan snapshot per run before workspace-write execution.
- Give each stage a strict, discriminated context schema.
- Preserve the plan across approval, process restart, and resume.
- Send only the plan projection and incremental state needed by the target stage.
- Detect missing, stale, or mismatched plan context before launching Codex.
- Keep a stable prompt prefix for better cache reuse.
- Record context-size evidence for benchmarks.
- Continue banning the prohibited top types in source TypeScript.

## Non-goals

- Resuming one shared Codex thread across stages.
- Replaying plan reasoning or full transcripts.
- Adding embeddings, semantic retrieval, or a general memory service.
- Limiting the number of revision attempts.
- Isolating global skills and plugins. That is a separate runtime-profile optimization.
- Automatically changing an approved plan in place. A contradiction enters `needs_decision`.

## Considered approaches

### Resume one Codex thread

This preserves conversational context automatically, but transcript size grows with every stage and the read-only/write boundary becomes less clear. It also weakens independent stage recovery and benchmark attribution. Rejected.

### Continue forwarding generic Context Packets

This is the smallest code change, but stage identity remains implicit and consumers receive irrelevant packet fields. It cannot express an immutable approved-plan contract. Rejected.

### Structured Stage Context

Persist one approved plan, then construct a target-specific view for each stage. This keeps fresh-process isolation while making context explicit, testable, and compact. Selected.

## Domain model

### Proposed plan

The structured plan emitted by the plan stage. It is not executable authority until approval.

### Approved plan

The exact proposed-plan snapshot pinned by manual approval or `--yes`. Version `1` is used for this slice. Its SHA-256 digest is calculated from deterministic canonical JSON after Zod parsing.

### Plan reference

The approved plan version and digest. Every downstream context and result carries this reference.

### Stage context

A runtime projection assembled for one target stage. It is derived from the approved plan and the latest relevant durable outputs; it is not another source of truth.

## Strict schemas

The implementation uses strict Zod objects and inferred TypeScript types.

```ts
const PlanStepSchema = z
  .object({
    id: z.string().min(1),
    outcome: z.string().min(1),
    acceptanceCriteria: z.array(z.string().min(1)).min(1),
  })
  .strict();

const ApprovedPlanSchema = z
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

const PlanReferenceSchema = z
  .object({
    version: z.literal(1),
    digest: z.string().regex(/^sha256:[a-f0-9]{64}$/),
  })
  .strict();
```

The plan stage uses a dedicated `PlanContextPacketSchema` that requires `proposedPlan`. Generic Context Packets remain readable for non-plan stages and legacy data.

Review findings gain stable identity:

```ts
const ReviewFindingSchema = z
  .object({
    id: z.string().min(1),
    planStepId: z.string().min(1).nullable(),
    priority: z.enum(["P0", "P1", "P2", "P3"]),
    summary: z.string().min(1),
    evidence: z.array(z.string().min(1)).min(1),
    requiredChange: z.string().min(1),
  })
  .strict();
```

A nullable `planStepId` supports cross-cutting findings while preserving a stable finding ID.

## Stage-specific contexts

`StageContextSchema` is a discriminated union on `targetStage`.

### Implementation context

```ts
{
  targetStage: "implement",
  planReference,
  approvedPlan,
  openStepIds,
  unresolvedFindings
}
```

The first implementation receives no earlier implementation packet. A revision receives only the latest unresolved P0/P1/P2 findings. Resolved findings, old implementation summaries, classification output, and investigation packets are excluded.

### Review context

```ts
{
  targetStage: "review",
  planReference,
  plan: {
    goal,
    scope,
    nonGoals,
    constraints,
    steps: [{ id, outcome, acceptanceCriteria }]
  },
  implementation: {
    completedStepIds,
    changedArtifacts,
    verificationEvidence
  }
}
```

Review inspects the current repository diff through its existing read-only tools. It does not receive the implementation transcript.

### Escalation context

```ts
{
  targetStage: "resolve_escalation",
  planReference,
  approvedPlan,
  affectedStepId,
  contradictionEvidence,
  decisionRequired
}
```

An escalation resolution may advise how to continue within the approved plan. Changing the plan remains a human decision and is outside this slice.

## Context assembly

A new context feature owns projection rules:

```text
src/features/context/
  approved-plan.ts
  stage-context.ts
  context-assembler.ts
```

`ContextAssembler` depends on typed run and stage-attempt inputs, not SQLite. The orchestrator obtains durable records through `RunLedger`, invokes the assembler, validates the resulting union member, and passes it to `StageExecutor`.

The assembler follows these rules:

1. Load the pinned approved plan and verify its digest.
2. Select the target-stage projection.
3. Use only the latest relevant completed result.
4. Include unresolved blocking findings only for revision implementation.
5. Reject a finding whose non-null `planStepId` is absent from the approved plan.
6. Return context metadata with included sections and serialized byte size.

For the first implementation, every approved plan step is open. After an implementation result, `openStepIds` is the set of approved step IDs not present in `completedStepIds`, plus any non-null step IDs referenced by the latest unresolved blocking findings. The latest completed review packet is authoritative: a previous finding absent from that review is resolved, while a finding repeated with the same ID remains unresolved. A blocking finding with a null step reference is still included in `unresolvedFindings` without changing `openStepIds`.

Investigation evidence is consumed by the plan stage. Once the plan is approved, downstream stages use the approved decisions and evidence references rather than the investigation packet.

## Persistence and approval

SQLite migration adds nullable columns to `runs`:

```text
approved_plan_json TEXT
approved_plan_digest TEXT
approved_plan_version INTEGER
```

Manual approval is one transaction:

1. Verify the run is awaiting implementation approval.
2. Parse the latest plan-stage output as `PlanContextPacketSchema`.
3. Canonically serialize and hash `proposedPlan`.
4. Write the plan JSON, digest, version, and implementation approval.
5. Record `plan.approved` with the plan reference.

For `--yes`, the orchestrator performs the same pinning operation immediately after a successful plan stage and before advancing to implementation. Manual and automatic approval therefore produce the same persisted representation.

Stage attempt history remains complete. `input_text` stores a compact `StageAttemptInputRecord` containing the plan reference, included-section names, and context metrics rather than duplicating the full approved plan. The exact plan remains available through the run record.

Legacy runs remain readable. A legacy run that has reached implementation or review without an approved plan transitions to `needs_decision` with `context.approved_plan_missing` instead of crashing or inventing a plan. New runs always use the structured contract.

## Result contracts

Implementation and review results carry `planReference`. Implementation adds:

```ts
{
  completedStepIds,
  changedArtifacts,
  verificationEvidence
}
```

Review returns `reviewFindings`, including an empty array for a clean review. Before persisting either result, the orchestrator verifies that the returned plan reference matches the pinned run reference.

## Prompt construction and caching

The executor renders prompts in this order:

```text
stable orchestration instruction
task
canonical approved-plan JSON or review projection
stage-specific incremental context
stage instruction and selected skill
```

The common task and plan prefix remains byte-identical across compatible stages using the same model. Stage-specific content appears after the stable prefix. No transcript or unused packet is rendered.

Skill and plugin discovery performed by Codex may still alter the process prefix. Restricting those global inputs is a separate follow-up because it changes runtime/profile isolation rather than Stage Context semantics.

## Failure handling

- Invalid plan output fails the plan stage through its output schema.
- Missing approved plan before implementation or review produces `needs_decision` and `context.approved_plan_missing`.
- Stored JSON and digest mismatch produces `needs_decision` and `context.plan_mismatch`.
- A stage result with a stale plan reference is not persisted as completed; the run enters `needs_decision` with `context.stale_result`.
- An invalid plan-step reference in a finding fails review output validation.
- Repository evidence that contradicts the plan follows the existing escalation route.
- No fallback reconstructs an approved plan from transcript text.

## Observability

Each stage start records a `context.assembled` event containing:

```text
plan_version
plan_digest
serialized_bytes
source_packet_count
included_sections
target_stage
```

Benchmark aggregation reports these metrics per stage and per variant. Participant token metrics remain separate from evaluator metrics. This makes it possible to attribute token growth to the context delivered to a stage rather than only to the final run total.

## Testing strategy

### Schema tests

- Plan, reference, result, finding, and stage-context schemas reject extra or malformed fields.
- Plan step IDs are unique.
- Finding IDs are unique and non-null step references exist in the plan.

### Approval and ledger tests

- Manual approval and `--yes` pin identical plan JSON and digest.
- SQLite reopen preserves the approved plan.
- Migration keeps legacy runs readable.
- A legacy run missing an approved plan enters `needs_decision` before a write stage.

### Context assembler tests

- Implementation receives the full approved plan, open steps, and only unresolved blocking findings.
- Review receives acceptance criteria and the latest implementation result, but no investigation or classification packet.
- Escalation receives only the approved plan and contradiction data.
- Repeated revision cycles keep the assembled source count and unrelated sections bounded.

### Orchestration and executor tests

- Implementation and review receive the pinned plan after process restart.
- Digest mismatch and stale stage results prevent advancement.
- The stable plan prefix is byte-identical where the same projection applies.
- Context metadata is emitted before process launch.

### Full verification

- `bun run check` passes.
- A real trial benchmark records context size, cached input, uncached input, execution time, and quality for Auto and Normal.

## Delivery boundary

This design is one vertical feature: structured plan output, approval pinning, stage-specific context assembly, prompt rendering, compatibility handling, telemetry, and tests. Runtime isolation for skills/plugins is the next independent optimization and must be benchmarked separately.
