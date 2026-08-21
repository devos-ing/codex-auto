import { describe, expect, test } from "bun:test";
import { SystemVerifier } from "../../src/infrastructure/system/system-verifier.ts";

describe("SystemVerifier", () => {
  test("runs all acceptance commands and bounds persisted output", async () => {
    const verifier = new SystemVerifier();
    const result = await verifier.verify(process.cwd(), ["print -n first", "false", "yes x | head -c 70000"]);
    expect(result.passed).toBe(false);
    expect(result.commands.map((item) => item.exitCode)).toEqual([0, 1, 0]);
    expect(result.commands[2]?.truncated).toBe(true);
    expect(result.commands[2]?.stdout.length).toBe(65_536);
  });
});
