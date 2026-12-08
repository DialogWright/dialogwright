import { describe, expect, it } from 'vitest';
import { fakeModel } from './fake';
import { collect } from './testStream';

describe('fakeModel', () => {
  it('answers each request with the next turn and keeps the requests', async () => {
    const m = fakeModel([[{ type: 'text', delta: 'a' }]]);
    const r = { system: 's', messages: [], tools: [], maxTokens: 1 };
    expect(await collect(m.stream(r, new AbortController().signal))).toEqual([{ type: 'text', delta: 'a' }]);
    expect(await collect(m.stream(r, new AbortController().signal))).toMatchObject([{ type: 'error' }]);
    expect(m.requests).toHaveLength(2);
  });

  it('scripts a slow answer and one that never begins, each ended by its request\'s abort, and keeps each request\'s signal', async () => {
    const m = fakeModel([{ events: [{ type: 'text', delta: 'late' }], afterMs: 30 }, { events: [], stall: true }, { events: [{ type: 'text', delta: 'never' }], afterMs: 10_000 }]);
    const r = { system: 's', messages: [], tools: [], maxTokens: 1 };
    const started = Date.now();
    expect(await collect(m.stream(r, new AbortController().signal))).toEqual([{ type: 'text', delta: 'late' }]);
    expect(Date.now() - started).toBeGreaterThanOrEqual(25);
    for (let i = 0; i < 2; i++) {
      const ac = new AbortController();
      setTimeout(() => ac.abort(), 20);
      expect(await collect(m.stream(r, ac.signal))).toEqual([]);
    }
    expect(m.signals.map((s) => s.aborted)).toEqual([false, true, true]);
  });
});
