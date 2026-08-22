#!/usr/bin/env bun

import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { runCli, type Terminal } from "./app/cli-app.ts";
import { runBenchmarkCli } from "./app/benchmark-cli.ts";
import { AutoBenchmarkParticipant } from "./app/auto-benchmark-participant.ts";
import { RunEventRelay } from "./app/run-event-relay.ts";
import { BenchmarkCoordinator } from "./features/benchmark/benchmark-coordinator.ts";
import { aggregateInterruptedMetrics } from "./features/benchmark/metrics.ts";
import { runDoctor } from "./features/doctor/doctor.ts";
import { Orchestrator } from "./features/orchestration/orchestrator.ts";
import { BunCodexProcessRunner } from "./infrastructure/codex/codex-process.ts";
import { CodexBenchmarkEvaluator } from "./infrastructure/codex/codex-benchmark-evaluator.ts";
import { DirectBenchmarkParticipant } from "./infrastructure/codex/direct-benchmark-participant.ts";
import { CodexStageExecutor } from "./infrastructure/codex/codex-stage-executor.ts";
import { GitWorktreeManager } from "./infrastructure/git/git-worktree-manager.ts";
import { SqliteBenchmarkLedger } from "./infrastructure/sqlite/sqlite-benchmark-ledger.ts";
import { SqliteRunLedger } from "./infrastructure/sqlite/sqlite-run-ledger.ts";
import { SystemBenchmarkEnvironment } from "./infrastructure/system/system-benchmark-environment.ts";
import { systemDoctorProbe } from "./infrastructure/system/system-doctor-probe.ts";
import { SystemVerifier } from "./infrastructure/system/system-verifier.ts";

const terminal: Terminal = {
  write: (line) => console.log(line),
  writeError: (line) => console.error(line),
};

async function main(): Promise<number> {
  const applicationHome = resolve(process.env.CODEX_AUTO_HOME ?? join(homedir(), ".codex-auto"));
  const skillsRoot = resolve(process.env.CODEX_AUTO_SKILLS_ROOT ?? join(homedir(), ".agents", "skills"));
  const ledger = new SqliteRunLedger(join(applicationHome, "runs.sqlite"));
  const benchmarkLedger = new SqliteBenchmarkLedger(join(applicationHome, "runs.sqlite"), {
    aggregateInterruptedMetrics,
  });
  const processRunner = new BunCodexProcessRunner(join(applicationHome, "tmp"));
  const runEvents = new RunEventRelay();
  const executor = new CodexStageExecutor(
    processRunner,
    {
      luna: process.env.CODEX_AUTO_MODEL_LUNA ?? "gpt-5.6-luna",
      terra: process.env.CODEX_AUTO_MODEL_TERRA ?? "gpt-5.6-terra",
      sol: process.env.CODEX_AUTO_MODEL_SOL ?? "gpt-5.6-sol",
    },
    (runId, event) => {
      const benchmarkEvent = { type: `codex.${event.type}`, payload: JSON.stringify(event) };
      ledger.appendEvent({
        runId,
        type: benchmarkEvent.type,
        payload: benchmarkEvent.payload,
      });
      runEvents.publish(runId, benchmarkEvent);
    },
  );
  const orchestrator = new Orchestrator(ledger, executor);
  const coordinator = new BenchmarkCoordinator({
    ledger: benchmarkLedger,
    worktrees: new GitWorktreeManager(join(applicationHome, "benchmarks", "worktrees")),
    autoParticipant: new AutoBenchmarkParticipant(ledger, orchestrator, runEvents),
    normalParticipant: new DirectBenchmarkParticipant(processRunner),
    verifier: new SystemVerifier(),
    evaluator: new CodexBenchmarkEvaluator(processRunner, {
      model: process.env.CODEX_AUTO_MODEL_TERRA ?? "gpt-5.6-terra",
      effort: "high",
    }),
    environment: new SystemBenchmarkEnvironment({ controllerRoot: resolve(import.meta.dir, "..") }),
  });
  const repoPath = process.cwd();

  try {
    return await runCli(process.argv.slice(2), {
      ledger,
      orchestrator,
      terminal,
      doctor: () =>
        runDoctor({
          repoPath,
          skillsRoot,
          benchmarkWorktreeRoot: join(applicationHome, "benchmarks", "worktrees"),
          probe: systemDoctorProbe,
        }),
      benchmark: (argv) => runBenchmarkCli(argv, { coordinator, ledger: benchmarkLedger, terminal }),
    });
  } finally {
    ledger.close();
    benchmarkLedger.close();
  }
}

if (import.meta.main) process.exitCode = await main();
