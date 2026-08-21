import { z } from "zod";
import type { BenchmarkMode, BenchmarkVariant } from "./benchmark.ts";

export type TrialScheduleItem = {
  variant: BenchmarkVariant;
  repetition: number;
  orderIndex: number;
};

export function resolveRepetitionCount(mode: BenchmarkMode, override: number | null): number {
  if (override !== null) return z.number().int().positive().parse(override);
  return mode === "publish" ? 3 : 1;
}

export function buildTrialSchedule(repetitionCount: number, orderSeed: number): TrialScheduleItem[] {
  const count = z.number().int().positive().parse(repetitionCount);
  const seed = z.number().int().min(0).parse(orderSeed);
  return Array.from({ length: count }, (_, repetition) => {
    const autoFirst = (seed + repetition) % 2 === 0;
    const variants: BenchmarkVariant[] = autoFirst ? ["auto", "normal"] : ["normal", "auto"];
    return variants.map((variant, pairIndex) => ({
      variant,
      repetition,
      orderIndex: repetition * 2 + pairIndex,
    }));
  }).flat();
}
