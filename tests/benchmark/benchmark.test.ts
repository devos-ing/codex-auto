import { describe, expect, test } from "bun:test";
import { BenchmarkTrialSchema } from "../../src/features/benchmark/benchmark.ts";
import {
  buildTrialSchedule,
  resolveRepetitionCount,
} from "../../src/features/benchmark/schedule.ts";

describe("benchmark domain", () => {
  test("alternates Auto and Normal order across repetitions", () => {
    expect(buildTrialSchedule(2, 0)).toEqual([
      { variant: "auto", repetition: 0, orderIndex: 0 },
      { variant: "normal", repetition: 0, orderIndex: 1 },
      { variant: "normal", repetition: 1, orderIndex: 2 },
      { variant: "auto", repetition: 1, orderIndex: 3 },
    ]);
  });

  test("defaults trial and publish modes to one and three repetitions", () => {
    expect(resolveRepetitionCount("trial", null)).toBe(1);
    expect(resolveRepetitionCount("publish", null)).toBe(3);
    expect(resolveRepetitionCount("publish", 5)).toBe(5);
  });

  test("rejects a terminal trial without verification evidence", () => {
    expect(() =>
      BenchmarkTrialSchema.parse({
        id: "trial-1",
        benchmarkId: "bench-1",
        variant: "auto",
        repetition: 0,
        orderIndex: 0,
        status: "passed",
        autoRunId: "run-1",
        attempts: [],
        participantMetrics: null,
        verification: null,
        quality: null,
        evaluatorMetrics: null,
        diffPatch: "",
        error: null,
        startedAt: null,
        completedAt: null,
      }),
    ).toThrow();
  });
});
