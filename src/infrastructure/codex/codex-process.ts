import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { z } from "zod";
import { ReasoningEffortSchema, StageAccessSchema } from "../../features/routing/route-policy.ts";

export const CodexJsonEventSchema = z
  .object({
    type: z.string().min(1),
    thread_id: z.string().optional(),
  })
  .loose();

export const CodexProcessRequestSchema = z.object({
  model: z.string().min(1),
  effort: ReasoningEffortSchema,
  sandbox: StageAccessSchema,
  cwd: z.string().min(1),
  prompt: z.string().min(1),
  outputSchemaJson: z.string().min(1).nullable(),
});

export const CodexProcessResultSchema = z.object({
  finalOutput: z.string(),
});

const CodexArgumentInputSchema = CodexProcessRequestSchema.pick({
  model: true,
  effort: true,
  sandbox: true,
  cwd: true,
}).extend({
  outputSchemaPath: z.string().min(1).nullable(),
  outputPath: z.string().min(1),
});

export type CodexJsonEvent = z.infer<typeof CodexJsonEventSchema>;
export type CodexProcessRequest = z.infer<typeof CodexProcessRequestSchema>;
export type CodexProcessResult = z.infer<typeof CodexProcessResultSchema>;
type CodexArgumentInput = z.infer<typeof CodexArgumentInputSchema>;

export function buildCodexArgs(input: CodexArgumentInput): string[] {
  const value = CodexArgumentInputSchema.parse(input);
  const argumentsList = [
    "codex",
    "exec",
    "--json",
    "--model",
    value.model,
    "--config",
    `model_reasoning_effort="${value.effort}"`,
    "--sandbox",
    value.sandbox,
    "--cd",
    value.cwd,
    "--output-last-message",
    value.outputPath,
    "-",
  ];
  return value.outputSchemaPath === null
    ? argumentsList
    : [...argumentsList.slice(0, -3), "--output-schema", value.outputSchemaPath, ...argumentsList.slice(-3)];
}

export function parseJsonlEvents(jsonl: string): CodexJsonEvent[] {
  return jsonl
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .map((line) => CodexJsonEventSchema.parse(JSON.parse(line)));
}

export function emitJsonlEvents(
  jsonl: string,
  emitEvent: (event: CodexJsonEvent) => void,
): void {
  for (const event of parseJsonlEvents(jsonl)) emitEvent(event);
}

export function emitEventsAndAssertSuccess(
  exitCode: number,
  stdout: string,
  stderr: string,
  emitEvent: (event: CodexJsonEvent) => void,
): void {
  emitJsonlEvents(stdout, emitEvent);
  if (exitCode !== 0) throw new Error(`Codex exited with ${exitCode}: ${stderr.trim()}`);
}

export class BunCodexProcessRunner {
  readonly #temporaryRoot: string;

  constructor(temporaryRoot = join(tmpdir(), "codex-auto")) {
    this.#temporaryRoot = temporaryRoot;
  }

  async run(
    request: CodexProcessRequest,
    emitEvent: (event: CodexJsonEvent) => void,
    signal?: AbortSignal,
  ): Promise<CodexProcessResult> {
    const value = CodexProcessRequestSchema.parse(request);
    await mkdir(this.#temporaryRoot, { recursive: true });
    const directory = await mkdtemp(join(this.#temporaryRoot, "stage-"));
    const outputSchemaPath = join(directory, "output-schema.json");
    const outputPath = join(directory, "final-output.json");

    try {
      if (value.outputSchemaJson !== null) await writeFile(outputSchemaPath, value.outputSchemaJson, "utf8");
      const args = buildCodexArgs({
        model: value.model,
        effort: value.effort,
        sandbox: value.sandbox,
        cwd: value.cwd,
        outputSchemaPath: value.outputSchemaJson === null ? null : outputSchemaPath,
        outputPath,
      });
      const process = Bun.spawn(args, {
        cwd: value.cwd,
        stdin: "pipe",
        stdout: "pipe",
        stderr: "pipe",
        ...(signal === undefined ? {} : { signal }),
      });
      process.stdin.write(value.prompt);
      process.stdin.end();
      const [exitCode, stdout, stderr] = await Promise.all([
        process.exited,
        new Response(process.stdout).text(),
        new Response(process.stderr).text(),
      ]);
      emitEventsAndAssertSuccess(exitCode, stdout, stderr, emitEvent);
      return CodexProcessResultSchema.parse({
        finalOutput: await readFile(outputPath, "utf8"),
      });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }
}
