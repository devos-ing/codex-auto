import { mkdir, mkdtemp } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { WorktreePort } from "../../features/benchmark/ports.ts";

async function runGit(args: string[]): Promise<string> {
  const process = Bun.spawn(["git", ...args], { stdout: "pipe", stderr: "pipe" });
  const [exitCode, stdout, stderr] = await Promise.all([
    process.exited,
    new Response(process.stdout).text(),
    new Response(process.stderr).text(),
  ]);
  if (exitCode !== 0) throw new Error(`Git failed: ${stderr.trim()}`);
  return stdout;
}

export class GitWorktreeManager implements WorktreePort {
  readonly #worktreeRoot: string;
  constructor(worktreeRoot: string) {
    this.#worktreeRoot = resolve(worktreeRoot);
  }
  async resolveCleanBase(repoPath: string, baseRef: string): Promise<string> {
    const dirty = await runGit(["-C", repoPath, "status", "--porcelain"]);
    if (dirty.trim().length > 0) throw new Error("Repository must be clean before starting a benchmark.");
    return (await runGit(["-C", repoPath, "rev-parse", "--verify", `${baseRef}^{commit}`])).trim();
  }
  async create(repoPath: string, baseCommit: string, trialId: string): Promise<{ path: string }> {
    await mkdir(this.#worktreeRoot, { recursive: true });
    const path = await mkdtemp(join(this.#worktreeRoot, `${trialId}-`));
    await runGit(["-C", repoPath, "worktree", "add", "--detach", path, baseCommit]);
    return { path };
  }
  async capturePatch(worktreePath: string): Promise<string> {
    await runGit(["-C", worktreePath, "add", "-N", "--", "."]);
    return runGit(["-C", worktreePath, "diff", "--binary", "HEAD"]);
  }
  async remove(repoPath: string, worktreePath: string): Promise<void> {
    await runGit(["-C", repoPath, "worktree", "remove", "--force", resolve(worktreePath)]);
  }
}
