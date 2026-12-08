import type { ConverseModel, ModelEvent, ModelRequest } from './types';

/**
 * A scripted answer that takes its time: `afterMs` before its first event (its events then as they are), or `stall`,
 * never beginning at all; either ends, with nothing more, the moment its request is aborted.
 */
export interface FakeSlowTurn {
  events: ModelEvent[];
  afterMs?: number;
  stall?: true;
}

export type FakeTurn = ModelEvent[] | FakeSlowTurn;

/** Waits `ms` (forever where undefined), or until `signal` is aborted; true where it was. */
function waitOrAbort(signal: AbortSignal, ms?: number): Promise<boolean> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve(true);
    const timer = ms === undefined ? undefined : setTimeout(() => {
      signal.removeEventListener('abort', aborted);
      resolve(false);
    }, ms);
    const aborted = (): void => {
      clearTimeout(timer);
      resolve(true);
    };
    signal.addEventListener('abort', aborted, { once: true });
  });
}

/**
 * A model that answers each request with the next scripted turn of events; for tests (never a real call). `requests` keeps
 * what it was asked, and `signals` each request's abort signal, in the order asked. A turn may be slow (FakeSlowTurn).
 */
export function fakeModel(turns: FakeTurn[]): ConverseModel & { requests: ModelRequest[]; signals: AbortSignal[] } {
  const requests: ModelRequest[] = [];
  const signals: AbortSignal[] = [];
  let next = 0;
  return {
    id: 'fake',
    requests,
    signals,
    async *stream(req, signal): AsyncIterable<ModelEvent> {
      requests.push(structuredClone(req));
      signals.push(signal);
      const turn = turns[next++];
      if (turn === undefined) {
        yield { type: 'error', kind: 'http', detail: 'the fake model has no more scripted turns' };
        return;
      }
      if (Array.isArray(turn)) {
        yield* turn;
        return;
      }
      if (turn.stall === true) {
        await waitOrAbort(signal);
        return;
      }
      if (turn.afterMs !== undefined && (await waitOrAbort(signal, turn.afterMs))) return;
      yield* turn.events;
    },
  };
}
