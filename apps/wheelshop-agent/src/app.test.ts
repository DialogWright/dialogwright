import { checkApp, formatProblem, type AnswerMap, type ConverseApp, type JevClient } from 'dialogwright';
import { converseTestCall, fakeConverseModel, fakeTextProvider, memoryConsentStore, type ConverseModelEvent } from 'dialogwright/testing';
import { mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { APP_DIR, wheelshop } from './app';

/** The label every text the shop sends carries before its words (SHOP_TEXTS.label). */
const L = 'DialogWright test line: ';

/**
 * Example Wheel Works on the converse runtime: a conversation run turn by turn on the app's own agent.yaml,
 * code and gate, its model a script (no real model) and its calendar the shop's fake one. A request is read
 * back and sent on the caller's yes, booking its drop-off window, texting the caller for a photo only with
 * their yes to texts, and texting the shop a summary; a dealership recognised by its number books its cars.
 * Every name and number is invented (the 555 range).
 */

const NOW = Date.parse('2026-11-11T15:00:00Z'); // a Wednesday, 10 a.m. at the shop
const TUESDAY = '2026-11-17';
const THURSDAY = '2026-11-12';
const SHOP_PHONE = '+15555550199';
const RETAIL = '+15555550111';
const DEALER = '+15555550142';

const text = (delta: string): ConverseModelEvent => ({ type: 'text', delta });
const call = (id: string, name: string, args: Record<string, unknown>): ConverseModelEvent => ({ type: 'tool_call', id, name, args });
const done = (stop: 'end' | 'tool' = 'end'): ConverseModelEvent => ({ type: 'done', stop, usage: { inputTokens: 100, outputTokens: 10 } });

type JevRequest = Parameters<JevClient['ask']>[0];

/** What the model's first round is when a turn's route changes the journey: asked alongside the routing, then dropped unsaid. */
const DROPPED: ConverseModelEvent = { type: 'text', delta: 'Never said.' };
const dropped = (): ConverseModelEvent[][] => [[DROPPED, done()]];

/**
 * A decision model that reads "yes" in the caller's words as a yes (anything else a no), and routes a turn by
 * its words among the journeys it is offered: a dealership's trade-ins, or a recognised dealership's wish to be
 * called, the dealer booking; a car, a wheel or a wish to be called the request; and anything else none. It
 * records what it was asked.
 */
function routingJev(): JevClient & { asked: JevRequest[] } {
  const asked: JevRequest[] = [];
  return {
    asked,
    async ask(req) {
      asked.push(req);
      const said = String((req.state as { said?: unknown }).said ?? '');
      const answers: AnswerMap = {};
      if (Object.hasOwn(req.questions, 'task')) {
        const open = Object.keys((req.questions.task as { criteria: Record<string, string | null> }).criteria).filter((k) => k !== 'none');
        const wantsCall = /\bperson\b|call me|call back|callback/i.test(said);
        const pick = /trade-in/i.test(said) || (wantsCall && open.includes('dealer_booking')) ? 'dealer_booking' : wantsCall || /civic|wheel|curb|tuesday|afternoon|photo/i.test(said) ? 'request' : 'none';
        const choice = pick === 'none' || open.includes(pick) ? pick : 'none';
        const probabilities = Object.fromEntries([...open, 'none'].map((k) => [k, k === choice ? 0.9 : 0.05]));
        answers.task = { type: 'choice', choice, probabilities, confidence: 0.9 };
        if (Object.hasOwn(req.questions, 'drops')) answers.drops = { type: 'noul', noul: 0.1 };
        if (Object.hasOwn(req.questions, 'again')) answers.again = { type: 'noul', noul: 0.1 };
      } else if (Object.hasOwn(req.questions, 'agreesToTexts')) {
        // The caller's answer about texts (record_text_consent): a yes in their words is a yes.
        answers.agreesToTexts = { type: 'noul', noul: /\byes\b/i.test(String((req.state as { answered?: unknown }).answered ?? '')) ? 0.95 : 0.05 };
      } else if (Object.hasOwn(req.questions, 'onlyChecking')) {
        answers.onlyChecking = { type: 'noul', noul: 0.05 };
      } else {
        const yes = /\byes\b/i.test(said);
        answers.confirmsYes = { type: 'noul', noul: yes ? 0.95 : 0.05 };
        answers.confirmsNo = { type: 'noul', noul: yes ? 0.05 : 0.9 };
      }
      return { answers, model: 'fake', usage: { inputTokens: 0, outputTokens: 0, estimated: true }, latencyMs: 1, source: 'jev' };
    },
  };
}
const routeAsks = (j: { asked: JevRequest[] }): JevRequest[] => j.asked.filter((r) => Object.hasOwn(r.questions, 'task'));
const toolNames = (m: { requests: readonly unknown[] }, i = -1): string[] => (m.requests.at(i) as { tools: { name: string }[] }).tools.map((t) => t.name);

const REQUEST = { name: 'Dana Example', vehicle: '2019 Honda Civic', wheels: 'one', damage: 'curb rash', finish: 'the painted finish', slot: `${TUESDAY}:morning`, callbackNumber: '555 555 0111' };

/** The model's side of a request: a lookup, the request called, then a reply after the caller's answer. */
const requestScript = (textOk: string): ConverseModelEvent[][] => [
  [text('Let me check Tuesday. '), call('c1', 'check_availability', { day: TUESDAY }), done('tool')],
  [call('c2', 'send_request', { ...REQUEST, textOk }), done('tool')],
  [text('Thanks, it is in.'), done()],
];

function shop(textOk: string, callerNumber?: string) {
  const provider = fakeTextProvider();
  const { app, sys } = wheelshop({ now: () => NOW });
  const c = converseTestCall(app, { model: fakeConverseModel([...dropped(), ...requestScript(textOk)]), jev: routingJev(), now: () => new Date(NOW), texts: provider, env: { SHOP_PHONE }, ...(callerNumber !== undefined ? { callerNumber } : {}) });
  return { c, sys, provider };
}

describe('send_request', () => {
  it('is read back in the shop\'s words and, on the yes, books the slot, texts the caller for a photo and the shop a summary', async () => {
    const { c, sys, provider } = shop('yes');
    expect(await c.start()).toEqual(['Thanks for messaging Example Wheel Works, where we make damaged wheels look new again. We can price a repair and set up a drop-off, or have someone from the shop call you back. How can we help?']);
    const room = sys.roomIn(TUESDAY, 'morning');
    expect(await c.say('I curbed my Civic, can I bring it in Tuesday morning?')).toEqual([
      'Let me check Tuesday. ',
      'So that\'s a request for Dana Example: your 2019 Honda Civic, with the painted finish, and work on one of its wheels for curb rash. That\'s for Tuesday, November 17, morning window, dropped off by 8 AM. We\'ll reach you on 555 555 0111, and you said yes to texts there. Did I get that right?',
    ]);
    expect(sys.requests).toEqual([]);
    expect(provider.sent).toEqual([]);

    expect(await c.say('yes, that is right')).toEqual(['Thanks, it is in.']);
    expect(sys.requests).toMatchObject([{ ref: 'R101', callerName: 'Dana Example', vehicle: '2019 Honda Civic', wheels: 'one', damage: 'curb rash', diamondCut: 'no', finish: 'the painted finish', day: TUESDAY, window: 'morning', callbackNumber: '5555550111', textOk: 'yes' }]);
    expect(sys.roomIn(TUESDAY, 'morning')).toBe(room - 1);
    expect(provider.sent.map((t) => [t.to, t.body])).toEqual([
      [RETAIL, L + 'Thanks for your repair request. Reply to this text with a photo of the damaged wheel and we\'ll send you a price. Msg frequency varies. Msg & data rates may apply. Reply HELP for help, STOP to opt out.'],
      [SHOP_PHONE, L + 'New request from Dana Example (...0111): 2019 Honda Civic, curb rash, one wheel. Drop-off: Tuesday, November 17, morning.'],
    ]);
    const gate = c.audit.filter((r) => r.type === 'gate').map((r) => `${String(r.detail.tool)} ${String(r.detail.verdict)}`);
    expect(gate).toEqual(['check_availability ALLOW', 'send_request BLOCK', 'send_request ALLOW', 'send_photo_request ALLOW', 'notify_shop_request ALLOW']);
    // Each result is recorded beside its gate row: the request's reference among them.
    expect(c.audit.filter((r) => r.type === 'tool_result').map((r) => String(r.detail.summary))).toContainEqual('request R101 sent for 2026-11-17 morning');
  });

  it('reads a caller\'s note back, and keeps it with the request and in the shop\'s summary', async () => {
    const provider = fakeTextProvider();
    const { app, sys } = wheelshop({ now: () => NOW });
    const script: ConverseModelEvent[][] = [
      ...dropped(),
      [call('c1', 'check_availability', { day: TUESDAY }), done('tool')],
      [call('c2', 'send_request', { ...REQUEST, textOk: 'no', notes: "can't send a photo, call instead" }), done('tool')],
      [text('Thanks, it is in.'), done()],
    ];
    const c = converseTestCall(app, { model: fakeConverseModel(script), jev: routingJev(), now: () => new Date(NOW), texts: provider, env: { SHOP_PHONE } });
    await c.start();
    const [readBack] = await c.say('Tuesday morning please, but I cannot send a photo');
    expect(readBack).toContain('you said no to texts there. We\'ll also pass on: can\'t send a photo, call instead. Did I get that right?');
    await c.say('yes');
    expect(sys.requests).toMatchObject([{ ref: 'R101', notes: "can't send a photo, call instead" }]);
    expect(provider.sent.map((t) => [t.to, t.body])).toEqual([
      [SHOP_PHONE, L + "New request from Dana Example (...0111): 2019 Honda Civic, curb rash, one wheel; note: can't send a photo, call instead. Drop-off: Tuesday, November 17, morning."],
    ]);
  });

  it('reads the finish back as the caller\'s finish, never the shop\'s name for it, and the shop sees from it whether it is diamond cut', async () => {
    // A live call (2026-11-25): the caller said "a mix of both" and the read-back said "diamond cut", the shop's name for it.
    for (const [finish, diamondCut, summary] of [['the mixed metal finish', 'yes', ', diamond cut'], ['the bright metal finish', 'yes', ', diamond cut'], ['the painted finish', 'no', ''], ['a finish the shop will check', 'not sure', ', not sure if diamond cut']] as const) {
      const provider = fakeTextProvider();
      const { app, sys } = wheelshop({ now: () => NOW });
      const script: ConverseModelEvent[][] = [
        ...dropped(),
        [call('c1', 'check_availability', { day: TUESDAY }), done('tool')],
        [call('c2', 'send_request', { ...REQUEST, finish, textOk: 'no' }), done('tool')],
        [text('Thanks, it is in.'), done()],
      ];
      const c = converseTestCall(app, { model: fakeConverseModel(script), jev: routingJev(), now: () => new Date(NOW), texts: provider, env: { SHOP_PHONE } });
      await c.start();
      const [readBack] = await c.say('Tuesday morning please');
      expect(readBack).toContain(`your 2019 Honda Civic, with ${finish}, and work on one of its wheels for curb rash. `);
      expect(readBack).not.toContain('diamond cut');
      await c.say('yes');
      expect(sys.requests).toMatchObject([{ ref: 'R101', finish, diamondCut }]);
      expect(provider.sent.map((t) => t.body)).toEqual([`${L}New request from Dana Example (...0111): 2019 Honda Civic, curb rash, one wheel${summary}. Drop-off: Tuesday, November 17, morning.`]);
    }
  });

  it('reads a damage with where it is in it as a person would, whatever the count of wheels (a simulated call, 2026-11-26: "with curb rash on front right wheel on one of its wheels")', async () => {
    for (const [wheels, damage, said] of [
      ['one', 'curb rash on the front right', 'work on one of its wheels for curb rash on the front right. '],
      ['one', 'a scratch', 'work on one of its wheels for a scratch. '],
      ['two', 'scuffs on the rim', 'work on two of its wheels for scuffs on the rim. '],
      ['three', 'a deep scratch on the face', 'work on three of its wheels for a deep scratch on the face. '],
      ['all four', 'curb rash', 'work on all four of its wheels for curb rash. '],
    ] as const) {
      const { app } = wheelshop({ now: () => NOW });
      const script: ConverseModelEvent[][] = [
        ...dropped(),
        [call('c1', 'check_availability', { day: TUESDAY }), done('tool')],
        [call('c2', 'send_request', { ...REQUEST, wheels, damage, textOk: 'no' }), done('tool')],
      ];
      const c = converseTestCall(app, { model: fakeConverseModel(script), jev: routingJev(), now: () => new Date(NOW), texts: fakeTextProvider(), env: { SHOP_PHONE } });
      await c.start();
      const [readBack] = await c.say('Tuesday morning please');
      expect(readBack).toBe(`So that's a request for Dana Example: your 2019 Honda Civic, with the painted finish, and ${said}That's for Tuesday, November 17, morning window, dropped off by 8 AM. We'll reach you on 555 555 0111, and you said no to texts there. Did I get that right?`);
    }
  });

  it('a correction after the read-back is read back by the changed details alone, and the yes sends the request with them', async () => {
    const provider = fakeTextProvider();
    const { app, sys } = wheelshop({ now: () => NOW });
    const script: ConverseModelEvent[][] = [
      ...dropped(),
      [call('c1', 'check_availability', { day: TUESDAY }), done('tool')],
      [call('c2', 'send_request', { ...REQUEST, textOk: 'no' }), done('tool')],
      [call('c3', 'send_request', { ...REQUEST, vehicle: '2022 Toyota Tacoma', textOk: 'no' }), done('tool')],
      [call('c4', 'send_request', { ...REQUEST, vehicle: '2022 Toyota Tacoma', wheels: 'two', slot: `${TUESDAY}:afternoon`, textOk: 'no' }), done('tool')],
      [text('Thanks, it is in.'), done()],
    ];
    const c = converseTestCall(app, { model: fakeConverseModel(script), jev: routingJev(), now: () => new Date(NOW), texts: provider, env: { SHOP_PHONE } });
    await c.start();
    const [full] = await c.say('Tuesday morning please for my Civic');
    expect(full).toContain('your 2019 Honda Civic');
    expect(await c.say("no, it's a 2022 Toyota Tacoma")).toEqual(['Got it, your 2022 Toyota Tacoma. Is everything else right?']);
    expect(await c.say('no, two wheels, and the afternoon')).toEqual(['Got it, work on two of its wheels and Tuesday, November 17, afternoon window, dropped off by 12 PM. Is everything else right?']);
    expect(await c.say('yes')).toEqual(['Thanks, it is in.']);
    expect(sys.requests).toMatchObject([{ ref: 'R101', callerName: 'Dana Example', vehicle: '2022 Toyota Tacoma', wheels: 'two', damage: 'curb rash', finish: 'the painted finish', day: TUESDAY, window: 'afternoon', callbackNumber: '5555550111', textOk: 'no' }]);
    expect(c.audit.filter((r) => r.type === 'confirmed' && r.detail.action === 'send_request').map((r) => r.detail)).toEqual([expect.objectContaining({ short: true, changes: ['wheels', 'slot'] })]);
  });

  it('offers the model no follow-on: the photo text and the shop\'s summary run only after the request\'s yes', async () => {
    const model = fakeConverseModel([...dropped(), [text('Hello.'), done()]]);
    const { app } = wheelshop({ now: () => NOW });
    const c = converseTestCall(app, { model, jev: routingJev(), now: () => new Date(NOW), env: { SHOP_PHONE } });
    await c.start();
    await c.say('I curbed my Civic');
    expect(toolNames(model)).toEqual(['check_availability', 'send_request', 'leave_callback', 'unanswered_question', 'end_call']);
  });

  it('texts the caller nothing without their yes to texts: the gate refuses the photo request (no-consent), and the shop still gets its summary', async () => {
    const { c, sys, provider } = shop('no');
    await c.start();
    await c.say('I curbed my Civic, can I bring it in Tuesday morning?');
    await c.say('yes');
    expect(sys.requests).toHaveLength(1);
    expect(provider.sent.map((t) => t.to)).toEqual([SHOP_PHONE]);
    const refused = c.audit.find((r) => r.type === 'gate' && r.detail.tool === 'send_photo_request')!;
    expect(refused.detail).toMatchObject({ verdict: 'BLOCK', reason: 'no-consent' });
  });

  it('sends nothing when the caller does not say yes to the read-back', async () => {
    const { c, sys, provider } = shop('yes');
    await c.start();
    await c.say('I curbed my Civic, can I bring it in Tuesday morning?');
    await c.say('no, it is the afternoon');
    expect(sys.requests).toEqual([]);
    expect(provider.sent).toEqual([]);
  });

  it('offers no window on a day the shop is closed, and none on the standing Friday-morning drop-off', async () => {
    const { sys } = wheelshop({ now: () => NOW });
    expect(sys.free('2026-11-14')).toEqual([]);
    expect(sys.free('2026-11-13').map((s) => s.id)).toEqual(['2026-11-13:afternoon']);
    expect(sys.free('2026-11-10')).toEqual([]);
    expect(sys.free(TUESDAY)).toEqual([
      { id: `${TUESDAY}:morning`, label: 'Tuesday, November 17, morning window, dropped off by 8 AM', room: 3 },
      { id: `${TUESDAY}:afternoon`, label: 'Tuesday, November 17, afternoon window, dropped off by 12 PM', room: 3 },
    ]);
  });
});

/**
 * The caller's answer about texts kept as proof (record_text_consent, agent.yaml texts.consent; decided 2026-12-07), with
 * the sender held to the consent store as TEXT_CONSENT=required holds it on the test line: the shop's own phone exempt
 * (TEXT_LIMIT_EXEMPT), a customer texted only with a consent on record.
 */
describe('consent to texts', () => {
  const ASK = 'What number should we reach you on, and may we text you there?';
  const SAY = 'Example Wheel Works may text you about your request. Message and data rates may apply. Reply STOP to opt out.';

  function consenting(script: ConverseModelEvent[][]) {
    const provider = fakeTextProvider();
    const store = memoryConsentStore();
    const { app, sys } = wheelshop({ now: () => NOW });
    const c = converseTestCall(app, { model: fakeConverseModel(script), jev: routingJev(), now: () => new Date(NOW), texts: provider, env: { SHOP_PHONE }, consent: { store, mode: 'required', exempt: [SHOP_PHONE] } });
    return { c, sys, provider, store };
  }

  it('a caller\'s yes to texts is recorded, and the photo text goes', async () => {
    const { c, sys, provider, store } = consenting([
      ...dropped(),
      [text(ASK), done()],
      [text('Thanks, let me check Tuesday. '), call('t1', 'record_text_consent', { answer: 'yes', number: '555 555 0111' }), call('c1', 'check_availability', { day: TUESDAY }), done('tool')],
      [call('c2', 'send_request', { ...REQUEST, textOk: 'yes' }), done('tool')],
      [text('Thanks, it is in.'), done()],
    ]);
    await c.start();
    expect(await c.say('I curbed my Civic, can I bring it in Tuesday morning?')).toEqual([ASK]);
    const said = await c.say('555 555 0111, and yes, you can text me there. Tuesday morning works.');
    // The shop's disclosure, word for word, right after the model's words of the round that recorded the yes.
    expect(said.slice(0, 2)).toEqual(['Thanks, let me check Tuesday. ', SAY]);
    expect(said.at(-1)).toContain('and you said yes to texts there. Did I get that right?');
    const [kept] = store.history('wheelshop-agent', RETAIL);
    expect(kept).toMatchObject({ status: 'granted', source: 'chat', asked: ASK, answered: '555 555 0111, and yes, you can text me there. Tuesday morning works.', evidence: { modelAnswer: 'yes', said: SAY } });
    expect(c.audit.filter((r) => r.type === 'consent').map((r) => r.detail)).toEqual([expect.objectContaining({ id: kept!.id, status: 'granted', source: 'chat' })]);

    await c.say('yes, that is right');
    expect(provider.sent.map((t) => t.to)).toEqual([RETAIL, SHOP_PHONE]);
    expect(sys.texts.map((t) => t.status)).toEqual(['queued', 'queued']);
  });

  it('with no consent recorded the photo text is refused and the shop still gets its summary', async () => {
    // The caller said yes on the read-back's textOk, but the model never recorded their answer: the gate lets the photo
    // text run (textOk is yes), and the sender refuses it, as TEXT_CONSENT=required does, for want of a consent on record.
    const { c, sys, provider, store } = consenting([...dropped(), ...requestScript('yes')]);
    await c.start();
    await c.say('I curbed my Civic, can I bring it in Tuesday morning?');
    expect(await c.say('yes')).toEqual(['Thanks, it is in.']);
    expect(store.latest('wheelshop-agent', RETAIL)).toBeNull();
    expect(c.audit.find((r) => r.type === 'gate' && r.detail.tool === 'send_photo_request')!.detail).toMatchObject({ verdict: 'ALLOW' });
    expect(provider.sent.map((t) => t.to)).toEqual([SHOP_PHONE]);
    expect(c.audit.filter((r) => r.type === 'text_sent').map((r) => r.detail.status)).toEqual(['no-consent', 'queued']);
    expect(sys.texts.map((t) => [t.to, t.status])).toEqual([[RETAIL, 'no-consent'], [SHOP_PHONE, 'queued']]);
    expect(sys.requests).toHaveLength(1);
  });
});

describe('check_availability', () => {
  it('says why a window is not offered: its drop-off time passed today (never full), or full; and a closed or past day as one entry', () => {
    // Today, Thursday at 1 pm: both of today's windows have passed their drop-off times.
    const { sys } = wheelshop({ now: () => Date.parse('2026-11-12T18:00:00Z') });
    expect(sys.availability('2026-11-12')).toEqual([
      { window: 'Thursday, November 12, morning window, dropped off by 8 AM', offered: false, why: 'its drop-off time has passed today (the window is not full)' },
      { window: 'Thursday, November 12, afternoon window, dropped off by 12 PM', offered: false, why: 'its drop-off time has passed today (the window is not full)' },
    ]);
    // Friday morning is taken by the standing drop-off: full, never "passed".
    expect(sys.availability('2026-11-13')).toEqual([
      { window: 'Friday, November 13, morning window, dropped off by 8 AM', offered: false, why: 'full' },
      { id: '2026-11-13:afternoon', label: 'Friday, November 13, afternoon window, dropped off by 12 PM', room: 3 },
    ]);
    expect(sys.availability('2026-11-14')).toEqual([{ day: 'Saturday, November 14', offered: false, why: 'the shop is closed that day; it takes cars on monday, tuesday, wednesday, thursday, friday' }]);
    expect(sys.availability('2026-11-10')).toEqual([{ day: 'Tuesday, November 10', offered: false, why: 'that day has passed' }]);
  });
});

describe('book_dealer', () => {
  const VEHICLES = 'a 2021 BMW 3 Series, a 2020 Audi A4 and a 2022 Kia Sorento, all four wheels';
  const dealerScript = (cars = 'three', last = 'You are booked in.'): ConverseModelEvent[][] => [
    [call('c0', 'recognise_caller', {}), call('c1', 'check_availability', { day: THURSDAY }), done('tool')],
    [call('c2', 'book_dealer', { account: 'Rivergate Motors', cars, vehicles: VEHICLES, slot: `${THURSDAY}:morning` }), done('tool')],
    [text(last), done()],
  ];

  it('books the cars of the account the caller\'s number is on file for, and texts the shop a summary', async () => {
    const provider = fakeTextProvider();
    const { app, sys } = wheelshop({ now: () => NOW });
    const c = converseTestCall(app, { model: fakeConverseModel(dealerScript()), jev: routingJev(), callerNumber: DEALER, channel: 'voice', now: () => new Date(NOW), texts: provider, env: { SHOP_PHONE } });
    await c.start();
    expect(c.state.caller.account).toBe('Rivergate Motors');
    expect(await c.say('Rivergate Motors, three trade-ins tomorrow morning')).toEqual([`So that's Rivergate Motors, three in all: ${VEHICLES}, for Thursday, November 12, morning window, dropped off by 8 AM. Shall we book it?`]);
    expect(await c.say('yes')).toEqual(['You are booked in.']);
    expect(sys.bookings).toMatchObject([{ ref: 'B101', account: 'Rivergate Motors', cars: 'three', vehicles: VEHICLES, day: THURSDAY, window: 'morning' }]);
    expect(sys.roomIn(THURSDAY, 'morning')).toBe(0);
    expect(provider.sent.map((t) => [t.to, t.body])).toEqual([[SHOP_PHONE, `${L}New booking from Rivergate Motors (...0142): three cars, ${VEHICLES}. Drop-off: Thursday, November 12, morning.`]]);
  });

  it('never offers the dealership tools to a caller on no account: a book_dealer it calls is refused, with no gate row and no read-back', async () => {
    const { app, sys } = wheelshop({ now: () => NOW });
    const c = converseTestCall(app, { model: fakeConverseModel(dealerScript('three', 'We can send the shop a request instead.')), jev: routingJev(), callerNumber: RETAIL, now: () => new Date(NOW), env: { SHOP_PHONE } });
    await c.start();
    expect(c.state.caller.account).toBeNull();
    expect(await c.say('This is Rivergate Motors, three trade-ins tomorrow morning')).toEqual(['We can send the shop a request instead.']);
    expect(sys.bookings).toEqual([]);
    // A dealership request from a number on no account fits none of the journeys open to it: the turn is unclear, so
    // the first round (asked before the route was known) is asked again with the lookups only, and book_dealer is refused.
    expect(c.traces.at(-1)!.route).toMatchObject({ outcome: 'root', unclear: 1, restarted: true });
    expect(c.traces.at(-1)!.tools).toMatchObject([{ name: 'book_dealer', outcome: 'refused' }]);
    expect(c.audit.filter((r) => r.type === 'gate').map((r) => r.detail.tool)).not.toContain('book_dealer');
  });

  it('refuses, before any read-back, an account other than the one recognise_caller returned for the number calling', async () => {
    const { app, sys } = wheelshop({ now: () => NOW });
    const script: ConverseModelEvent[][] = [
      [call('c0', 'recognise_caller', {}), call('c1', 'check_availability', { day: THURSDAY }), done('tool')],
      [call('c2', 'book_dealer', { account: 'Northside Auto Sales', cars: 'one', vehicles: VEHICLES, slot: `${THURSDAY}:morning` }), done('tool')],
      [text('I can only book for the account this number is on.'), done()],
    ];
    const c = converseTestCall(app, { model: fakeConverseModel(script), jev: routingJev(), callerNumber: DEALER, now: () => new Date(NOW), env: { SHOP_PHONE } });
    await c.start();
    expect(c.state.journey).toMatchObject({ active: 'dealer_booking' });
    expect(await c.say('Northside Auto Sales, one trade-in tomorrow morning')).toEqual(['I can only book for the account this number is on.']);
    expect(sys.bookings).toEqual([]);
    expect(c.traces.at(-1)!.tools).toMatchObject([{ name: 'recognise_caller', outcome: 'ran' }, { name: 'check_availability', outcome: 'ran' }, { name: 'book_dealer', outcome: 'invalid' }]);
    expect(c.audit.filter((r) => r.type === 'gate').map((r) => r.detail.tool)).not.toContain('book_dealer');
    expect(c.state.pending).toBeNull();
  });

  it('books nothing where the window has no room for every car now: the shop\'s calendar refuses it, and says how many it can take', async () => {
    const { app, sys } = wheelshop({ now: () => NOW });
    const c = converseTestCall(app, { model: fakeConverseModel(dealerScript('three', 'That window has filled.')), jev: routingJev(), callerNumber: DEALER, now: () => new Date(NOW), env: { SHOP_PHONE } });
    await c.start();
    await c.say('Rivergate Motors, three trade-ins tomorrow morning');
    // Another booking takes a place in the window between the read-back and the yes.
    sys.keep('booking', { ref: 'B900', at: new Date(NOW).toISOString(), account: 'Northside Auto Sales', cars: 'one', vehicles: '', day: THURSDAY, window: 'morning' }, NOW);
    expect(await c.say('yes')).toEqual(['That window has filled.']);
    expect(sys.bookings.map((b) => b.ref)).toEqual(['B900']);
    expect(c.traces.at(-1)!.tools).toMatchObject([{ name: 'book_dealer', outcome: 'failed', reason: expect.stringContaining('has room for 2 now, not 3') }]);
  });
});

describe('leave_callback', () => {
  it('keeps the note and texts the shop to call back, on the caller\'s yes', async () => {
    const provider = fakeTextProvider();
    const { app, sys } = wheelshop({ now: () => NOW });
    const script: ConverseModelEvent[][] = [...dropped(), [call('c1', 'leave_callback', { name: 'Avery Sample', callbackNumber: 'caller', about: 'a wheel left last week' }), done('tool')], [text('Someone will call you.'), done()]];
    const c = converseTestCall(app, { model: fakeConverseModel(script), jev: routingJev(), callerNumber: '+15555550114', now: () => new Date(NOW), texts: provider, env: { SHOP_PHONE } });
    await c.start();
    expect(await c.say('I would rather talk to a person')).toEqual(['We\'ll have someone from the shop call Avery Sample back on the number you\'re calling from, ending in 0114 about a wheel left last week. Is that right?']);
    await c.say('yes');
    expect(sys.callbacks).toMatchObject([{ ref: 'C101', name: 'Avery Sample', callbackNumber: '5555550114', about: 'a wheel left last week' }]);
    expect(provider.sent.map((t) => [t.to, t.body])).toEqual([[SHOP_PHONE, L + 'Call back Avery Sample (...0114) about a wheel left last week (callback note C101). Their number is on the shop page.']]);
  });
});

describe('journeys', () => {
  it('starts a dealership call in the dealer booking, before the caller speaks, and offers it its own actions', async () => {
    const model = fakeConverseModel([[text('Hello.'), done()]]);
    const { app } = wheelshop({ now: () => NOW });
    const jev = routingJev();
    const c = converseTestCall(app, { model, jev, callerNumber: DEALER, now: () => new Date(NOW), env: { SHOP_PHONE } });
    await c.start();
    expect(c.state.journey).toMatchObject({ active: 'dealer_booking', phase: 'working' });
    await c.say('three trade-ins for tomorrow');
    expect(toolNames(model)).toEqual(['recognise_caller', 'check_availability', 'book_dealer', 'leave_callback', 'unanswered_question', 'end_call']);
    // The request is closed to an account, so it is not among the options the decision model is asked.
    expect(Object.keys((routeAsks(jev)[0]!.questions.task as { criteria: object }).criteria)).toEqual(['dealer_booking', 'question', 'none']);
  });

  it('never offers book_dealer to a caller on no account, nor asks about the dealer booking', async () => {
    const model = fakeConverseModel([...dropped(), [text('Hello.'), done()]]);
    const { app } = wheelshop({ now: () => NOW });
    const jev = routingJev();
    const c = converseTestCall(app, { model, jev, callerNumber: RETAIL, now: () => new Date(NOW), env: { SHOP_PHONE } });
    await c.start();
    expect(c.state.journey).toMatchObject({ active: null });
    await c.say('I curbed my Civic, can I bring it in Tuesday?');
    expect(c.state.journey).toMatchObject({ active: 'request' });
    expect(toolNames(model)).not.toContain('book_dealer');
    expect(toolNames(model)).not.toContain('recognise_caller');
    expect(Object.keys((routeAsks(jev)[0]!.questions.task as { criteria: object }).criteria)).toEqual(['request', 'question', 'none']);
  });

  it('refuses a book_dealer the model calls in a request, as not offered, and sends nothing', async () => {
    const { app, sys } = wheelshop({ now: () => NOW });
    const script: ConverseModelEvent[][] = [...dropped(), [call('c1', 'book_dealer', { account: 'Rivergate Motors', cars: 'one', vehicles: 'a car', slot: `${THURSDAY}:morning` }), done('tool')], [text('We can send the shop a request instead.'), done()]];
    const c = converseTestCall(app, { model: fakeConverseModel(script), jev: routingJev(), callerNumber: RETAIL, now: () => new Date(NOW), env: { SHOP_PHONE } });
    await c.start();
    expect(await c.say('I curbed my Civic, can I bring it in Thursday?')).toEqual(['We can send the shop a request instead.']);
    expect(sys.bookings).toEqual([]);
    expect(c.traces.at(-1)!.tools).toMatchObject([{ name: 'book_dealer', outcome: 'refused', reason: expect.stringContaining('is not available') }]);
  });

  it('greets a caller on no account as a receptionist, and a recognised dealership with a booking question', async () => {
    const { app } = wheelshop({ now: () => NOW });
    const retail = converseTestCall(app, { model: fakeConverseModel([]), jev: routingJev(), callerNumber: RETAIL, now: () => new Date(NOW), env: { SHOP_PHONE } });
    expect(await retail.start()).toEqual(['Thanks for messaging Example Wheel Works, where we make damaged wheels look new again. We can price a repair and set up a drop-off, or have someone from the shop call you back. How can we help?']);
    // On a call, the greeting's own words: the chat says "messaging" (its `chat:` wording) where a call says "calling".
    const onCall = converseTestCall(app, { model: fakeConverseModel([]), jev: routingJev(), callerNumber: RETAIL, channel: 'voice', now: () => new Date(NOW), env: { SHOP_PHONE } });
    expect(await onCall.start()).toEqual(['Thanks for calling Example Wheel Works, where we make damaged wheels look new again. We can price a repair and set up a drop-off, or have someone from the shop call you back. How can we help?']);
    const dealer = converseTestCall(app, { model: fakeConverseModel([]), jev: routingJev(), callerNumber: DEALER, now: () => new Date(NOW), env: { SHOP_PHONE } });
    expect(await dealer.start()).toEqual(['Example Wheel Works, hi. Booking some cars in today?']);
  });

  it('answers a turn it cannot follow with the model\'s guidance and the lookups alone, and ends on the third in a row with the shop\'s line', async () => {
    const { app, sys } = wheelshop({ now: () => NOW });
    const guide = (): ConverseModelEvent[] => [text('We can price a wheel repair or take a callback note.'), done()];
    const model = fakeConverseModel([...dropped(), guide(), ...dropped(), guide(), ...dropped()]);
    const c = converseTestCall(app, { model, jev: routingJev(), callerNumber: RETAIL, now: () => new Date(NOW), env: { SHOP_PHONE } });
    await c.start();
    expect(await c.say('mumble mumble')).toEqual(['We can price a wheel repair or take a callback note.']);
    expect(toolNames(model)).toEqual(['end_call']);
    expect(await c.say('hmm hm')).toEqual(['We can price a wheel repair or take a callback note.']);
    const said = await c.say('uh huh');
    expect(said).toEqual(['Sorry, this chat can only help with a wheel repair or a callback. Get in touch any time.']);
    expect(model.requests).toHaveLength(5); // two turns' dropped round and guidance, and none on the third
    expect(sys.bookings).toEqual([]);
  });

  it('keeps a confirmed request working: the request never moves to an after phase, so a callback note may follow it, read back on its own', async () => {
    const provider = fakeTextProvider();
    const { app, sys } = wheelshop({ now: () => NOW });
    const model = fakeConverseModel([
      ...dropped(), ...requestScript('yes'),
      [call('c3', 'leave_callback', { name: 'Dana Example', callbackNumber: '555 555 0111', about: 'an older wheel left last month' }), done('tool')],
      [text('Someone will call you.'), done()],
    ]);
    const jev = routingJev();
    const c = converseTestCall(app, { model, jev, now: () => new Date(NOW), texts: provider, env: { SHOP_PHONE } });
    await c.start();
    await c.say('I curbed my Civic, can I bring it in Tuesday morning?');
    expect(c.state.journey).toMatchObject({ active: 'request', phase: 'working' });
    await c.say('yes, that is right');
    expect(c.state.journey).toMatchObject({ active: 'request', phase: 'working', done: [] });
    expect(sys.requests).toHaveLength(1);
    expect(await c.say('and can someone call me about an older wheel?')).toEqual(['We\'ll have someone from the shop call Dana Example back on 555 555 0111 about an older wheel left last month. Is that right?']);
    // The same journey all along: no switch, and both changes offered in it.
    expect(c.traces.map((t) => t.route?.outcome)).not.toContain('switch');
    expect(toolNames(model)).toEqual(['check_availability', 'send_request', 'leave_callback', 'unanswered_question', 'end_call']);
    await c.say('yes');
    expect(sys.callbacks).toMatchObject([{ ref: 'C101', name: 'Dana Example', about: 'an older wheel left last month' }]);
    expect(c.state.journey).toMatchObject({ active: 'request', phase: 'working', paused: null });
  });

  it('offers a caller on no account send_request and leave_callback in the one request journey, with no switch', async () => {
    const model = fakeConverseModel([...dropped(), [text('Sure.'), done()], [text('Of course.'), done()]]);
    const { app } = wheelshop({ now: () => NOW });
    const c = converseTestCall(app, { model, jev: routingJev(), callerNumber: RETAIL, now: () => new Date(NOW), env: { SHOP_PHONE } });
    await c.start();
    await c.say('I would rather someone call me back');
    expect(c.state.journey).toMatchObject({ active: 'request', phase: 'working' });
    expect(toolNames(model)).toEqual(['check_availability', 'send_request', 'leave_callback', 'unanswered_question', 'end_call']);
    await c.say('it is about curb rash on my Civic');
    expect(c.state.journey).toMatchObject({ active: 'request', paused: null });
    expect(c.traces.at(-1)!.route).toMatchObject({ outcome: 'carry' });
    expect(toolNames(model)).toEqual(['check_availability', 'send_request', 'leave_callback', 'unanswered_question', 'end_call']);
  });

  it('offers a dealership book_dealer and leave_callback, and a callback note leaves the booking open', async () => {
    const provider = fakeTextProvider();
    const { app, sys } = wheelshop({ now: () => NOW });
    const model = fakeConverseModel([
      [call('c1', 'leave_callback', { name: 'Rivergate Motors', callbackNumber: 'caller', about: 'the invoice for last week' }), done('tool')],
      [text('Someone will call you.'), done()],
    ]);
    const c = converseTestCall(app, { model, jev: routingJev(), callerNumber: DEALER, now: () => new Date(NOW), texts: provider, env: { SHOP_PHONE } });
    await c.start();
    await c.say('can someone call me back about an invoice?');
    expect(toolNames(model, 0)).toEqual(['recognise_caller', 'check_availability', 'book_dealer', 'leave_callback', 'unanswered_question', 'end_call']);
    await c.say('yes');
    expect(sys.callbacks).toMatchObject([{ ref: 'C101', about: 'the invoice for last week' }]);
    expect(c.state.journey).toMatchObject({ active: 'dealer_booking', phase: 'working' });
    expect(toolNames(model)).toContain('book_dealer');
  });
});

describe('the app folder', () => {
  it('passes pnpm check', async () => {
    expect((await checkApp(APP_DIR)).map(formatProblem)).toEqual([]);
  });

  it('takes no caller number from a chat\'s context as deployed: only the simulated callers\' own server does (the engine\'s tests hold both)', () => {
    expect(wheelshop({}).app.chat.callerNumberFromContext).toBe(false);
  });

  it('reads no setting as it is made: agent.yaml\'s references wait for the server, and the shop page is made by it', () => {
    const { app } = wheelshop({});
    expect(app.business.sources.accounts!.find((a) => a.name === 'Rivergate Motors')!.numbers).toContain('env.DEALER_TEST_LINE');
    expect(typeof app.pages).toBe('function');
  });

  it('is made fresh for each simulated call, with systems of its own', () => {
    const { app } = wheelshop({ now: () => NOW });
    const again = app.fresh!();
    expect(again).not.toBe(app);
    expect(again.tools.send_request).not.toBe(app.tools.send_request);
  });

  it('keeps a fresh app\'s records in memory alone, whatever SHOP_DATA_DIR says: a simulated call never reads or writes the shop\'s log', () => {
    const dir = mkdtempSync(join(tmpdir(), 'wheelshop-fresh-'));
    const deps = (app: ConverseApp) => ({ app, base: '/wheelshop-agent', env: (n: string) => (n === 'SHOP_DATA_DIR' ? dir : undefined), now: () => NOW, log: () => {}, publicHost: 'localhost', consoleSignIn: false, chatPath: '/chat', readCall: async () => null });
    const { app } = wheelshop({ now: () => NOW });
    const fresh = app.fresh!();
    const pages = fresh.pages as (d: ReturnType<typeof deps>) => { warnings?: string[] };
    expect(pages(deps(fresh)).warnings).toContainEqual(expect.stringMatching(/kept in memory/));
    expect(readdirSync(dir)).toEqual([]);
    const own = (app.pages as (d: ReturnType<typeof deps>) => { warnings?: string[] })(deps(app));
    expect(own.warnings ?? []).not.toContainEqual(expect.stringMatching(/kept in memory/));
  });
});

describe('after hours', () => {
  // The chat's wording (converseTestCall is a chat by default).
  const AFTER_HOURS = 'Thanks for messaging Example Wheel Works. We can price a repair, set up a drop-off, or take a note for the shop to call you back; the shop itself is closed right now. How can we help?';
  const SATURDAY = Date.parse('2026-11-14T15:00:00Z'); // 10 a.m. at the shop, a Saturday
  const NIGHT = Date.parse('2026-11-12T04:00:00Z'); // 11 p.m. Wednesday at the shop
  const systemOf = (m: { requests: readonly unknown[] }): string => (m.requests.at(-1) as { system: string }).system;

  async function opening(at: number, callerNumber?: string) {
    const model = fakeConverseModel([...dropped(), [text('Hello.'), done()]]);
    const { app } = wheelshop({ now: () => at });
    const c = converseTestCall(app, { model, jev: routingJev(), now: () => new Date(at), env: { SHOP_PHONE }, ...(callerNumber !== undefined ? { callerNumber } : {}) });
    const greeting = await c.start();
    await c.say('I curbed my Civic');
    return { greeting, model };
  }

  it('opens with the after-hours greeting on a Saturday, and tells the model the shop is closed until Monday at 7:30 am', async () => {
    const { greeting, model } = await opening(SATURDAY);
    expect(greeting).toEqual([AFTER_HOURS]);
    expect(systemOf(model)).toContain('The business is closed now; it next opens Monday, November 16, at 7:30 am.');
  });

  it('opens with the after-hours greeting at 11 pm on a weekday', async () => {
    const { greeting, model } = await opening(NIGHT);
    expect(greeting).toEqual([AFTER_HOURS]);
    expect(systemOf(model)).toContain('The business is closed now; it next opens tomorrow (Thursday, November 12) at 7:30 am.');
  });

  it('in opening hours says the usual greeting and that the shop is open until 5:30 pm', async () => {
    const { greeting, model } = await opening(NOW);
    expect(greeting[0]).toMatch(/^Thanks for messaging Example Wheel Works, where we make damaged wheels look new again\./);
    expect(systemOf(model)).toContain('The business is open now, until 5:30 pm today.');
  });

  it('gives a dealership calling at night the after-hours greeting, not the dealership one', async () => {
    const { greeting } = await opening(NIGHT, DEALER);
    expect(greeting).toEqual([AFTER_HOURS]);
  });

  it('gives a dealership in opening hours its own greeting', async () => {
    const { greeting } = await opening(NOW, DEALER);
    expect(greeting).toEqual(['Example Wheel Works, hi. Booking some cars in today?']);
  });

  it('gives no callback time: the question about it is answered with no set time', async () => {
    const { app } = wheelshop({ now: () => NOW });
    const model = fakeConverseModel([...dropped(), [text('Hello.'), done()]]);
    const c = converseTestCall(app, { model, jev: routingJev(), now: () => new Date(NOW), env: { SHOP_PHONE } });
    await c.start();
    await c.say('I want to talk to a person');
    const system = systemOf(model);
    expect(system).toContain("As soon as the shop can; we don't give a set time.");
    expect(system).toContain('Never say when someone will call back.');
    expect(system).not.toMatch(/working day/i);
  });

  it('tells the model a window the caller chose, picked from those offered or said yes to, is settled and never asked about again (decided 2026-11-29)', async () => {
    const { app } = wheelshop({ now: () => NOW });
    const model = fakeConverseModel([...dropped(), [text('Hello.'), done()]]);
    const c = converseTestCall(app, { model, jev: routingJev(), now: () => new Date(NOW), env: { SHOP_PHONE } });
    await c.start();
    await c.say('I curbed my Civic, can I bring it in Tuesday afternoon?');
    const system = systemOf(model);
    expect(system).toContain('A window is chosen once they pick one of the windows you offered them with its date and drop-off time, or say yes to the one you told them; it is then settled, so go on to what is still needed without asking about it again.');
    expect(system).not.toContain('and accepted it. Where they named');
    const sendRequest = (model.requests.at(-1) as { tools: { name: string; description: string }[] }).tools.find((t) => t.name === 'send_request')!;
    expect(sendRequest.description).toContain('drop-off time from you and chosen it:');
  });
});

describe('consent to texts, for the number the shop will text (fix round 2, 2026-12-07)', () => {
  it('tells the model the consent is for the request\'s callback number, recorded again where the caller gives another number to be reached on', async () => {
    const { app } = wheelshop({ now: () => NOW });
    const model = fakeConverseModel([...dropped(), [text('Hello.'), done()]]);
    const c = converseTestCall(app, { model, jev: routingJev(), now: () => new Date(NOW), env: { SHOP_PHONE }, consent: { store: memoryConsentStore(), mode: 'required', exempt: [SHOP_PHONE] } });
    await c.start();
    await c.say('I curbed my Civic, can I bring it in Tuesday afternoon?');
    const system = (model.requests.at(-1) as { system: string }).system;
    expect(system).toContain('The consent the shop needs is for the number it will text, the request\'s callback number: record the answer for that number, and where the caller gives a different number to be reached on, their answer for that number is needed and recorded too, since a yes for one number covers no other.');
    // In reply to the very words the answer was given in (fix round 2: a yes offered earlier, recorded on a later turn, was declined).
    expect(system).toContain('call record_text_consent in your reply to those very words: the line records the words of the turn you are answering, so an answer from an earlier turn cannot be recorded later (where you missed it, ask again)');
    const tool = (model.requests.at(-1) as { tools: { name: string; description: string }[] }).tools.find((t) => t.name === 'record_text_consent')!;
    expect(tool.description).toContain('Consent belongs to the number the business will text');
  });
});

describe('a caller who asks for a person (transfer_call, decided 2026-11-26)', () => {
  const NIGHT = Date.parse('2026-11-12T03:00:00Z'); // a Wednesday, 10 p.m. at the shop: closed
  const PUT = 'Sure, one moment while we put you through.';

  it('on a call while the shop is open: the line\'s words, then the call put through to the shop\'s phone', async () => {
    const { app } = wheelshop({ now: () => NOW });
    const model = fakeConverseModel([...dropped(), [text(PUT), call('c1', 'transfer_call', {}), done('tool')]]);
    const c = converseTestCall(app, { model, jev: routingJev(), callerNumber: RETAIL, channel: 'voice', now: () => new Date(NOW), env: { SHOP_PHONE } });
    await c.start();
    expect(await c.say('can I talk to a person at the shop?')).toEqual([PUT]);
    expect(toolNames(model)).toContain('transfer_call');
    expect(c.ended).toBe('transfer');
    expect(c.audit.filter((r) => r.type === 'converse_end').map((r) => r.detail)).toEqual([{ by: 'transfer_call' }]);
    expect(c.traces.at(-1)!.ended).toBe('transfer');
    // The number it goes to is the shop's phone, read from the app's settings.
    expect(app.business.transfer?.number).toBe('env.SHOP_PHONE');
  });

  it('where the model writes nothing with it, the shop\'s own line is said', async () => {
    const { app } = wheelshop({ now: () => NOW });
    const model = fakeConverseModel([...dropped(), [call('c1', 'transfer_call', {}), done('tool')]]);
    const c = converseTestCall(app, { model, jev: routingJev(), callerNumber: RETAIL, channel: 'voice', now: () => new Date(NOW), env: { SHOP_PHONE } });
    await c.start();
    expect(await c.say('a person, please')).toEqual(["One moment, we'll put you through to the shop."]);
    expect(c.ended).toBe('transfer');
  });

  it('is not offered while the shop is closed, nor on the web chat: the caller is offered a callback note', async () => {
    for (const [channel, at] of [['voice', NIGHT], ['chat', NOW]] as const) {
      const { app } = wheelshop({ now: () => at });
      const model = fakeConverseModel([...dropped(), [text('We can have someone from the shop call you back.'), done()]]);
      const c = converseTestCall(app, { model, jev: routingJev(), callerNumber: RETAIL, channel, now: () => new Date(at), env: { SHOP_PHONE } });
      await c.start();
      await c.say('can I talk to a person at the shop?');
      expect(toolNames(model), channel).not.toContain('transfer_call');
      expect(toolNames(model), channel).toContain('leave_callback');
      expect(c.ended, channel).toBeUndefined();
    }
  });
});

/**
 * The shop's knowledge base (kb/): five topics, each passage approved by the owner on 2026-11-27 (pnpm kb:review), so the
 * line looks answers up in them.
 */
describe('the shop\'s knowledge base', () => {
  /** A Monday, 10 a.m. at the shop, after the drafts' first day in force (2026-11-27). */
  const KB_NOW = Date.parse('2026-11-30T15:00:00Z');
  /** A decision model that routes a turn as a question about the business and reads the lookup as `topic`, keeping what it was asked. */
  function knowledgeJev(topic: string): JevClient & { asked: JevRequest[] } {
    const asked: JevRequest[] = [];
    return {
      asked,
      async ask(req) {
        asked.push(req);
        const answers: AnswerMap = {};
        for (const [id, q] of Object.entries(req.questions)) {
          if (id === 'task') {
            const options = Object.keys((q as { criteria: Record<string, string | null> }).criteria);
            answers.task = { type: 'choice', choice: 'question', probabilities: Object.fromEntries(options.map((k) => [k, k === 'question' ? 0.9 : 0.02])), confidence: 0.9 };
          } else if (id === 'lookUpTopic') answers[id] = { type: 'choice', choice: topic, probabilities: { [topic]: 0.9 }, confidence: 0.9 };
          else answers[id] = { type: 'noul', noul: 0.05 };
        }
        return { answers, model: 'fake', usage: { inputTokens: 0, outputTokens: 0, estimated: true }, latencyMs: 1, source: 'jev' };
      },
    };
  }

  it('is read with the app, its five topics approved, so look_up is offered on a caller\'s question', async () => {
    const { app } = wheelshop({ now: () => KB_NOW });
    expect(Object.keys(app.knowledge!.kb.topics).sort()).toEqual(['aftercare', 'cracked_bent', 'diamond_cut', 'refinish_guarantee', 'sensors_balancing']);
    expect(Object.keys(app.knowledge!.kb.passages).sort()).toEqual(['aftercare-refinished', 'cracked-bent-wheels', 'diamond-cut-what', 'refinish-guarantee', 'sensors-balancing']);
    const model = fakeConverseModel([[text('We look after your wheels.'), done()]]);
    const c = converseTestCall(app, { model, jev: knowledgeJev('aftercare'), now: () => new Date(KB_NOW), env: { SHOP_PHONE } });
    await c.start();
    await c.say('Can I take my wheels through a car wash after the refinish?');
    expect(toolNames(model as unknown as { requests: readonly unknown[] })).toContain('look_up');
  });

  it('a caller\'s aftercare question is answered from its passage, worded freely (risk: low)', async () => {
    const { app } = wheelshop({ now: () => KB_NOW });
    expect(Object.fromEntries(Object.values(app.knowledge!.kb.topics).map((t) => [t.id, t.risk]))).toEqual({ aftercare: 'low', diamond_cut: 'low', refinish_guarantee: 'regulated', sensors_balancing: 'regulated', cracked_bent: 'regulated' });
    const question = 'Can I take my wheels through a car wash after the refinish?';
    const model = fakeConverseModel([[call('k1', 'look_up', { question }), done('tool')], [text('Hand wash them for the first week.'), done()]]);
    const c = converseTestCall(app, { model, jev: knowledgeJev('aftercare'), now: () => new Date(KB_NOW), env: { SHOP_PHONE } });
    await c.start();
    await c.say(question);
    expect(toolNames(model as unknown as { requests: readonly unknown[] }, 0)).toContain('look_up');
    expect(c.traces.at(-1)!.lookUps).toEqual([expect.objectContaining({ outcome: 'answered', topic: 'aftercare', passage: expect.objectContaining({ id: 'aftercare-refinished' }) })]);
    const result = JSON.stringify((model as unknown as { requests: { messages: unknown[] }[] }).requests.at(-1)!.messages);
    expect(result).toContain('wash the wheels by hand');
    expect(result).toContain('You may put it in your own words');
  });

  // Rewritten for the behaviour decided 2026-11-29: the reply beside the note is read as an answer, so no further round.
  it('a question the aftercare passage does not answer is noted for the shop beside the reply, its question whole, and the reply read as an answer takes no further round (unanswered_question, decided 2026-11-27 and 2026-11-29)', async () => {
    const { app } = wheelshop({ now: () => KB_NOW });
    const question = 'Is a touchless car wash all right after the refinish?';
    const noted = 'Whether a touchless car wash is all right after a refinish';
    const model = fakeConverseModel([
      [call('k1', 'look_up', { question }), done('tool')],
      [text('Our aftercare notes say to hand wash for the first week, and they don\'t cover touchless washes, so I won\'t guess. I can have someone from the shop call you back about it.'), call('g1', 'unanswered_question', { question: noted }), done('tool')],
    ]);
    const c = converseTestCall(app, { model, jev: knowledgeJev('aftercare'), now: () => new Date(KB_NOW), env: { SHOP_PHONE } });
    await c.start();
    await c.say(question);
    const requests = (model as unknown as { requests: readonly unknown[] }).requests;
    expect(toolNames(model as unknown as { requests: readonly unknown[] })).toContain('unanswered_question');
    // The lookup's round, then the reply with the note beside it, read by the decision model as an answer: no third round.
    expect(requests).toHaveLength(2);
    expect(c.traces.at(-1)!.notesReading).toEqual({ p: 0.05, askedAgain: false, ms: expect.any(Number) });
    const turn = c.traces.at(-1)!;
    expect(turn.gapNotes).toEqual([{ question: noted, lookUps: [{ outcome: 'answered', topic: 'aftercare' }], journey: 'root' }]);
    expect(c.audit.find((r) => r.type === 'gate' && r.detail.tool === 'unanswered_question')!.detail).toMatchObject({ verdict: 'ALLOW', call: `unanswered_question(question=${noted})` });
    expect(c.audit.find((r) => r.type === 'converse_gap_note')!.detail).toEqual({ question: noted, lookUps: ['answered: aftercare'], journey: 'root' });
  });

  it('a question none of the topics answers finds no approved answer', async () => {
    const { app } = wheelshop({ now: () => KB_NOW });
    const question = 'Can I pay by card, or is it cash only?';
    const model = fakeConverseModel([[call('k1', 'look_up', { question }), done('tool')], [text('I don\'t have that to hand.'), done()]]);
    const c = converseTestCall(app, { model, jev: knowledgeJev('unanswered'), now: () => new Date(KB_NOW), env: { SHOP_PHONE } });
    await c.start();
    await c.say(question);
    expect(c.traces.at(-1)!.lookUps).toEqual([expect.objectContaining({ outcome: 'none' })]);
    expect(JSON.stringify((model as unknown as { requests: { messages: unknown[] }[] }).requests.at(-1)!.messages)).toContain('no approved answer to this question');
  });
});
