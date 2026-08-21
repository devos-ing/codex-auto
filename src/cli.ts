#!/usr/bin/env bun

import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { runCli, type Terminal } from "./app/cli-app.ts";
import { runDoctor } from "./features/doctor/doctor.ts";
import { Orchestrator } from "./features/orchestration/orchestrator.ts";
import { BunCodexProcessRunner } from "./infrastructure/codex/codex-process.ts";
import { CodexStageExecutor } from "./infrastructure/codex/codex-stage-executor.ts";
import { SqliteRunLedger } from "./infrastructure/sqlite/sqlite-run-ledger.ts";
import { systemDoctorProbe } from "./infrastructure/system/system-doctor-probe.ts";

const terminal: Terminal = {
  write: (line) => console.log(line),
  writeError: (line) => console.error(line),
};

async function main(): Promise<number> {
  const applicationHome = resolve(process.env.CODEX_AUTO_HOME ?? join(homedir(), ".codex-auto"));
  const skillsRoot = resolve(
    process.env.CODEX_AUTO_SKILLS_ROOT ?? join(homedir(), ".agents", "skills"),
  );
  const ledger = new SqliteRunLedger(join(applicationHome, "runs.sqlite"));
  const processRunner = new BunCodexProcessRunner(join(applicationHome, "tmp"));
  const executor = new CodexStageExecutor(processRunner, {
    luna: process.env.CODEX_AUTO_MODEL_LUNA ?? "gpt-5.6-luna",
    terra: process.env.CODEX_AUTO_MODEL_TERRA ?? "gpt-5.6-terra",
    sol: process.env.CODEX_AUTO_MODEL_SOL ?? "gpt-5.6-sol",
  }, (runId, event) => {
    ledger.appendEvent({
      runId,
      type: `codex.${event.type}`,
      payload: JSON.stringify(event),
    });
  });
  const orchestrator = new Orchestrator(ledger, executor);
  const repoPath = process.cwd();

  try {
    return await runCli(process.argv.slice(2), {
      ledger,
      orchestrator,
      terminal,
      doctor: () => runDoctor({ repoPath, skillsRoot, probe: systemDoctorProbe }),
    });
  } finally {
    ledger.close();
  }
}

if (import.meta.main) process.exitCode = await main();
