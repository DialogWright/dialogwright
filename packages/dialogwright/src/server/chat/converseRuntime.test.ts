import { describe, expect, it, vi } from 'vitest';
import type { AuditSink } from '../../audit/sink';
import type { AuditDraft } from '../../audit/types';
import type { ServerMessage } from '../../channel/chat/protocol';
import { fakeModel } from '../../converse/model/fake';
import type { ModelEvent } from '../../converse/model/types';
import { newConverseState, type ConverseState } from '../../converse/state';
import type { ConverseTraceRecord } from '../../converse/trace';
import type { AnswerMap, JevClient } from '../../jev/types';
import type { ConverseApp } from '../../converse/app';
import { converseFixture } from '../../testing/converse/app';
import { BOOKING, call, CALLER, DAY, done, text } from '../../testing/converse/chat';
import type { StoredChat } from '../stores/types';
import { CONVERSE_SCHEMA, converseChatRuntime, stateOf } from './converseRuntime';
import type { ChatIo } from './runtime';

/** A converse chat's end with no turn of its own: a chat saved before a restart and never resumed; and a chat's words on the wire, turn by turn. */

function runtime() {
  const rows: { callId: string; row: AuditDraft }[] = [];
  const audit: AuditSink = {
    append(callId, channel, row) {
      rows.push({ callId, row });
      return { ...row, seq: rows.length, at: '2026-11-11T15:00:00.000Z', callId, channel, prevHash: '', hash: '' };
    },
  };
  const jev: JevClient = { ask: async () => { throw new Error('not asked'); } };
  const { app } = converseFixture();
  const rt = converseChatRuntime({
    app, model: fakeModel([]), jev, jevTimeoutMs: 1000, audit, texts: null, now: () => 0, log: () => {},
    resources: () => { throw new Error('no resources'); },
  });
  return { rt, rows };
}

const saved = (state: ConverseState): StoredChat => ({ id: state.callId, schema: CONVERSE_SCHEMA, session: state, resumeHash: 'h', createdAtMs: 0, lastActivityMs: 0, auditTail: [] });

describe('converseChatRuntime: a saved state', () => {
  it('keeps the caller\'s digits and a say line waiting where in their shape, and drops them where not (record_text_consent)', () => {
    const base = newConverseState({ appId: 'visits', callId: 'chat-9', channel: 'chat' });
    const kept = stateOf(JSON.parse(JSON.stringify({ ...base, callerDigits: ['5555550199'], consentSaid: { id: 'visits-20261207-1', text: 'Reply STOP to stop.' } })))!;
    expect(kept.callerDigits).toEqual(['5555550199']);
    expect(kept.consentSaid).toEqual({ id: 'visits-20261207-1', text: 'Reply STOP to stop.' });
    const odd = stateOf({ ...base, callerDigits: ['555 0199'], consentSaid: { id: 7 } })!;
    expect(odd.callerDigits).toBeUndefined();
    expect(odd.consentSaid).toBeUndefined();
  });

  it('loads a state saved before the recall was kept (nothing recalled), keeps one that was, and drops one that is not text', () => {
    const base = newConverseState({ appId: 'visits', callId: 'chat-2', channel: 'chat', callerNumber: '+15555550199' });
    expect(stateOf(JSON.parse(JSON.stringify(base)))!.caller).toEqual({ number: '+15555550199', account: null });
    expect(stateOf(JSON.parse(JSON.stringify({ ...base, caller: { ...base.caller, recalled: 'Called last week.' } })))!.caller.recalled).toBe('Called last week.');
    expect(stateOf({ ...base, caller: { ...base.caller, recalled: 7 } })!.caller).toEqual({ number: '+15555550199', account: null });
  });

  it('loads a state saved before the carried note was kept (no note waits), keeps one that was, and drops one that is not text', () => {
    const before = JSON.parse(JSON.stringify(newConverseState({ appId: 'visits', callId: 'chat-3', channel: 'chat' }))) as unknown;
    expect(stateOf(before)).not.toBeNull();
    expect(stateOf(before)!.carriedNote).toBeUndefined();
    const carried = { ...newConverseState({ appId: 'visits', callId: 'chat-4', channel: 'chat' }), carriedNote: '[a note]' };
    expect(stateOf(JSON.parse(JSON.stringify(carried)))!.carriedNote).toBe('[a note]');
    const odd = { ...newConverseState({ appId: 'visits', callId: 'chat-5', channel: 'chat' }), carriedNote: 7 };
    expect(stateOf(odd)!.carriedNote).toBeUndefined();
  });

  it('loads a state saved before the record of what was done was kept (none ran), keeps one that was, and drops one not in its shape', () => {
    const before = JSON.parse(JSON.stringify(newConverseState({ appId: 'visits', callId: 'chat-6', channel: 'chat' }))) as unknown;
    expect(stateOf(before)!.done).toBeUndefined();
    const done = [{ action: 'book', readBack: 'A visit. Is that right?', results: ['book: booked'] }];
    expect(stateOf(JSON.parse(JSON.stringify({ ...newConverseState({ appId: 'visits', callId: 'chat-7', channel: 'chat' }), done })))!.done).toEqual(done);
    expect(stateOf({ ...newConverseState({ appId: 'visits', callId: 'chat-8', channel: 'chat' }), done: [{ action: 'book' }] })!.done).toBeUndefined();
    expect(stateOf({ ...newConverseState({ appId: 'visits', callId: 'chat-9', channel: 'chat' }), done: 'book' })!.done).toBeUndefined();
  });

  it('keeps what a change carried where it is a list of text, and drops it where it is not', () => {
    const base = newConverseState({ appId: 'visits', callId: 'chat-1', channel: 'chat' });
    const kept = stateOf({ ...base, done: [{ action: 'book', readBack: 'r', results: ['book: ok'], carried: ['item: lamp'] }] })!;
    expect(kept.done![0]!.carried).toEqual(['item: lamp']);
    const dropped = stateOf({ ...base, done: [{ action: 'book', readBack: 'r', results: ['book: ok'], carried: 'item: lamp' }] })!;
    expect(dropped.done).toEqual([{ action: 'book', readBack: 'r', results: ['book: ok'] }]);
  });

  it('loads a state saved before the unsent change was kept (none), keeps one that was, and drops one not in its shape', () => {
    const before = JSON.parse(JSON.stringify(newConverseState({ appId: 'visits', callId: 'chat-13', channel: 'chat' }))) as unknown;
    expect(stateOf(before)!.unsent).toBeUndefined();
    const kept = { ...newConverseState({ appId: 'visits', callId: 'chat-14', channel: 'chat' }), unsent: { action: 'book' } };
    expect(stateOf(JSON.parse(JSON.stringify(kept)))!.unsent).toEqual({ action: 'book' });
    for (const odd of ['book', null, {}, { action: 7 }, { action: '' }]) {
      expect(stateOf({ ...newConverseState({ appId: 'visits', callId: 'chat-15', channel: 'chat' }), unsent: odd })!.unsent).toBeUndefined();
    }
  });

  it('loads a state saved before the heard read-back was kept (none), keeps one that was, and drops one not in its shape', () => {
    const before = JSON.parse(JSON.stringify(newConverseState({ appId: 'visits', callId: 'chat-16', channel: 'chat' }))) as unknown;
    expect(stateOf(before)!.heardReadBack).toBeUndefined();
    const heard = { action: 'book', params: { window: '2030-01-15:morning', name: 'Sam Example', phone: '' } };
    const kept = { ...newConverseState({ appId: 'visits', callId: 'chat-17', channel: 'chat' }), heardReadBack: heard };
    expect(stateOf(JSON.parse(JSON.stringify(kept)))!.heardReadBack).toEqual(heard);
    for (const odd of ['book', null, {}, { action: 'book' }, { action: '', params: {} }, { action: 7, params: {} }, { action: 'book', params: [] }, { action: 'book', params: { name: 7 } }, { action: 'book', params: null }]) {
      expect(stateOf({ ...newConverseState({ appId: 'visits', callId: 'chat-18', channel: 'chat' }), heardReadBack: odd })!.heardReadBack).toBeUndefined();
    }
  });

  it('loads a state saved before the unheard read-backs were kept (none), keeps them by action, reads a single one as one entry, and drops one not in its shape', () => {
    const before = JSON.parse(JSON.stringify(newConverseState({ appId: 'visits', callId: 'chat-19', channel: 'voice' }))) as unknown;
    expect(stateOf(before)!.unheardReadBacks).toBeUndefined();
    const record = { book: { params: { window: '2030-01-15:morning', name: 'Sam Example', phone: '' } }, note: { params: { name: 'Sam Example' }, held: true } };
    const kept = { ...newConverseState({ appId: 'visits', callId: 'chat-20', channel: 'voice' }), unheardReadBacks: record };
    expect(stateOf(JSON.parse(JSON.stringify(kept)))!.unheardReadBacks).toEqual(record);
    // The single read-back of a state saved while there was one (unheardReadBack): one entry, under its action.
    const single = stateOf({ ...newConverseState({ appId: 'visits', callId: 'chat-21', channel: 'voice' }), unheardReadBack: { action: 'book', params: { name: 'Sam Example' }, held: true } })!;
    expect(single.unheardReadBacks).toEqual({ book: { params: { name: 'Sam Example' }, held: true } });
    expect(single).not.toHaveProperty('unheardReadBack');
    for (const odd of ['book', null, [], { book: null }, { book: { params: [] } }, { book: { params: { name: 7 } } }, { book: { params: {}, held: false } }, { '': { params: {} } }]) {
      const st = stateOf({ ...newConverseState({ appId: 'visits', callId: 'chat-22', channel: 'voice' }), unheardReadBacks: odd })!;
      expect(st.unheardReadBacks).toBeUndefined();
    }
    for (const odd of [{ action: 'book' }, { action: '', params: {} }, { action: 'book', params: {}, held: 'yes' }]) {
      const st = stateOf({ ...newConverseState({ appId: 'visits', callId: 'chat-23', channel: 'voice' }), unheardReadBack: odd })!;
      expect(st.unheardReadBacks).toBeUndefined();
      expect(st).not.toHaveProperty('unheardReadBack');
    }
  });

  it('a saved state without journey loads as none', () => {
    const before = JSON.parse(JSON.stringify(newConverseState({ appId: 'visits', callId: 'chat-10', channel: 'chat' }))) as unknown;
    expect(stateOf(before)).not.toBeNull();
    expect(stateOf(before)!.journey).toBeUndefined();
    const journey = { active: 'visit', phase: 'after', paused: 'note', done: ['visit'] };
    expect(stateOf(JSON.parse(JSON.stringify({ ...newConverseState({ appId: 'visits', callId: 'chat-11', channel: 'chat' }), journey })))!.journey).toEqual(journey);
    const root = { active: null, phase: 'working', paused: null, done: [] };
    expect(stateOf(JSON.parse(JSON.stringify({ ...newConverseState({ appId: 'visits', callId: 'chat-12', channel: 'chat' }), journey: root })))!.journey).toEqual(root);
  });

  it('a journey not in its shape is dropped', () => {
    const odd: unknown[] = [
      'visit',
      null,
      { active: 'visit', phase: 'working', paused: null },
      { active: 7, phase: 'working', paused: null, done: [] },
      { active: 'visit', phase: 'finished', paused: null, done: [] },
      { active: 'visit', phase: 'working', paused: 3, done: [] },
      { active: 'visit', phase: 'working', paused: null, done: [1] },
      { active: 'visit', phase: 'working', done: [] },
    ];
    odd.forEach((journey, i) => {
      const s = stateOf({ ...newConverseState({ appId: 'visits', callId: `chat-odd-${i}`, channel: 'chat' }), journey });
      expect(s, `case ${i}`).not.toBeNull();
      expect(s!.journey, `case ${i}`).toBeUndefined();
    });
  });

  it('the unclear count is kept when a count of turns, and removed (as none) when it is not', () => {
    const at = (unclear: unknown) => stateOf({ ...newConverseState({ appId: 'visits', callId: 'chat-unclear', channel: 'chat' }), journey: { active: 'visit', phase: 'working', paused: null, done: [], unclear } })!.journey;
    expect(at(2)).toMatchObject({ unclear: 2 });
    for (const bad of ['2', null, -1, 1.5, 0, {}]) expect(Object.hasOwn(at(bad)!, 'unclear'), String(bad)).toBe(false);
    expect(at(undefined)).toEqual({ active: 'visit', phase: 'working', paused: null, done: [] });
  });
});

describe('converseChatRuntime: a chat abandoned', () => {
  it('with a read-back waiting for its answer records that it was dropped, as a caller leaving does, then the end', () => {
    const { rt, rows } = runtime();
    const state = { ...newConverseState({ appId: 'visits', callId: 'chat-1', channel: 'chat' }), pending: { action: 'book', params: { window: 'w-1' }, hash: 'x', text: 'A visit. Is that right?', id: 'c1' } };
    rt.abandoned(saved(state));
    expect(rows).toEqual([
      { callId: 'chat-1', row: { type: 'converse_left', detail: { pending: 'book' } } },
      { callId: 'chat-1', row: { type: 'call_ended', detail: { reason: 'abandoned' } } },
    ]);
  });

  it('with nothing waiting records the end alone', () => {
    const { rt, rows } = runtime();
    rt.abandoned(saved(newConverseState({ appId: 'visits', callId: 'chat-2', channel: 'chat' })));
    expect(rows.map((r) => r.row.type)).toEqual(['call_ended']);
  });
});

/** A chat's transport as the runtime sees it: what is sent, in order, and the frame log's lines as written. */
function fakeIo(id: string) {
  const sent: ServerMessage[] = [];
  const frames: { dir: string; msg: unknown }[] = [];
  const io: ChatIo = {
    id, frames: { write: (dir, msg) => void frames.push({ dir, msg }) }, restores: 0, movedAway: false, ended: false, lastActivityMs: 0,
    send(m, scrub) {
      sent.push(m);
      frames.push({ dir: 'out', msg: m.type === 'say' && scrub ? { ...m, text: scrub(m.text) } : m });
    },
    sendLogLater(m) {
      sent.push(m);
      return (scrub) => void frames.push({ dir: 'out', msg: m.type === 'say' && scrub ? { ...m, text: scrub(m.text) } : m });
    },
    ready: (locale) => ({ type: 'ready', session: id, resume: 'r', locale }),
    record: (dir, msg) => void frames.push({ dir, msg }),
    connected: () => true,
    save() {},
    finish() {},
  };
  return { io, sent, frames, says: () => sent.flatMap((m) => (m.type === 'say' ? [m.text] : [])) };
}

const SLIP = 'We are open Saturdays too.';
const CORRECTION = 'Sorry, I should correct that: we are open every day, 9 to 5.';

/**
 * A decision model that reads every reply as `claims`, `lateMs` after it is asked, keeping how many `say`s had
 * been sent when it was asked (`saysWhenAsked`); and a read-back's answer as a yes.
 */
function claimsJev(claims: { contradicted: number; notDone: number; gap: number }, says: () => string[], lateMs = 0): JevClient & { saysWhenAsked: number[] } {
  const saysWhenAsked: number[] = [];
  return {
    saysWhenAsked,
    async ask(req) {
      const reading = Object.hasOwn(req.questions, 'contradicted');
      if (reading) {
        saysWhenAsked.push(says().length);
        await new Promise((r) => setTimeout(r, lateMs));
      }
      const answers: AnswerMap = reading
        ? { contradicted: { type: 'noul', noul: claims.contradicted }, notDone: { type: 'noul', noul: claims.notDone }, gap: { type: 'noul', noul: claims.gap } }
        : { confirmsYes: { type: 'noul', noul: 0.95 }, confirmsNo: { type: 'noul', noul: 0.05 } };
      return { answers, model: 'fake', usage: { inputTokens: 0, outputTokens: 0, estimated: true }, latencyMs: 1, source: 'jev' };
    },
  };
}

/** A chat on the fixture app, opened (the greeting said), with the model's side `turns` and a decision model reading replies as `claims`. */
async function chat(turns: ModelEvent[][], claims: { contradicted: number; notDone: number; gap: number }, lateMs = 0, extra: { onClaimsRead?: Parameters<typeof converseChatRuntime>[0]['onClaimsRead']; log?: (l: string) => void; appending?: (row: AuditDraft, rows: readonly AuditDraft[]) => void; tracing?: (r: ConverseTraceRecord) => void; recall?: ConverseApp['recall']; hours?: ConverseApp['hours'] } = {}) {
  const t = fakeIo('chat-9');
  const jev = claimsJev(claims, t.says, lateMs);
  const { app: made } = converseFixture(() => new Date('2030-01-14T15:00:00Z'));
  const recalled = extra.recall === undefined ? made : { ...made, recall: extra.recall };
  const app = extra.hours === undefined ? recalled : { ...recalled, hours: extra.hours };
  const traced: unknown[] = [];
  /** The audit's rows, in order. */
  const rows: AuditDraft[] = [];
  /** Each turn's end (onTurnEnd): the chat's id and the messages sent by then. */
  const ends: { id: string; sent: ServerMessage[] }[] = [];
  const rt = converseChatRuntime({
    app, model: fakeModel(turns), jev, jevTimeoutMs: 2000, onTurnEnd: (id) => void ends.push({ id, sent: [...t.sent] }), audit: { append: (callId, channel, row) => (extra.appending?.(row, rows), rows.push(row), { ...row, seq: 1, at: '2030-01-14T15:00:00.000Z', callId, channel, prevHash: '', hash: '' }) },
    texts: null, now: () => Date.parse('2030-01-14T15:00:00Z'), log: extra.log ?? (() => {}),
    ...(extra.onClaimsRead !== undefined ? { onClaimsRead: extra.onClaimsRead } : {}),
    resources: () => ({ trace: { write: (r) => (extra.tracing?.(r as ConverseTraceRecord), void traced.push(r)) }, frames: t.io.frames }),
  });
  rt.prepare('chat-9');
  rt.create('chat-9', t.io);
  await rt.open('chat-9', { context: { callerNumber: CALLER }, stream: false }, t.io);
  return { ...t, rt, jev, ends, rows, traced: traced as ConverseTraceRecord[] };
}

describe('converseChatRuntime: a returning caller', () => {
  it('a chat with a number from its context: the app\'s recall is asked on the chat, its about kept and its start turn marked', async () => {
    const asked: string[] = [];
    const c = await chat([], { contradicted: 0.1, notDone: 0.1, gap: 0.1 }, 0, { recall: async (q) => (asked.push(`${q.channel} ${q.number}`), { values: {}, about: 'Called last week about a visit.' }) });
    expect(asked).toEqual([`chat ${CALLER}`]);
    expect(c.traced[0]).toMatchObject({ recalled: true });
  });

  it('a recall that throws is logged, as the chat\'s, and the chat goes on', async () => {
    const logged: string[] = [];
    const c = await chat([], { contradicted: 0.1, notDone: 0.1, gap: 0.1 }, 0, { log: (l) => void logged.push(l), recall: async () => { throw new Error('records down'); } });
    expect(logged).toEqual(["chat chat-9: the app's recall failed: records down; going on without it"]);
    expect(c.traced[0]).toMatchObject({ recallFailed: 'error' });
  });
});

describe('converseChatRuntime: the app\'s own hours', () => {
  it('are passed to the turn: asked, and closed by them', async () => {
    const hours = vi.fn(() => ({ weekly: {} }));
    const c = await chat([], { contradicted: 0.1, notDone: 0.1, gap: 0.1 }, 0, { hours });
    expect(hours).toHaveBeenCalledTimes(1);
    expect(c.traced[0]).toMatchObject({ open: false });
  });
});

describe('converseChatRuntime: a turn that throws', () => {
  it('after a confirmed change keeps the change: done holds it, nothing waits, and the next yes runs nothing', async () => {
    const logged: string[] = [];
    const c = await chat([BOOKING[0]!, BOOKING[1]!, BOOKING[2]!, [call('c3', 'availability', { day: DAY }), done('tool')], [text('Anything else?'), done()]], { contradicted: 0.1, notDone: 0.1, gap: 0.1 }, 0, {
      log: (l) => void logged.push(l),
      appending: (row, rows) => {
        if (row.type === 'gate' && row.detail.tool === 'availability' && rows.some((r) => r.type === 'confirmed')) throw new Error('disk full');
      },
    });
    await c.rt.text('chat-9', `Is there a visit free on ${DAY}?`, c.io);
    await c.rt.text('chat-9', 'The morning please, for Sam Example, on this number.', c.io);
    await c.rt.text('chat-9', 'yes', c.io);
    expect(logged).toContainEqual(expect.stringContaining('turn failed: Error: disk full'));
    const session = c.rt.snapshot('chat-9').session as ConverseState;
    expect(session.done).toEqual([expect.objectContaining({ action: 'book' })]);
    expect(session.pending).toBeNull();
    await c.rt.text('chat-9', 'yes', c.io);
    expect(c.rows.filter((r) => r.type === 'confirmed').map((r) => r.detail.action)).toEqual(['book']);
    expect(c.says().at(-1)).toBe('Anything else?');
  });
});

describe('converseChatRuntime: a turn that throws, said and recorded', () => {
  const failingAfterYes = (row: AuditDraft, rows: readonly AuditDraft[]): void => {
    if (row.type === 'gate' && row.detail.tool === 'availability' && rows.some((r) => r.type === 'confirmed')) throw new Error('disk full at /secret/path');
  };

  it('after a confirmed change says the business\'s done line as the reply, not an error, and saves the chat with its turn moved on', async () => {
    const c = await chat([BOOKING[0]!, BOOKING[1]!, BOOKING[2]!, [call('c3', 'availability', { day: DAY }), done('tool')]], { contradicted: 0.1, notDone: 0.1, gap: 0.1 }, 0, { appending: failingAfterYes });
    let saves = 0;
    c.io.save = () => void (saves += 1);
    await c.rt.text('chat-9', `Is there a visit free on ${DAY}?`, c.io);
    await c.rt.text('chat-9', 'The morning please, for Sam Example, on this number.', c.io);
    const index = (c.rt.snapshot('chat-9').session as ConverseState).turnIndex;
    const sent = c.sent.length;
    saves = 0;
    await c.rt.text('chat-9', 'yes', c.io);
    expect(c.sent.slice(sent)).toEqual([{ type: 'say', text: "That's done.", lang: 'en' }]);
    expect(saves).toBe(1);
    const session = c.rt.snapshot('chat-9').session as ConverseState;
    expect(session.turnIndex).toBe(index + 1);
    expect(session.messages.at(-1)).toEqual({ role: 'assistant', content: [{ type: 'text', text: "That's done." }] });
    // The frame log keeps the done line whole (a fixed line).
    expect(c.frames.at(-2)).toEqual({ dir: 'out', msg: { type: 'say', text: "That's done.", lang: 'en' } });
    // Its trace record: as far as it reached, the done line after it, failed, nothing of the error.
    const r = c.traced.at(-1)!;
    expect(r).toMatchObject({ kind: 'converse', turnIndex: index, said: 'yes', failed: 'internal' });
    expect(r.tools[0]).toMatchObject({ name: 'book', outcome: 'confirmed' });
    expect(r.replies.at(-1)).toBe("That's done.");
    expect(JSON.stringify(r)).not.toContain('disk full');
    expect(JSON.stringify(r)).not.toContain('secret');
  });

  it('after a confirmed change and a reply heard, saves the chat as far as the turn reached, so a restart never reads the change back again', async () => {
    const c = await chat([BOOKING[0]!, BOOKING[1]!, BOOKING[2]!, [text('Booked. Anything else?'), done()]], { contradicted: 0.1, notDone: 0.1, gap: 0.1 }, 0, {
      tracing: (r) => {
        if (r.said === 'yes') throw new Error('trace disk full');
      },
    });
    let saves = 0;
    c.io.save = () => void (saves += 1);
    await c.rt.text('chat-9', `Is there a visit free on ${DAY}?`, c.io);
    await c.rt.text('chat-9', 'The morning please, for Sam Example, on this number.', c.io);
    const index = (c.rt.snapshot('chat-9').session as ConverseState).turnIndex;
    saves = 0;
    await c.rt.text('chat-9', 'yes', c.io);
    // The reply was the turn's final piece, so no done line follows it; the state is saved all the same.
    expect(c.says().at(-1)).toBe('Booked. Anything else?');
    expect(saves).toBe(1);
    const session = c.rt.snapshot('chat-9').session as ConverseState;
    expect(session.done).toEqual([expect.objectContaining({ action: 'book' })]);
    expect(session.pending).toBeNull();
    expect(session.turnIndex).toBe(index + 1);
  });

  it('before anything ran sends the error as before, writes the record, and keeps the chat from before the turn', async () => {
    const c = await chat([[call('c1', 'availability', { day: DAY }), done('tool')]], { contradicted: 0.1, notDone: 0.1, gap: 0.1 }, 0, {
      appending: (row) => {
        if (row.type === 'gate') throw new Error('disk full');
      },
    });
    const before = structuredClone(c.rt.snapshot('chat-9').session as ConverseState);
    const sent = c.sent.length;
    await c.rt.text('chat-9', 'hello', c.io);
    expect(c.sent.slice(sent)).toEqual([expect.objectContaining({ type: 'error', code: 'server_error' })]);
    expect(c.rt.snapshot('chat-9').session).toEqual(before);
    expect(c.traced.at(-1)).toMatchObject({ turnIndex: before.turnIndex, said: 'hello', failed: 'internal', replies: [] });
  });
});

describe('converseChatRuntime: a reply on the wire', () => {
  const WRONG = { contradicted: 0.9, notDone: 0.1, gap: 0.1 };
  const FINE = { contradicted: 0.1, notDone: 0.1, gap: 0.1 };

  it('sends a reply\'s say at once, before the check after speaking has answered, and its correction as a second say', async () => {
    const c = await chat([[text(SLIP), done()], [text(CORRECTION), done()]], WRONG, 150);
    expect(c.says()).toEqual(['Example Visits, how can I help?']);
    const started = Date.now();
    let firstAt: number | null = null;
    const sent = c.sent.length;
    const watch = setInterval(() => {
      if (firstAt === null && c.sent.slice(sent).some((m) => m.type === 'say')) firstAt = Date.now() - started;
    }, 5);
    await c.rt.text('chat-9', 'Are you open Saturday?', c.io);
    clearInterval(watch);
    expect(c.says().slice(1)).toEqual([SLIP, CORRECTION]);
    // The reply was on the wire when the decision model was asked, and well before its late answer.
    expect(c.jev.saysWhenAsked).toEqual([2]);
    expect(firstAt).not.toBeNull();
    expect(firstAt!).toBeLessThan(100);
  });

  it('catches a throwing onClaimsRead hook: logged, and the turn goes on to its correction', async () => {
    const logged: string[] = [];
    const c = await chat([[text(SLIP), done()], [text(CORRECTION), done()]], WRONG, 0, { onClaimsRead: () => { throw new Error('hook broke'); }, log: (l) => void logged.push(l) });
    await c.rt.text('chat-9', 'Are you open Saturday?', c.io);
    expect(c.says().slice(1)).toEqual([SLIP, CORRECTION]);
    expect(logged.join('\n')).toMatch(/chat chat-9: the check's input hook failed: Error: hook broke/);
  });

  it('sends one say for a reply the check reads as fine', async () => {
    const c = await chat([[text(SLIP), done()]], FINE);
    await c.rt.text('chat-9', 'Are you open Saturday?', c.io);
    expect(c.says().slice(1)).toEqual([SLIP]);
    expect(c.sent.filter((m) => m.type === 'say')).toHaveLength(2);
  });

  it('sends what a failing correction said of itself as a last say at the turn\'s end, and nothing more', async () => {
    const c = await chat([[text(SLIP), done()], [text('Sorry, I misspoke. We are'), { type: 'error', kind: 'timeout', detail: 'late' }]], WRONG);
    await c.rt.text('chat-9', 'Are you open Saturday?', c.io);
    expect(c.says().slice(1)).toEqual([SLIP, 'Sorry, I misspoke.']);
    expect(c.sent.some((m) => m.type === 'end')).toBe(false);
  });

  it('keeps each say in the frame log as the trace keeps the line: each value the records mask, masked', async () => {
    const c = await chat([BOOKING[0]!, BOOKING[1]!, BOOKING[2]!], FINE);
    await c.rt.text('chat-9', `Is there a visit free on ${DAY}?`, c.io);
    await c.rt.text('chat-9', 'The morning please, for Sam Example, on this number.', c.io);
    expect(c.says().at(-1)).toContain('Sam Example');
    const logged = c.frames.filter((f) => f.dir === 'out' && (f.msg as ServerMessage).type === 'say').map((f) => (f.msg as { text: string }).text);
    expect(logged.at(-1)).toBe('A visit • for <11 chars>, on ...0123. Is that right?');
    expect(JSON.stringify(c.frames)).not.toContain('Sam Example');
  });
});

describe('converseChatRuntime: no silence wait', () => {
  it('a chat whose person says nothing hears nothing more: the silence wait is a call\'s alone', async () => {
    vi.useFakeTimers();
    try {
      const c = await chat([[text('Are you still there?'), done()]], { contradicted: 0.1, notDone: 0.1, gap: 0.1 });
      await vi.advanceTimersByTimeAsync(120_000);
      expect(c.says()).toEqual(['Example Visits, how can I help?']);
      expect(c.ends).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('converseChatRuntime: the turn\'s end (onTurnEnd)', () => {
  const WRONG = { contradicted: 0.9, notDone: 0.1, gap: 0.1 };
  const FINE = { contradicted: 0.1, notDone: 0.1, gap: 0.1 };
  const saysOf = (sent: ServerMessage[]): string[] => sent.flatMap((m) => (m.type === 'say' ? [m.text] : []));

  it('is called once the opening has said its greeting, with the chat\'s id', async () => {
    const c = await chat([], FINE);
    expect(c.ends.map((e) => e.id)).toEqual(['chat-9']);
    expect(saysOf(c.ends[0]!.sent)).toEqual(['Example Visits, how can I help?']);
  });

  it('is called once a turn\'s reply is sent, and once only', async () => {
    const c = await chat([[text(SLIP), done()]], FINE);
    await c.rt.text('chat-9', 'Are you open Saturday?', c.io);
    expect(c.ends).toHaveLength(2);
    expect(saysOf(c.ends[1]!.sent).slice(1)).toEqual([SLIP]);
  });

  it('for a corrected turn, is called after the correction\'s say, and once only', async () => {
    const c = await chat([[text(SLIP), done()], [text(CORRECTION), done()]], WRONG, 150);
    await c.rt.text('chat-9', 'Are you open Saturday?', c.io);
    expect(c.ends).toHaveLength(2);
    expect(saysOf(c.ends[1]!.sent).slice(1)).toEqual([SLIP, CORRECTION]);
    expect(c.ends[1]!.sent).toEqual(c.sent);
  });

  it('is called for a turn whose model failed, once its recovery is sent', async () => {
    const c = await chat([[{ type: 'error', kind: 'timeout', detail: 'late' }]], FINE);
    const before = c.ends.length;
    await c.rt.text('chat-9', 'Are you open Saturday?', c.io).catch(() => undefined);
    expect(c.ends).toHaveLength(before + 1);
  });
});
