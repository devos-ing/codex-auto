import chalk from "chalk";
import { parseArgs } from "citty";
import { z } from "zod";
import type { Orchestrator } from "../features/orchestration/orchestrator.ts";
import type { DoctorReport } from "../features/doctor/doctor.ts";
import type { RunLedger } from "../features/runs/run-ledger.ts";
import type { Run } from "../features/runs/run.ts";
import { TaskClassificationSchema } from "../features/routing/classification.ts";
import { planRoute } from "../features/routing/route-policy.ts";

export type Terminal = {
  write(line: string): void;
  writeError(line: string): void;
};

type CliDependencies = {
  ledger: RunLedger;
  orchestrator: Orchestrator;
  terminal: Terminal;
  doctor: () => Promise<DoctorReport>;
  benchmark: (argv: string[]) => Promise<number>;
};

const RunArgumentsSchema = z.object({
  task: z.string().trim().min(1),
  repoPath: z.string().min(1),
  autoApprove: z.boolean(),
  dryRun: z.boolean(),
  explain: z.boolean(),
});

type RunArguments = z.infer<typeof RunArgumentsSchema>;

const commands = new Set(["run", "resume", "approve", "status", "doctor", "help"]);

function rejectUnsupportedOptions(args: string[], supported: Set<string>): void {
  for (const value of args) {
    if (!value.startsWith("-")) continue;
    const name = value.replace(/^-+/, "").split("=", 1)[0];
    if (name === undefined || !supported.has(name)) throw new Error(`Unsupported option: ${value}`);
  }
}

function parseRunArguments(argv: string[]): RunArguments {
  const args = argv[0] === "run" ? argv.slice(1) : argv;
  rejectUnsupportedOptions(args, new Set(["repo", "yes", "y", "dry-run", "explain"]));
  const parsed = parseArgs(args, {
    repo: { type: "string", default: process.cwd() },
    yes: { type: "boolean", alias: "y" },
    "dry-run": { type: "boolean" },
    explain: { type: "boolean" },
  });

  return RunArgumentsSchema.parse({
    task: parsed._.join(" "),
    repoPath: parsed.repo,
    autoApprove: parsed.yes ?? false,
    dryRun: parsed["dry-run"] ?? false,
    explain: parsed.explain ?? false,
  });
}

function doctorStatus(status: DoctorReport["checks"][number]["status"]): string {
  if (status === "ok") return chalk.green("✓");
  if (status === "warning") return chalk.yellow("!");
  return chalk.red("✗");
}

function renderRun(run: Run, terminal: Terminal, explain: boolean): void {
  terminal.write(`Run ${run.id}: ${run.status}`);
  if (run.route !== null) {
    terminal.write(
      `Route: ${run.route.stages
        .map((stage) => `${stage.kind}=${stage.modelRole}/${stage.effort}/${stage.skill ?? "none"}`)
        .join(" -> ")}`,
    );
    if (explain) {
      for (const receipt of run.route.receipts) {
        terminal.write(`[${receipt.ruleId}] ${receipt.stage}: ${receipt.reason}`);
      }
    }
  }
  if (run.status === "awaiting_approval") {
    terminal.write(`Continue workspace writes: codex-auto approve ${run.id}`);
  }
  if (run.status === "needs_decision") {
    terminal.write(`Human decision required before run ${run.id} can continue.`);
  }
}

function printHelp(terminal: Terminal): void {
  terminal.write("Usage:");
  terminal.write('  codex-auto "task" [--repo PATH] [--yes] [--explain]');
  terminal.write('  codex-auto run "task" [--repo PATH] [--dry-run]');
  terminal.write("  codex-auto approve RUN_ID");
  terminal.write("  codex-auto resume RUN_ID");
  terminal.write("  codex-auto status [RUN_ID]");
  terminal.write("  codex-auto doctor");
  terminal.write('  codex-auto benchmark task "TASK" --verify COMMAND [--keep-worktrees]');
  terminal.write("  codex-auto benchmark approve|status|resume|report BENCHMARK_ID");
}

export async function runCli(argv: string[], dependencies: CliDependencies): Promise<number> {
  if (argv.length === 0 || argv[0] === "help" || argv[0] === "--help" || argv[0] === "-h") {
    printHelp(dependencies.terminal);
    return 0;
  }

  try {
    const command = argv[0];
    if (command === "benchmark") return dependencies.benchmark(argv.slice(1));
    if (command === "doctor") {
      const report = await dependencies.doctor();
      for (const item of report.checks) {
        dependencies.terminal.write(`${doctorStatus(item.status)} ${item.name}: ${item.detail}`);
        if (item.action !== null) dependencies.terminal.write(`  Fix: ${item.action}`);
      }
      return report.ok ? 0 : 1;
    }

    if (command === "status") {
      const id = argv[1];
      if (id === undefined) {
        for (const run of dependencies.ledger.listRuns()) renderRun(run, dependencies.terminal, false);
        return 0;
      }
      const run = dependencies.ledger.getRun(id);
      if (run === null) throw new Error(`Run not found: ${id}`);
      renderRun(run, dependencies.terminal, true);
      return 0;
    }

    if (command === "approve" || command === "resume") {
      const id = argv[1];
      if (id === undefined) throw new Error(`${command} requires a run ID.`);
      if (command === "approve") dependencies.ledger.approveRun(id);
      const run = await dependencies.orchestrator.process(id);
      renderRun(run, dependencies.terminal, true);
      return run.status === "failed" ? 1 : 0;
    }

    if (command !== "run" && commands.has(command ?? "")) {
      throw new Error(`Unsupported command: ${command}`);
    }

    const input = parseRunArguments(argv);
    const created = dependencies.ledger.createRun({
      task: input.task,
      repoPath: input.repoPath,
      autoApprove: input.autoApprove,
    });
    if (input.dryRun) {
      const classification = TaskClassificationSchema.parse({
        taskType: "feature",
        scope: "medium",
        ambiguity: 6,
        architectureRisk: 6,
        needsRepoResearch: true,
        securitySensitive: false,
        concurrencySensitive: false,
        irreversibleChange: false,
      });
      dependencies.ledger.saveClassificationAndRoute(created.id, classification, planRoute(classification));
      dependencies.ledger.updateProgress(created.id, "dry_run", 0, null);
      renderRun(dependencies.ledger.getRun(created.id) ?? created, dependencies.terminal, true);
      return 0;
    }

    const processed = await dependencies.orchestrator.process(created.id);
    renderRun(processed, dependencies.terminal, input.explain);
    return processed.status === "failed" ? 1 : 0;
  } catch {
    dependencies.terminal.writeError("Command failed. Run with --help to inspect supported usage.");
    return 1;
  }
}
