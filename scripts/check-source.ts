import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

const roots = ["src", "tests", "scripts"];
const blockedTokens = ["a" + "ny", "un" + "known"];
const blockedPattern = new RegExp(`\\b(${blockedTokens.join("|")})\\b`);
const failures: string[] = [];

async function scan(directory: string): Promise<void> {
  const entries = await readdir(directory, { withFileTypes: true });
  for (const entry of entries) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      await scan(path);
    } else if (entry.isFile() && entry.name.endsWith(".ts")) {
      const lines = (await readFile(path, "utf8")).split("\n");
      lines.forEach((line, index) => {
        if (blockedPattern.test(line)) failures.push(`${path}:${index + 1}`);
      });
    }
  }
}

for (const root of roots) await scan(root);

if (failures.length > 0) {
  console.error(`Blocked top types found at:\n${failures.join("\n")}`);
  process.exitCode = 1;
} else {
  console.log("Source type policy passed.");
}
