import { describe, expect, test } from "bun:test";
import { aggregateParticipantMetrics, median } from "../../src/features/benchmark/metrics.ts";

describe("benchmark metrics", () => {
  test("sums usage across every Auto stage", () => {
    const metrics = aggregateParticipantMetrics(
      [
        JSON.stringify({
          type: "turn.completed",
          usage: { input_tokens: 100, cached_input_tokens: 40, output_tokens: 10, reasoning_output_tokens: 3 },
        }),
        JSON.stringify({ type: "error", message: "Reconnecting... 2/5" }),
        JSON.stringify({
          type: "turn.completed",
          usage: { input_tokens: 80, cached_input_tokens: 20, output_tokens: 5, reasoning_output_tokens: 2 },
        }),
      ],
      2,
      1500,
    );
    expect(metrics).toEqual({
      tokens: {
        inputTokens: 180,
        cachedInputTokens: 60,
        uncachedInputTokens: 120,
        outputTokens: 15,
        reasoningOutputTokens: 5,
      },
      invocationCount: 2,
      reconnectCount: 1,
      executionMs: 1500,
    });
  });

  test("calculates medians without mutating input", () => {
    const values = [9, 1, 5, 3];
    expect(median(values)).toBe(4);
    expect(values).toEqual([9, 1, 5, 3]);
  });

  test("rejects malformed persisted event JSON", () => {
    expect(() => aggregateParticipantMetrics(["not-json"], 0, 0)).toThrow();
  });
});
