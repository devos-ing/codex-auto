import { z } from "zod";
import { ParticipantMetricsSchema, type ParticipantMetrics } from "./benchmark.ts";

const UsageEventSchema = z.object({
  type: z.literal("turn.completed"),
  usage: z.object({
    input_tokens: z.number().int().min(0),
    cached_input_tokens: z.number().int().min(0),
    output_tokens: z.number().int().min(0),
    reasoning_output_tokens: z.number().int().min(0),
  }),
});

const ReconnectEventSchema = z.object({
  type: z.literal("error"),
  message: z.string(),
});

export function aggregateParticipantMetrics(
  eventPayloads: string[],
  invocationCount: number,
  executionMs: number,
): ParticipantMetrics {
  const totals = { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, reasoningOutputTokens: 0 };
  let reconnectCount = 0;
  for (const payload of eventPayloads) {
    const parsed = JSON.parse(payload);
    const usage = UsageEventSchema.safeParse(parsed);
    if (usage.success) {
      totals.inputTokens += usage.data.usage.input_tokens;
      totals.cachedInputTokens += usage.data.usage.cached_input_tokens;
      totals.outputTokens += usage.data.usage.output_tokens;
      totals.reasoningOutputTokens += usage.data.usage.reasoning_output_tokens;
    }
    const reconnect = ReconnectEventSchema.safeParse(parsed);
    if (reconnect.success && reconnect.data.message.startsWith("Reconnecting...")) reconnectCount += 1;
  }
  return ParticipantMetricsSchema.parse({
    tokens: { ...totals, uncachedInputTokens: totals.inputTokens - totals.cachedInputTokens },
    invocationCount,
    reconnectCount,
    executionMs,
  });
}

export function countCompletedInvocations(eventPayloads: string[]): number {
  return eventPayloads.reduce(
    (count, payload) => count + (UsageEventSchema.safeParse(JSON.parse(payload)).success ? 1 : 0),
    0,
  );
}

export function aggregateInterruptedMetrics(eventPayloads: string[], executionMs: number): ParticipantMetrics {
  return aggregateParticipantMetrics(eventPayloads, countCompletedInvocations(eventPayloads), executionMs);
}

export function median(values: number[]): number {
  if (values.length === 0) return 0;
  const ordered = [...values].sort((left, right) => left - right);
  const middle = Math.floor(ordered.length / 2);
  return ordered.length % 2 === 0 ? (ordered[middle - 1]! + ordered[middle]!) / 2 : ordered[middle]!;
}
