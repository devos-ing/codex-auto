import { describe, expect, test } from "bun:test";
import { SystemBenchmarkEnvironment } from "../../src/infrastructure/system/system-benchmark-environment.ts";

describe("SystemBenchmarkEnvironment", () => {
  test("records trimmed immutable controller and Codex versions", async () => {
    const calls: string[] = [];
    const probe = new SystemBenchmarkEnvironment({
      controllerRoot: "/controller",
      run: async (args) => {
        calls.push(args.join(" "));
        return args[0] === "codex" ? "codex 1.2\n" : "abc123\n";
      },
      readPackage: async () => '{"version":"0.1.0"}',
    });
    await expect(probe.probe()).resolves.toEqual({
      controllerVersion: "0.1.0",
      controllerCommit: "abc123",
      codexVersion: "codex 1.2",
    });
    expect(calls).toEqual(["codex --version", "git -C /controller rev-parse HEAD"]);
  });
});
