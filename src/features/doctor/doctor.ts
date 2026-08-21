import { join } from "node:path";
import { z } from "zod";

export const DoctorCheckSchema = z.object({
  name: z.string().min(1),
  status: z.enum(["ok", "missing"]),
  detail: z.string().min(1),
  action: z.string().nullable(),
});

export const DoctorReportSchema = z.object({
  ok: z.boolean(),
  checks: z.array(DoctorCheckSchema),
});

export type DoctorCheck = z.infer<typeof DoctorCheckSchema>;
export type DoctorReport = z.infer<typeof DoctorReportSchema>;

export type DoctorProbe = {
  commandExists(command: string): Promise<boolean>;
  pathExists(path: string): Promise<boolean>;
};

const requiredSkills = ["grilling", "founding-engineer", "cto", "to-spec", "tdd", "code-review"];

type DoctorInput = {
  repoPath: string;
  skillsRoot: string;
  probe: DoctorProbe;
};

function check(
  name: string,
  present: boolean,
  detail: string,
  action: string,
): DoctorCheck {
  return DoctorCheckSchema.parse({
    name,
    status: present ? "ok" : "missing",
    detail,
    action: present ? null : action,
  });
}

export async function runDoctor(input: DoctorInput): Promise<DoctorReport> {
  const probe = input.probe;
  const [bunPresent, codexPresent, codegraphPresent, indexPresent, skillChecks] =
    await Promise.all([
      probe.commandExists("bun"),
      probe.commandExists("codex"),
      probe.commandExists("codegraph"),
      probe.pathExists(join(input.repoPath, ".codegraph")),
      Promise.all(
        requiredSkills.map((skill) => probe.pathExists(join(input.skillsRoot, skill, "SKILL.md"))),
      ),
    ]);
  const skillsPresent = skillChecks.every(Boolean);
  const checks = [
    check("bun", bunPresent, "Bun runtime", "curl -fsSL https://bun.sh/install | bash"),
    check("codex", codexPresent, "OpenAI Codex CLI", "npm install --global @openai/codex"),
    check(
      "codegraph",
      codegraphPresent,
      "CodeGraph CLI",
      "npm install --global @colbymchenry/codegraph",
    ),
    check(
      "codegraph-index",
      indexPresent,
      "Repository CodeGraph index",
      `codegraph init -i "${input.repoPath}"`,
    ),
    check(
      "matt-pocock-skills",
      skillsPresent,
      `Required skills: ${requiredSkills.join(", ")}`,
      "npx --yes skills@latest add mattpocock/skills --yes --global",
    ),
  ];
  return DoctorReportSchema.parse({ ok: checks.every((item) => item.status === "ok"), checks });
}
