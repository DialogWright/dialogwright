import { describe, expect, it } from 'vitest';
import { agentBusinessProblems } from './business/load';
import { AGREES_TO_TEXTS, CONSENT_NUMBER_ABOUT, RECORD_TEXT_CONSENT_ABOUT, CONSENT_AT, consentAsked, consentDraftOf, consentResult, consentStatus, numberSaidByCaller, RECORD_TEXT_CONSENT, sayLineHeard, textConsentOn, textConsentSpec } from './consent';
import { policyOf } from './policy';

/**
 * The runtime's record of a caller's answer about texts (record_text_consent, decided 2026-12-07): its status from the
 * model's answer and the decision model's reading, the question as the caller heard it, and the record the store keeps.
 */

const BUSINESS = `business:
  name: Example Menders
  about: We mend small household items.
  hours: Weekdays, 9 to 5.
priceCaveat: { en: The final price is confirmed once the item has been seen. }
persona: { style: Calm. }
lines:
  greeting: { en: "Example Menders, how can I help?" }
  closing: { en: "Goodbye." }
  recovery: { en: "Sorry?" }
  handoff: { en: "A person will call you back." }
model: { default: "anthropic:claude-haiku-5-5" }
actions:
  check_availability:
    about: List the free windows on a day.
    kind: lookup
    params:
      day: { type: date, about: The day. }
`;

describe('the decision model\'s question', () => {
  it('takes an answer offered unasked as agreement: its no is a refusal or another answer, never that the line did not ask (fix round 1, 2026-12-07)', () => {
    const q = AGREES_TO_TEXTS.agreesToTexts as { criteria: Record<string, string> };
    expect(q.criteria.false).not.toMatch(/not asked/i);
    expect(q.criteria.false).toMatch(/declines texts/);
  });
});

describe('the action\'s description', () => {
  it('says consent belongs to the number that will be texted, so another number the caller gives to be reached on is a record of its own (fix round 2, 2026-12-07)', () => {
    expect(RECORD_TEXT_CONSENT_ABOUT).toContain('Consent belongs to the number the business will text: record the answer for that number, and where the caller gives another number to be texted or reached on, their answer for it is a record of its own, since an answer for one number covers no other.');
    expect(CONSENT_NUMBER_ABOUT).toContain('the number the business will text');
    // Recorded in reply to the words the answer was given in: a yes from an earlier turn, recorded later, reads as no answer.
    expect(RECORD_TEXT_CONSENT_ABOUT).toContain('an answer from an earlier turn cannot be recorded later, so where you missed it, ask again');
  });
});

describe('consentStatus', () => {
  it('is granted only where the model said yes and the reading is at the bar or above', () => {
    expect(consentStatus('yes', CONSENT_AT)).toBe('granted');
    expect(consentStatus('yes', 0.95)).toBe('granted');
    // The bar is 0.6 (fix round 1, 2026-12-07, chosen on 97 labelled readings): clear yeses read 0.66 and 0.69 were declined at 0.7.
    expect(CONSENT_AT).toBe(0.6);
    expect(consentStatus('yes', 0.66)).toBe('granted');
    expect(consentStatus('yes', 0.59)).toBe('declined');
    expect(consentStatus('no', 0.95)).toBe('declined');
    expect(consentStatus('no', 0.1)).toBe('declined');
    expect(consentStatus('yes', null)).toBe('declined');
  });
});

describe('consentAsked: the question as the caller heard it', () => {
  const SENT = 'May we text you updates about your visit?';
  it('in a chat, the reply as shown', () => {
    expect(consentAsked('chat', SENT, undefined)).toEqual({ text: SENT });
  });
  it('on a call, the carrier\'s report where it came, else the whole reply as sent', () => {
    expect(consentAsked('voice', SENT, { text: 'May we text you', spokeBefore: false, reported: true })).toEqual({ text: 'May we text you', heardReported: true });
    expect(consentAsked('voice', SENT, { text: 'May we', spokeBefore: false })).toEqual({ text: SENT, heardReported: false });
    expect(consentAsked('voice', SENT, undefined)).toEqual({ text: SENT, heardReported: false });
  });
  it('on a call, nothing where the caller spoke before the reply began', () => {
    expect(consentAsked('voice', SENT, { text: null, spokeBefore: true })).toEqual({ text: '', heardReported: false, spokeBefore: true });
  });
});

describe('consentDraftOf', () => {
  it('keeps the runtime\'s words, the source by channel, and the evidence', () => {
    const d = consentDraftOf({ app: 'menders', number: '+15555550142', channel: 'voice', asked: { text: 'May we text you?', heardReported: true }, answered: 'Yes please.', read: { callId: 'call-1', turn: 3, modelAnswer: 'yes', reading: 0.9, said: 'Msg and data rates may apply. Reply STOP to opt out.' } });
    expect(d).toEqual({
      app: 'menders', number: '+15555550142', status: 'granted', source: 'voice', asked: 'May we text you?', answered: 'Yes please.',
      evidence: { callId: 'call-1', turn: 3, modelAnswer: 'yes', reading: 0.9, heardReported: true, said: 'Msg and data rates may apply. Reply STOP to opt out.' },
    });
  });
  it('a reading that failed is declined, with why', () => {
    const d = consentDraftOf({ app: 'menders', number: '+15555550142', channel: 'chat', asked: { text: 'May we text you?' }, answered: 'yes', read: { callId: 'chat-1', turn: 1, modelAnswer: 'yes', reading: null, why: 'late' } });
    expect(d.status).toBe('declined');
    expect(d.source).toBe('chat');
    expect(d.evidence).toEqual({ callId: 'chat-1', turn: 1, modelAnswer: 'yes', readingFailed: 'late' });
  });
});

describe('the action', () => {
  it('a lookup with answer (yes or no) and number (a phone), the number recorded by its last four', () => {
    const spec = textConsentSpec();
    expect(spec.kind).toBe('lookup');
    expect(spec.params.answer).toMatchObject({ type: 'choice', options: ['yes', 'no'] });
    expect(spec.params.number).toMatchObject({ type: 'phone' });
    expect(spec.audit).toEqual({ answer: 'keep', number: 'last4' });
  });
  it('the decision model is asked one noul question', () => {
    expect(Object.keys(AGREES_TO_TEXTS)).toEqual(['agreesToTexts']);
    expect(AGREES_TO_TEXTS.agreesToTexts!.type).toBe('noul');
  });
  it('the model is told one short fact', () => {
    expect(consentResult('granted', 'yes', undefined)).toBe('Recorded: the caller agreed to texts.');
    expect(consentResult('declined', 'no', undefined)).toBe('Recorded: no consent to texts.');
    expect(consentResult('declined', 'yes', undefined)).toMatch(/^Recorded: no consent to texts\. /);
  });
});

describe('agent.yaml: texts.consent', () => {
  const yaml = (t: string): ReturnType<typeof agentBusinessProblems> => agentBusinessProblems(`${BUSINESS}${t}`);
  it('record is on or off, off by default; say is a line in English', () => {
    expect(yaml('').value!.texts).toBeUndefined();
    expect(yaml('texts: { consent: {} }\n').value!.texts).toEqual({ consent: { record: 'off' } });
    expect(yaml('texts: { consent: { record: on, say: { en: "Reply STOP to opt out." } } }\n').value!.texts).toEqual({ consent: { record: 'on', say: { en: 'Reply STOP to opt out.' } } });
    expect(yaml('texts: { consent: { record: maybe } }\n').problems.map((p) => p.path)).toContain('texts.consent.record');
  });
  it('in the gate only where record is on', () => {
    expect(textConsentOn(yaml('').value!)).toBe(false);
    expect(policyOf(yaml('').value!).source.actions).not.toHaveProperty(RECORD_TEXT_CONSENT);
    const on = yaml('texts: { consent: { record: on } }\n').value!;
    expect(textConsentOn(on)).toBe(true);
    expect(policyOf(on).source.actions).toHaveProperty(RECORD_TEXT_CONSENT);
  });
  it('refuses an app action named record_text_consent: it is the runtime\'s own', () => {
    const r = agentBusinessProblems(BUSINESS.replace('actions:\n', 'actions:\n  record_text_consent:\n    about: Something else.\n    kind: lookup\n    params: {}\n'));
    expect(r.value).toBeUndefined();
    expect(r.problems.map((p) => p.message)).toContain('"record_text_consent" is the runtime\'s own action');
  });
});

describe('numberSaidByCaller', () => {
  it('a +1 number by its ten digits or its eleven, among one turn\'s digits; another number never', () => {
    expect(numberSaidByCaller('+15555550199', ['5555550199'])).toBe(true);
    expect(numberSaidByCaller('+15555550199', ['2', '15555550199'])).toBe(true);
    expect(numberSaidByCaller('+15555550199', ['5555550198'])).toBe(false);
    expect(numberSaidByCaller('+15555550199', [])).toBe(false);
    expect(numberSaidByCaller('+445555550199', ['445555550199'])).toBe(true);
  });
});

describe('sayLineHeard', () => {
  const SAY = 'Reply STOP to stop.';
  it('whole where the caller did not cut in; cut where they spoke before it, or cut in before it all played; unknown with no account', () => {
    expect(sayLineHeard(SAY, { cutIn: false, text: `Great. ${SAY}`, spokeBefore: false, reported: true })).toEqual({ heard: 'whole', reported: true });
    expect(sayLineHeard(SAY, { cutIn: false, text: 'Great.', spokeBefore: false })).toEqual({ heard: 'whole', reported: false });
    expect(sayLineHeard(SAY, { cutIn: true, text: 'Great. Reply STOP', spokeBefore: false, reported: true })).toEqual({ heard: 'cut', reported: true });
    expect(sayLineHeard(SAY, { cutIn: true, text: `Great.  reply stop to stop.`, spokeBefore: false, reported: true })).toEqual({ heard: 'whole', reported: true });
    expect(sayLineHeard(SAY, { cutIn: false, text: null, spokeBefore: true })).toEqual({ heard: 'cut', reported: false });
    expect(sayLineHeard(SAY, { cutIn: true, text: null, spokeBefore: false })).toEqual({ heard: 'unknown', reported: false });
    expect(sayLineHeard(SAY, undefined)).toEqual({ heard: 'unknown', reported: false });
  });
});
