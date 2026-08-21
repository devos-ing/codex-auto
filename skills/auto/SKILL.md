---
name: auto
description: Route a software-engineering task through the installed codex-auto CLI when the user wants automatic Codex model, effort, and Matt Pocock skill selection.
---

# Auto

Use the external `codex-auto` CLI as the routing source of truth. Do not reproduce its policy or select models and methodology skills inside this skill.

For the user's target repository:

1. On first use, or after a dependency error, run `codex-auto doctor` and report each actionable fix.
2. Start the task with `codex-auto "<task>" --repo "<repository>" --explain`.
3. Report the durable run ID, route receipt, and current status.
4. If the run pauses before workspace writes, ask for approval. Run `codex-auto approve <run-id>` only after approval.
5. Use `codex-auto resume <run-id>` after an interruption.

Do not add `--yes` unless the user explicitly authorizes the generated plan to proceed through workspace writes without a separate approval pause. The CLI owns state, fresh contexts, escalation, and recovery.
