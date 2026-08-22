import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile, access } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GitWorktreeManager } from "../../src/infrastructure/git/git-worktree-manager.ts";

const directories: string[] = [];
async function git(cwd: string, args: string[]): Promise<void> {
  const process = Bun.spawn(["git", "-C", cwd, ...args], { stdout: "ignore", stderr: "pipe" });
  if ((await process.exited) !== 0) throw new Error(await new Response(process.stderr).text());
}
async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}
afterEach(async () => {
  await Promise.all(directories.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

describe("GitWorktreeManager", () => {
  test("creates, captures, and removes an isolated worktree", async () => {
    const repo = await mkdtemp(join(tmpdir(), "codex-auto-git-"));
    directories.push(repo);
    await git(repo, ["init"]);
    await git(repo, ["config", "user.email", "test@example.com"]);
    await git(repo, ["config", "user.name", "Test"]);
    await writeFile(join(repo, "fixture.txt"), "original\n");
    await git(repo, ["add", "."]);
    await git(repo, ["commit", "-m", "base"]);
    const manager = new GitWorktreeManager(join(repo, "benchmark-worktrees"));
    const base = await manager.resolveCleanBase(repo, "HEAD");
    const worktree = await manager.create(repo, base, "trial-auto-0");
    await writeFile(join(worktree.path, "fixture.txt"), "changed\n");
    await writeFile(join(worktree.path, "new-file.txt"), "new\n");
    const patch = await manager.capturePatch(worktree.path);
    expect(patch).toContain("fixture.txt");
    expect(patch).toContain("new-file.txt");
    await manager.remove(repo, worktree.path);
    expect(await exists(worktree.path)).toBe(false);
  });
});
