import { describe, expect, it, vi } from 'vitest';
import type { AuditSink } from '../audit/sink';
import type { JevClient } from '../jev/types';
import { converseFixture } from '../testing/converse/app';
import { ACCOUNT_JOURNEYS_YAML } from '../testing/converse/journeys';
import { converseTestCall } from '../testing/converseCall';
import { agentBusinessProblems } from './business/load';
import type { AgentBusiness } from './business/schema';
import { fakeModel } from './model/fake';
import type { ModelEvent } from './model/types';
import { policyOf } from './policy';
import { askRecall, fillReturning, RECALL_TIMEOUT_MS, type CallerRecall, type CallerRecallFn, type RecallQuery } from './recall';
import { newConverseState, type ConverseState } from './state';
import type { ConverseTraceRecord } from './trace';
import { converseTurn, type ConverseDeps } from './turn';

/**
 * A returning caller (docs/designs/2026-12-08-returning-callers.md): the app's recall asked once on the start turn, before
 * the greeting, where the call has a number; its values filling a returning greeting said word for word, and its about
 * kept on the call and told to the model on every request; nothing known, a failure or a late recall leaving the call as
 * it would have been.
 */

const GREETING = 'Example Menders, how can I help?';
const AFTER = 'Example Menders is closed right now. Tell us what you need.';
const RETURNING = 'Hi {first}, are you calling about your {item}, or is this something new?';
const RETURNING_AFTER = 'Hi {first}, we are closed, but tell us about your {item}.';
const OPEN = '  open:\n    weekly: { mon-fri: ["08:00-17:00"] }\n';
const NOW = new Date('2026-11-11T15:00:00Z'); // a Wednesday, 10 a.m. in the business's zone
const NIGHT = new Date('2026-11-12T04:00:00Z'); // Wednesday, 11 p.m. in the business's zone
const NUMBER = '+15555550142';
const ABOUT = 'Pat called on Monday about a lamp that flickers; a visit was booked for Friday.';

const BUSINESS = `business:
  name: Example Menders
  about: We mend small household items at our counter.
  hours: Weekdays, 8 to 5.
  timezone: America/New_York
priceCaveat:
  en: The final price is confirmed once the item has been seen.
persona:
  style: Calm and brief.
lines:
  greeting: { en: "${GREETING}" }
  closing: { en: "Thanks for calling. Goodbye." }
  recovery: { en: "Sorry, could you say that again?" }
  handoff: { en: "Let me get a person to call you back." }
model:
  default: anthropic:claude-haiku-5-5
actions:
  availability:
    about: List the free windows on a day.
    kind: lookup
    params:
      day: { type: date, about: The day. }
  book:
    about: Book a visit into a free window.
    kind: change
    params:
      slot: { type: slot, from: availability, about: A window the lookup returned. }
    readBack:
      en: "A visit {slot}. Is that right?"
  leave_note:
    about: Leave a note for the counter.
    kind: change
    params:
      note: { type: text, about: The note. }
    readBack:
      en: "A note saying {note}. Is that right?"
`;

const withLines = (more: string) => (t: string): string => t.replace('lines:\n', `lines:\n${more}`);
const withOpen = (t: string): string => t.replace('  timezone: America/New_York\n', `  timezone: America/New_York\n${OPEN}`);
const returning = withLines(`  greetingReturning: { en: "${RETURNING}" }\n`);

function business(edit: (t: string) => string = (t) => t): AgentBusiness {
  const { value, problems } = agentBusinessProblems(edit(BUSINESS));
  if (!value) throw new Error(problems.map((p) => `${p.path} ${p.message}`).join('\n'));
  return value;
}

const PAT: CallerRecall = { values: { first: 'Pat', item: 'lamp' }, about: ABOUT };

const noJev: JevClient = {
  async ask() {
    throw new Error('the decision model is not asked in these tests');
  },
};

function harness(o: { edit?: (t: string) => string; recall?: CallerRecallFn; recallTimeoutMs?: number; now?: Date; turns?: ModelEvent[][] } = {}) {
  const b = business(o.edit);
  const model = fakeModel(o.turns ?? []);
  const traces: ConverseTraceRecord[] = [];
  const logged: string[] = [];
  const said: string[] = [];
  const audit: AuditSink = { append: (callId, channel, d) => ({ ...d, seq: 1, at: NOW.toISOString(), callId, channel, prevHash: '', hash: '' }) };
  const deps: ConverseDeps = {
    business: b,
    model,
    jev: noJev,
    policy: policyOf(b),
    audit,
    tools: { availability: async () => [], book: async () => 'booked', leave_note: async () => 'left' },
    texts: null,
    now: () => o.now ?? NOW,
    trace: (r) => void traces.push(r),
    jevTimeoutMs: 1000,
    env: (name) => (name === 'RECALL_DAYS' ? '30' : undefined),
    log: (line) => void logged.push(line),
    ...(o.recall !== undefined ? { recall: o.recall } : {}),
    ...(o.recallTimeoutMs !== undefined ? { recallTimeoutMs: o.recallTimeoutMs } : {}),
  };
  const out = { say: (t: string) => void said.push(t), end: () => {} };
  return { deps, model, traces, logged, said, run: (s: ConverseState, input: Parameters<typeof converseTurn>[1]) => converseTurn(s, input, deps, out) };
}

const call = (o: { account?: string | null; channel?: 'voice' | 'chat'; number?: string | null } = {}): ConverseState =>
  newConverseState({ appId: 'menders', callId: 'call-1', channel: o.channel ?? 'voice', ...(o.number === null ? {} : { callerNumber: o.number ?? NUMBER }), account: o.account ?? null });

describe('a returning caller: the greeting', () => {
  it('fills the returning greeting from the recall, keeps the about on the call, tells the model it, and marks the start turn', async () => {
    const asked: RecallQuery[] = [];
    const h = harness({ edit: returning, recall: async (q) => (asked.push(q), PAT), turns: [[{ type: 'text', delta: 'Sure, the lamp.' }, { type: 'done', stop: 'end', usage: { inputTokens: 1, outputTokens: 1 } }]] });
    let s = await h.run(call(), { kind: 'start' });
    expect(h.said).toEqual(['Hi Pat, are you calling about your lamp, or is this something new?']);
    expect(s.messages).toEqual([{ role: 'assistant', content: [{ type: 'text', text: 'Hi Pat, are you calling about your lamp, or is this something new?' }] }]);
    expect(s.caller.recalled).toBe(ABOUT);
    expect(asked).toHaveLength(1);
    // The call's own id, as an action's ctx.callId and the trace's sessionId, so the app can tie the call to its records.
    expect(asked[0]).toMatchObject({ number: NUMBER, channel: 'voice', now: NOW, callId: 'call-1' });
    expect(asked[0]!.env('RECALL_DAYS')).toBe('30');
    expect(h.traces[0]).toMatchObject({ turnIndex: 0, recalled: true });
    expect(JSON.stringify(h.traces[0])).not.toContain('lamp that flickers');
    expect(Object.hasOwn(h.traces[0]!, 'recallFailed')).toBe(false);
    s = await h.run(s, { kind: 'text', text: 'Yes, the lamp.' });
    const system = h.model.requests[0]!.system;
    expect(system).toContain(ABOUT);
    expect(system).toContain('These records recognise a phone, not a person');
    // Asked once: on the start turn only.
    expect(asked).toHaveLength(1);
    expect(Object.hasOwn(h.traces[1]!, 'recalled')).toBe(false);
  });

  it('says the greeting where nothing is known, the recall throws, or it is not in within its time', async () => {
    for (const recall of [async () => null, async () => Promise.reject(new Error('records down')), () => new Promise<CallerRecall | null>(() => {})] as CallerRecallFn[]) {
      const h = harness({ edit: returning, recall, recallTimeoutMs: 20 });
      const s = await h.run(call(), { kind: 'start' });
      expect(h.said).toEqual([GREETING]);
      expect(s.caller.recalled).toBeUndefined();
      expect(Object.hasOwn(h.traces[0]!, 'recalled')).toBe(false);
    }
  });

  it('a recall that never resolves: the greeting comes within its time, logged, and the trace says it was late', async () => {
    vi.useFakeTimers();
    try {
      const h = harness({ edit: returning, recall: () => new Promise(() => {}) });
      const started = h.run(call(), { kind: 'start' });
      await vi.advanceTimersByTimeAsync(RECALL_TIMEOUT_MS - 1);
      expect(h.said).toEqual([]);
      await vi.advanceTimersByTimeAsync(1);
      await started;
      expect(h.said).toEqual([GREETING]);
      expect(h.traces[0]).toMatchObject({ recallFailed: 'timeout' });
      expect(h.logged).toEqual([`call-1: the app's recall was not in within ${RECALL_TIMEOUT_MS} ms; going on without it`]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a recall that throws is logged with its error, and the trace says it failed', async () => {
    const h = harness({ edit: returning, recall: () => { throw new Error('records down'); } });
    await h.run(call(), { kind: 'start' });
    expect(h.said).toEqual([GREETING]);
    expect(h.traces[0]).toMatchObject({ recallFailed: 'error' });
    expect(h.logged).toEqual(["call-1: the app's recall failed: records down; going on without it"]);
  });

  it('a placeholder with no value of one line: the greeting, and the about still reaches the model', async () => {
    const cases: Record<string, string>[] = [{ first: 'Pat' }, { first: 'Pat', item: '   ' }, { first: 'Pat', item: 'lamp\nand kettle' }];
    for (const values of cases) {
      const h = harness({ edit: returning, recall: async () => ({ values, about: ABOUT }) });
      const s = await h.run(call(), { kind: 'start' });
      expect(h.said).toEqual([GREETING]);
      expect(s.caller.recalled).toBe(ABOUT);
      expect(h.traces[0]).toMatchObject({ recalled: true });
    }
  });

  it('each value is said trimmed', async () => {
    const h = harness({ edit: returning, recall: async () => ({ values: { first: '  Pat ', item: 'lamp ' }, about: '' }) });
    const s = await h.run(call(), { kind: 'start' });
    expect(h.said).toEqual(['Hi Pat, are you calling about your lamp, or is this something new?']);
    // An empty about is nothing to tell the model.
    expect(s.caller.recalled).toBeUndefined();
  });

  it('with no returning greeting: the greeting, and the about still kept', async () => {
    const h = harness({ recall: async () => PAT });
    const s = await h.run(call(), { kind: 'start' });
    expect(h.said).toEqual([GREETING]);
    expect(s.caller.recalled).toBe(ABOUT);
  });

  it('closed with only greetingReturning: the after-hours greeting, never the open returning one', async () => {
    const h = harness({ edit: (t) => returning(withLines(`  greetingAfterHours: { en: "${AFTER}" }\n`)(withOpen(t))), recall: async () => PAT, now: NIGHT });
    await h.run(call(), { kind: 'start' });
    expect(h.said).toEqual([AFTER]);
  });

  it('closed with no after-hours greeting at all and only greetingReturning: the greeting', async () => {
    const h = harness({ edit: (t) => returning(withOpen(t)), recall: async () => PAT, now: NIGHT });
    await h.run(call(), { kind: 'start' });
    expect(h.said).toEqual([GREETING]);
  });

  it('closed with greetingReturningAfterHours: that, filled; open: greetingReturning', async () => {
    const edit = (t: string): string => withLines(`  greetingAfterHours: { en: "${AFTER}" }\n  greetingReturningAfterHours: { en: "${RETURNING_AFTER}" }\n`)(returning(withOpen(t)));
    const night = harness({ edit, recall: async () => PAT, now: NIGHT });
    await night.run(call(), { kind: 'start' });
    expect(night.said).toEqual(['Hi Pat, we are closed, but tell us about your lamp.']);
    const day = harness({ edit, recall: async () => PAT });
    await day.run(call(), { kind: 'start' });
    expect(day.said).toEqual(['Hi Pat, are you calling about your lamp, or is this something new?']);
  });

  it('a journey that starts the call keeps its own greeting over the returning one while open', async () => {
    const OWN = 'Example Menders. Which day would you like a visit for the account?';
    const UNCLEAR = '  unclear: { en: "Sorry, I can\'t follow that. Please call back any time." }\n';
    const journeys = ACCOUNT_JOURNEYS_YAML.replace('    start: { account: recognised }\n', `    start: { account: recognised }\n    greeting: { en: "${OWN}" }\n`);
    const h = harness({ edit: (t) => `${withLines(UNCLEAR)(returning(t))}${journeys}`, recall: async () => PAT });
    const s = await h.run(call({ account: 'Example Account' }), { kind: 'start' });
    expect(h.said).toEqual([OWN]);
    expect(s.caller.recalled).toBe(ABOUT);
    // A caller with no account starts at the root: the returning greeting.
    const root = harness({ edit: (t) => `${withLines(UNCLEAR)(returning(t))}${journeys}`, recall: async () => PAT });
    await root.run(call(), { kind: 'start' });
    expect(root.said).toEqual(['Hi Pat, are you calling about your lamp, or is this something new?']);
  });

  it('a call or chat with no number: the recall is never asked', async () => {
    const recall = vi.fn(async () => PAT);
    for (const s of [call({ channel: 'chat', number: null }), call({ number: null })]) {
      const h = harness({ edit: returning, recall });
      await h.run(s, { kind: 'start' });
      expect(h.said).toEqual([GREETING]);
    }
    expect(recall).not.toHaveBeenCalled();
  });

  it('a chat with a number is asked, on the chat', async () => {
    const asked: RecallQuery[] = [];
    const h = harness({ edit: returning, recall: async (q) => (asked.push(q), PAT) });
    await h.run(call({ channel: 'chat' }), { kind: 'start' });
    expect(asked.map((q) => q.channel)).toEqual(['chat']);
    expect(h.said).toEqual(['Hi Pat, are you calling about your lamp, or is this something new?']);
  });

  it('a state saved before the recall (no recalled) resumes as before: nothing told of a record', async () => {
    const h = harness({ edit: returning, recall: async () => PAT, turns: [[{ type: 'text', delta: 'Sure.' }, { type: 'done', stop: 'end', usage: { inputTokens: 1, outputTokens: 1 } }]] });
    const saved = call();
    saved.messages.push({ role: 'assistant', content: [{ type: 'text', text: GREETING }] });
    saved.turnIndex = 1;
    await h.run(saved, { kind: 'text', text: 'hi' });
    expect(h.model.requests[0]!.system).not.toContain('records of the number');
  });
});

describe('a returning caller: the recall\'s shape and the greeting\'s fill', () => {
  const q: RecallQuery = { number: NUMBER, callId: 'call-1', channel: 'voice', now: NOW, env: () => undefined };
  it('takes only string values and a string about; anything else returned is nothing known', async () => {
    const odd = (async () => ({ values: { first: 'Pat', count: 3 }, about: 7 })) as unknown as CallerRecallFn;
    expect(await askRecall(odd, q, 50)).toEqual({ recall: { values: { first: 'Pat' }, about: '' } });
    expect(await askRecall((async () => 'Pat') as unknown as CallerRecallFn, q, 50)).toEqual({ recall: null });
  });
  it('fills every placeholder, or none', () => {
    expect(fillReturning('Hi {first}.', { first: 'Pat' })).toBe('Hi Pat.');
    expect(fillReturning('Hi {first}, your {item}.', { first: 'Pat' })).toBeNull();
    expect(fillReturning('Welcome back.', {})).toBe('Welcome back.');
  });
});

describe('a returning caller: agent.yaml', () => {
  const problems = (edit: (t: string) => string) => agentBusinessProblems(edit(BUSINESS)).problems;
  it('refuses greetingReturningAfterHours without business.open', () => {
    const p = problems(withLines(`  greetingReturningAfterHours: { en: "${RETURNING_AFTER}" }\n`));
    expect(p.map((x) => x.path)).toContain('lines.greetingReturningAfterHours');
    expect(problems((t) => withLines(`  greetingReturningAfterHours: { en: "${RETURNING_AFTER}" }\n`)(withOpen(t)))).toEqual([]);
  });
  it('refuses a placeholder that is not a lowercase name, on a call and in the chat', () => {
    const p = problems(withLines('  greetingReturning: { en: "Hi {Bad name}.", chat: { en: "Hi {First}." } }\n'));
    expect(p.map((x) => x.path)).toEqual(['lines.greetingReturning.en', 'lines.greetingReturning.chat.en']);
    expect(p[0]!.message).toBe('the placeholder {Bad name} is not a lowercase name');
    expect(problems(withLines('  greetingReturning: { en: "Hi {first}, about your {lastRequest2}?" }\n'))).toEqual([]);
  });
});

describe('a returning caller: the app\'s recall reaches the turn', () => {
  it('the test call passes the app\'s recall, with its settings, where the call has a number', async () => {
    const { app } = converseFixture();
    const asked: RecallQuery[] = [];
    const recalled = { ...app, recall: async (q: RecallQuery) => (asked.push(q), PAT) };
    const t = converseTestCall(recalled, { model: fakeModel([]), jev: noJev, callerNumber: NUMBER, env: { RECALL_DAYS: '30' } });
    await t.start();
    expect(asked).toHaveLength(1);
    expect(asked[0]!.env('RECALL_DAYS')).toBe('30');
    expect(t.state.caller.recalled).toBe(ABOUT);
    expect(t.traces[0]).toMatchObject({ recalled: true });
  });
});
