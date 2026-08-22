import { parseArgs } from "citty";
import { z } from "zod";
import {
  BenchmarkRequestSchema,
  type BenchmarkCoordinator,
  type BenchmarkRequest,
} from "../features/benchmark/benchmark-coordinator.ts";
import type { BenchmarkLedger } from "../features/benchmark/benchmark-ledger.ts";
import {
  BenchmarkEffortSchema,
  BenchmarkModeSchema,
  BenchmarkRunSchema,
  BenchmarkStatusSchema,
  BenchmarkTrialStatusSchema,
  BenchmarkVariantSchema,
} from "../features/benchmark/benchmark.ts";
import { buildBenchmarkReport, renderBenchmarkJson, renderBenchmarkMarkdown } from "../features/benchmark/report.ts";
import type { Terminal } from "./cli-app.ts";

type BenchmarkCliDependencies = {
  coordinator: Pick<BenchmarkCoordinator, "create" | "approve" | "resume">;
  ledger: Pick<BenchmarkLedger, "getBenchmark" | "listTrials">;
  terminal: Terminal;
};

const BenchmarkStatusFormatSchema = z.enum(["text", "json"]);
type BenchmarkStatusFormat = z.infer<typeof BenchmarkStatusFormatSchema>;

const BenchmarkStatusTrialOutputSchema = z
  .object({
    variant: BenchmarkVariantSchema,
    repetition: z.number().int().min(0),
    status: BenchmarkTrialStatusSchema,
  })
  .strict();

export const BenchmarkStatusOutputSchema = z
  .object({
    id: z.string().min(1),
    status: BenchmarkStatusSchema,
    trials: z.array(BenchmarkStatusTrialOutputSchema),
  })
  .strict();

function collectOptionValues(args: string[], option: string): string[] {
  return args.flatMap((value, index) => (value === option && args[index + 1] !== undefined ? [args[index + 1]!] : []));
}

function rejectUnsupportedOptions(args: string[]): void {
  const supported = new Set([
    "yes",
    "y",
    "keep-worktrees",
    "repo",
    "base",
    "verify",
    "mode",
    "repeat",
    "model",
    "effort",
  ]);
  for (const value of args) {
    if (!value.startsWith("-")) continue;
    const name = value.replace(/^-+/, "").split("=", 1)[0];
    if (name === undefined || !supported.has(name)) throw new Error(`Unsupported option: ${value}`);
  }
}

function parseTask(argv: string[]): BenchmarkRequest {
  rejectUnsupportedOptions(argv);
  const parsed = parseArgs(argv, {
    task: { type: "positional", required: true },
    repo: { type: "string", default: process.cwd() },
    base: { type: "string", default: "HEAD" },
    verify: { type: "string" },
    mode: { type: "enum", options: ["trial", "publish"], default: "trial" },
    repeat: { type: "string" },
    model: { type: "string", default: "gpt-5.6-terra" },
    effort: { type: "enum", options: ["low", "medium", "high", "xhigh"], default: "high" },
    yes: { type: "boolean", alias: "y" },
    "keep-worktrees": { type: "boolean" },
  });
  return BenchmarkRequestSchema.parse({
    task: parsed.task,
    repoPath: parsed.repo,
    baseRef: parsed.base,
    acceptanceCommands: collectOptionValues(argv, "--verify"),
    mode: BenchmarkModeSchema.parse(parsed.mode),
    repetitionOverride: parsed.repeat === undefined ? null : z.coerce.number().int().positive().parse(parsed.repeat),
    baseline: { model: parsed.model, effort: BenchmarkEffortSchema.parse(parsed.effort) },
    approved: parsed.yes ?? false,
    keepWorktrees: parsed["keep-worktrees"] ?? false,
    orderSeed: Math.floor(Math.random() * 2_147_483_647),
  });
}

function parseStatusFormat(argv: string[]): BenchmarkStatusFormat {
  if (argv.length === 0) return BenchmarkStatusFormatSchema.parse("text");
  if (argv.length === 2 && argv[0] === "--format" && argv[1] === "json") {
    return BenchmarkStatusFormatSchema.parse(argv[1]);
  }
  throw new Error("Unsupported benchmark status format arguments.");
}

function printStatus(id: string, format: BenchmarkStatusFormat, dependencies: BenchmarkCliDependencies): void {
  const run = dependencies.ledger.getBenchmark(id);
  if (run === null) throw new Error(`Benchmark not found: ${id}`);
  if (format === "text") {
    dependencies.terminal.write(`Benchmark ${run.id}: ${run.status}`);
    for (const trial of dependencies.ledger.listTrials(id))
      dependencies.terminal.write(`${trial.variant} repetition ${trial.repetition}: ${trial.status}`);
    return;
  }
  const output = BenchmarkStatusOutputSchema.parse({
    id: run.id,
    status: run.status,
    trials: dependencies.ledger.listTrials(id).map((trial) => ({
      variant: trial.variant,
      repetition: trial.repetition,
      status: trial.status,
    })),
  });
  dependencies.terminal.write(JSON.stringify(output));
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
      if (created.status === "awaiting_approval")
        dependencies.terminal.write(`Continue candidate writes: codex-auto benchmark approve ${created.id}`);
      return 0;
    }
    const id = argv[1];
    if (id === undefined) throw new Error(`benchmark ${command ?? "command"} requires an ID.`);
    if (command === "approve") {
      await dependencies.coordinator.approve(id);
      printStatus(id, "text", dependencies);
      return 0;
    }
    if (command === "resume") {
      await dependencies.coordinator.resume(id);
      printStatus(id, "text", dependencies);
      return 0;
    }
    if (command === "status") {
      const format = parseStatusFormat(argv.slice(2));
      printStatus(id, format, dependencies);
      return 0;
    }
    if (command === "report") {
      const format = argv[2] === undefined ? "markdown" : argv[2] === "--format" ? argv[3] : "";
      const validFormat = z.enum(["markdown", "json"]).parse(format);
      const run = BenchmarkRunSchema.parse(dependencies.ledger.getBenchmark(id));
      const report = buildBenchmarkReport(run, dependencies.ledger.listTrials(id));
      dependencies.terminal.write(
        validFormat === "markdown" ? renderBenchmarkMarkdown(report) : renderBenchmarkJson(report),
      );
      return 0;
    }
    throw new Error("Unsupported benchmark command.");
  } catch {
    dependencies.terminal.writeError("Benchmark command failed. Run with --help to inspect supported usage.");
    return 1;
  }
}
