import { ParticipantEventSchema, type ParticipantEvent } from "../features/benchmark/ports.ts";

export type RunEventSource = {
  subscribe(runId: string, listener: (event: ParticipantEvent) => void): () => void;
};

export class RunEventRelay implements RunEventSource {
  readonly #listeners = new Map<string, Set<(event: ParticipantEvent) => void>>();

  subscribe(runId: string, listener: (event: ParticipantEvent) => void): () => void {
    const listeners = this.#listeners.get(runId) ?? new Set<(event: ParticipantEvent) => void>();
    listeners.add(listener);
    this.#listeners.set(runId, listeners);
    return () => {
      listeners.delete(listener);
      if (listeners.size === 0) this.#listeners.delete(runId);
    };
  }

  publish(runId: string, event: ParticipantEvent): void {
    const value = ParticipantEventSchema.parse(event);
    for (const listener of [...(this.#listeners.get(runId) ?? [])]) listener(value);
  }
}
