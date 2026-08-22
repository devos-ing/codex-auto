import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { BenchmarkEnvironmentSchema, type BenchmarkEnvironment } from "../../features/benchmark/benchmark.ts";
import type { EnvironmentProbePort } from "../../features/benchmark/ports.ts";

const PackageSchema = z.object({ version: z.string().min(1) });
type ProcessRunner = (args: string[]) => Promise<string>;
type Options = { controllerRoot: string; run?: ProcessRunner; readPackage?: (path: string) => Promise<string> };

async function systemRun(args: string[]): Promise<string> {
  const process = Bun.spawn(args, { stdout: "pipe", stderr: "pipe" });
  const [exitCode, stdout, stderr] = await Promise.all([
    process.exited,
    new Response(process.stdout).text(),
    new Response(process.stderr).text(),
  ]);
  if (exitCode !== 0) throw new Error(`Environment probe failed: ${stderr.trim()}`);
  return stdout;
}

export class SystemBenchmarkEnvironment implements EnvironmentProbePort {
  readonly #controllerRoot: string;
  readonly #run: ProcessRunner;
  readonly #readPackage: (path: string) => Promise<string>;
  constructor(options: Options) {
    this.#controllerRoot = options.controllerRoot;
    this.#run = options.run ?? systemRun;
    this.#readPackage = options.readPackage ?? ((path) => readFile(path, "utf8"));
  }
  async probe(): Promise<BenchmarkEnvironment> {
    const [codexVersion, controllerCommit, packageText] = await Promise.all([
      this.#run(["codex", "--version"]),
      this.#run(["git", "-C", this.#controllerRoot, "rev-parse", "HEAD"]),
      this.#readPackage(join(this.#controllerRoot, "package.json")),
    ]);
    return BenchmarkEnvironmentSchema.parse({
      controllerVersion: PackageSchema.parse(JSON.parse(packageText)).version.trim(),
      controllerCommit: controllerCommit.trim(),
      codexVersion: codexVersion.trim(),
    });
  }
}
