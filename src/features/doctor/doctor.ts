import { join } from "node:path";
import { z } from "zod";

export const DoctorCheckSchema = z
  .object({
    name: z.string().min(1),
    status: z.enum(["ok", "warning", "missing"]),
    detail: z.string().min(1),
    action: z.string().nullable(),
  })
  .strict();

export const DoctorReportSchema = z
  .object({
    ok: z.boolean(),
    checks: z.array(DoctorCheckSchema),
  })
  .strict();

export type DoctorCheck = z.infer<typeof DoctorCheckSchema>;
export type DoctorReport = z.infer<typeof DoctorReportSchema>;

export type DoctorProbe = {
  commandExists(command: string): Promise<boolean>;
  pathExists(path: string): Promise<boolean>;
  listDirectories(path: string): Promise<string[]>;
};

const requiredSkills = ["grilling", "founding-engineer", "cto", "to-spec", "tdd", "code-review"];

type DoctorInput = {
  repoPath: string;
  skillsRoot: string;
  probe: DoctorProbe;
  benchmarkWorktreeRoot: string;
};

function check(name: string, present: boolean, detail: string, action: string): DoctorCheck {
  return DoctorCheckSchema.parse({
    name,
    status: present ? "ok" : "missing",
    detail,
    action: present ? null : action,
  });
}

export async function runDoctor(input: DoctorInput): Promise<DoctorReport> {
  const probe = input.probe;
  const [bunPresent, codexPresent, codegraphPresent, indexPresent, skillChecks, abandoned] = await Promise.all([
    probe.commandExists("bun"),
    probe.commandExists("codex"),
    probe.commandExists("codegraph"),
    probe.pathExists(join(input.repoPath, ".codegraph")),
    Promise.all(requiredSkills.map((skill) => probe.pathExists(join(input.skillsRoot, skill, "SKILL.md")))),
    probe.listDirectories(input.benchmarkWorktreeRoot),
  ]);
  const skillsPresent = skillChecks.every(Boolean);
  const checks = [
    check("bun", bunPresent, "Bun runtime", "curl -fsSL https://bun.com/install | bash"),
    check("codex", codexPresent, "OpenAI Codex CLI", "curl -fsSL https://chatgpt.com/codex/install.sh | sh"),
    check(
      "codegraph",
      codegraphPresent,
      "CodeGraph CLI",
      "curl -fsSL https://raw.githubusercontent.com/colbymchenry/codegraph/main/install.sh | sh",
    ),
    check("codegraph-index", indexPresent, "Repository CodeGraph index", `codegraph init "${input.repoPath}"`),
    check(
      "matt-pocock-skills",
      skillsPresent,
      `Required skills: ${requiredSkills.join(", ")}`,
      "bunx skills@latest add mattpocock/skills --skill '*' --agent codex --global --yes",
    ),
    DoctorCheckSchema.parse({
      name: "benchmark-worktrees",
      status: abandoned.length === 0 ? "ok" : "warning",
      detail:
        abandoned.length === 0 ? "No abandoned benchmark worktrees." : `Abandoned worktrees: ${abandoned.join(", ")}`,
      action:
        abandoned.length === 0
          ? null
          : "Inspect and remove only the listed paths after confirming no benchmark is active.",
    }),
  ];
  return DoctorReportSchema.parse({ ok: checks.every((item) => item.status !== "missing"), checks });
}
