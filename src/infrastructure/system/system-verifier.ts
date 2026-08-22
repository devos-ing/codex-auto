import { VerificationResultSchema, type VerificationResult } from "../../features/benchmark/benchmark.ts";
import type { VerificationPort } from "../../features/benchmark/ports.ts";

const MAX_OUTPUT_CHARACTERS = 65_536;
function bound(text: string): { value: string; truncated: boolean } {
  return text.length > MAX_OUTPUT_CHARACTERS
    ? { value: text.slice(0, MAX_OUTPUT_CHARACTERS), truncated: true }
    : { value: text, truncated: false };
}

export class SystemVerifier implements VerificationPort {
  async verify(worktreePath: string, commands: string[], signal?: AbortSignal): Promise<VerificationResult> {
    const startedAt = Date.now();
    const results = [];
    for (const command of commands) {
      const commandStartedAt = Date.now();
      const process = Bun.spawn(["/bin/zsh", "-lc", command], {
        cwd: worktreePath,
        stdout: "pipe",
        stderr: "pipe",
        ...(signal === undefined ? {} : { signal }),
      });
      const [exitCode, stdout, stderr] = await Promise.all([
        process.exited,
        new Response(process.stdout).text(),
        new Response(process.stderr).text(),
      ]);
      const boundedStdout = bound(stdout);
      const boundedStderr = bound(stderr);
      results.push({
        command,
        exitCode,
        stdout: boundedStdout.value,
        stderr: boundedStderr.value,
        truncated: boundedStdout.truncated || boundedStderr.truncated,
        durationMs: Date.now() - commandStartedAt,
      });
    }
    return VerificationResultSchema.parse({
      passed: results.every((item) => item.exitCode === 0),
      durationMs: Date.now() - startedAt,
      commands: results,
    });
  }
}
