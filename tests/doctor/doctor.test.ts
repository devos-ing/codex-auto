import { describe, expect, test } from "bun:test";
import { runDoctor, type DoctorProbe } from "../../src/features/doctor/doctor.ts";

describe("doctor", () => {
  test("reports prerequisite installation before repository initialization", async () => {
    const probe: DoctorProbe = {
      commandExists: async (command) => command === "bun" || command === "codex",
      pathExists: async (path) => path.endsWith("/skills/tdd/SKILL.md"),
      listDirectories: async () => ["/benchmarks/worktrees/auto-0"],
    };

    const report = await runDoctor({
      repoPath: "/workspace/product",
      skillsRoot: "/users/me/.agents/skills",
      benchmarkWorktreeRoot: "/benchmarks/worktrees",
      probe,
    });

    expect(report.ok).toBe(false);
    expect(report.checks.find((check) => check.name === "codegraph")).toMatchObject({
      status: "missing",
      action: "npm install --global @colbymchenry/codegraph",
    });
    expect(report.checks.find((check) => check.name === "codegraph-index")).toMatchObject({
      status: "missing",
      action: 'codegraph init -i "/workspace/product"',
    });
    expect(report.checks.find((check) => check.name === "matt-pocock-skills")?.action).toContain(
      "skills@latest add mattpocock/skills",
    );
  });

  test("warns about abandoned benchmark worktrees without failing doctor", async () => {
    const probe: DoctorProbe = { commandExists: async () => true, pathExists: async () => true, listDirectories: async () => ["/benchmarks/worktrees/trial-1"] };
    const report = await runDoctor({ repoPath: "/repo", skillsRoot: "/skills", benchmarkWorktreeRoot: "/benchmarks/worktrees", probe });
    expect(report.ok).toBe(true);
    expect(report.checks.find((check) => check.name === "benchmark-worktrees")).toMatchObject({ status: "warning", detail: "Abandoned worktrees: /benchmarks/worktrees/trial-1" });
  });
});
