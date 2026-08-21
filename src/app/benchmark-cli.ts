import { z } from "zod";
import { BenchmarkRequestSchema, type BenchmarkCoordinator, type BenchmarkRequest } from "../features/benchmark/benchmark-coordinator.ts";
import type { BenchmarkLedger } from "../features/benchmark/benchmark-ledger.ts";
import { BenchmarkEffortSchema, BenchmarkModeSchema, BenchmarkRunSchema, type BenchmarkEffort, type BenchmarkMode } from "../features/benchmark/benchmark.ts";
import { buildBenchmarkReport, renderBenchmarkJson, renderBenchmarkMarkdown } from "../features/benchmark/report.ts";
import type { Terminal } from "./cli-app.ts";

type BenchmarkCliDependencies = {
  coordinator: Pick<BenchmarkCoordinator, "create" | "approve" | "resume">;
  ledger: Pick<BenchmarkLedger, "getBenchmark" | "listTrials">;
  terminal: Terminal;
};
function parseTask(argv: string[]): BenchmarkRequest {
  const task = argv[0]; if (task === undefined) throw new Error("benchmark task requires a task.");
  let repoPath = process.cwd(); let baseRef = "HEAD"; let mode: BenchmarkMode = "trial"; let repetitionOverride: number | null = null;
  let model = "gpt-5.6-terra"; let effort: BenchmarkEffort = "high"; let approved = false; let keepWorktrees = false;
  const acceptanceCommands: string[] = [];
  for (let index = 1; index < argv.length; index += 1) {
    const option = argv[index]; const value = argv[index + 1];
    if (option === "--yes") { approved = true; continue; }
    if (option === "--keep-worktrees") { keepWorktrees = true; continue; }
    if (option === "--repo" || option === "--base" || option === "--verify" || option === "--mode" || option === "--repeat" || option === "--model" || option === "--effort") {
      if (value === undefined) throw new Error(`${option} requires a value.`); index += 1;
      if (option === "--repo") repoPath = value;
      if (option === "--base") baseRef = value;
      if (option === "--verify") acceptanceCommands.push(value);
      if (option === "--mode") mode = BenchmarkModeSchema.parse(value);
      if (option === "--repeat") repetitionOverride = z.coerce.number().int().positive().parse(value);
      if (option === "--model") model = value;
      if (option === "--effort") effort = BenchmarkEffortSchema.parse(value);
      continue;
    }
    throw new Error(`Unsupported option: ${option}`);
  }
  return BenchmarkRequestSchema.parse({ task, repoPath, baseRef, acceptanceCommands, mode, repetitionOverride, baseline: { model, effort }, approved, keepWorktrees, orderSeed: Math.floor(Math.random() * 2_147_483_647) });
}

function printStatus(id: string, dependencies: BenchmarkCliDependencies): void {
  const run = dependencies.ledger.getBenchmark(id); if (run === null) throw new Error(`Benchmark not found: ${id}`);
  dependencies.terminal.write(`Benchmark ${run.id}: ${run.status}`);
  for (const trial of dependencies.ledger.listTrials(id)) dependencies.terminal.write(`${trial.variant} repetition ${trial.repetition}: ${trial.status}`);
}

export async function runBenchmarkCli(argv: string[], dependencies: BenchmarkCliDependencies): Promise<number> {
  try {
    const command = argv[0];
    if (command === "task") {
      const input = parseTask(argv.slice(1));
      const count = (input.repetitionOverride ?? (input.mode === "publish" ? 3 : 1)) * 2;
      dependencies.terminal.write(`This benchmark will run Codex ${count} time(s).`);
      const created = await dependencies.coordinator.create(input);
      dependencies.terminal.write(`Benchmark ${created.id}: ${created.status}`);
      if (created.status === "awaiting_approval") dependencies.terminal.write(`Continue candidate writes: codex-auto benchmark approve ${created.id}`);
      return 0;
    }
    const id = argv[1]; if (id === undefined) throw new Error(`benchmark ${command ?? "command"} requires an ID.`);
    if (command === "approve") { await dependencies.coordinator.approve(id); printStatus(id, dependencies); return 0; }
    if (command === "resume") { await dependencies.coordinator.resume(id); printStatus(id, dependencies); return 0; }
    if (command === "status") { printStatus(id, dependencies); return 0; }
    if (command === "report") {
      const format = argv[2] === undefined ? "markdown" : argv[2] === "--format" ? argv[3] : "";
      const validFormat = z.enum(["markdown", "json"]).parse(format);
      const run = BenchmarkRunSchema.parse(dependencies.ledger.getBenchmark(id));
      const report = buildBenchmarkReport(run, dependencies.ledger.listTrials(id));
      dependencies.terminal.write(validFormat === "markdown" ? renderBenchmarkMarkdown(report) : renderBenchmarkJson(report));
      return 0;
    }
    throw new Error("Unsupported benchmark command.");
  } catch {
    dependencies.terminal.writeError("Benchmark command failed. Run with --help to inspect supported usage.");
    return 1;
  }
}
