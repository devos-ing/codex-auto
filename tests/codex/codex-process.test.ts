import { describe, expect, test } from "bun:test";
import {
  buildCodexArgs,
  emitEventsAndAssertSuccess,
  parseJsonlEvents,
} from "../../src/infrastructure/codex/codex-process.ts";

describe("Codex process protocol", () => {
  test("builds an argument-safe JSONL exec command", () => {
    const args = buildCodexArgs({
      model: "gpt-5.6-terra",
      effort: "high",
      sandbox: "workspace-write",
      cwd: "/workspace/product with spaces",
      outputSchemaPath: "/tmp/schema.json",
      outputPath: "/tmp/output.json",
    });

    expect(args).toEqual([
      "codex",
      "exec",
      "--json",
      "--model",
      "gpt-5.6-terra",
      "--config",
      'model_reasoning_effort="high"',
      "--sandbox",
      "workspace-write",
      "--cd",
      "/workspace/product with spaces",
      "--output-schema",
      "/tmp/schema.json",
      "--output-last-message",
      "/tmp/output.json",
      "-",
    ]);
  });

  test("omits structured output flags for a normal direct run", () => {
    const args = buildCodexArgs({
      model: "gpt-5.6-terra",
      effort: "high",
      sandbox: "workspace-write",
      cwd: "/workspace/product",
      outputSchemaPath: null,
      outputPath: "/tmp/output.txt",
    });
    expect(args).not.toContain("--output-schema");
    expect(args).toContain("--output-last-message");
  });

  test("validates each JSONL event with Zod", () => {
    expect(parseJsonlEvents('{"type":"thread.started","thread_id":"abc"}\n{"type":"turn.completed"}\n')).toEqual([
      { type: "thread.started", thread_id: "abc" },
      { type: "turn.completed" },
    ]);
    expect(() => parseJsonlEvents('{"message":"missing type"}\n')).toThrow();
  });

  test("emits parsed events before a caller evaluates process failure", () => {
    const emitted: string[] = [];

    expect(() =>
      emitEventsAndAssertSuccess(1, '{"type":"thread.started"}\n{"type":"turn.failed"}\n', "process failed", (event) =>
        emitted.push(event.type),
      ),
    ).toThrow("Codex exited with 1");

    expect(emitted).toEqual(["thread.started", "turn.failed"]);
  });
});
