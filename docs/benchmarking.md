# Real-task benchmarks

Use a clean repository with a committed base revision. A benchmark creates fresh temporary worktrees, so expect disk use for each candidate and the token cost of the full Auto route plus a direct baseline and blind review.

`trial` runs one Auto and one Normal participant. `publish` defaults to three repetitions per participant and reports medians. Participant token and execution-time values include only candidate work; verifier, evaluator, worktree, and total wall time remain separate. Evaluator cost is separate so a review cannot make either participant appear more expensive.

Start a durable, approval-gated benchmark:

```bash
codex-auto benchmark task "Isolate each Codex stage's skills and plugin context" \
  --repo . --base HEAD --verify "bun run check" --mode trial
```

Then explicitly allow candidate writes and inspect the result. Approval authorizes both Auto and Normal to implement and verify the recorded task; the direct candidate does not request a second plan or workspace-write approval:

```bash
codex-auto benchmark approve <benchmark-id>
codex-auto benchmark status <benchmark-id>
codex-auto benchmark resume <benchmark-id>
codex-auto benchmark report <benchmark-id> --format markdown
codex-auto benchmark report <benchmark-id> --format json
```

`passed` means the participant completed and every acceptance command passed. `failed` has a completed but failing candidate or verification result. `invalid` means there is no comparable quality observation: the participant or evaluator failed, or its same-repetition peer is invalid or missing. When a peer is unavailable, participant token, verification, and patch evidence are retained, but the evaluator is skipped for that pair. Other publish repetitions remain independent. `interrupted` retains partial evidence for explicit resume. Use `--keep-worktrees` on `benchmark task` to retain candidate paths for debugging; the policy is persisted for later approval or resume.

Reports preserve both patches and never automatically merge a candidate. The first context-isolation ticket above should use `bun run check` as its acceptance command.
