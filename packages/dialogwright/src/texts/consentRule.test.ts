import { describe, expect, it } from 'vitest';
import { fakeTextProvider, recordingTexts, TextKeys, TextLimits } from './record';
import { memoryConsentStore, type ConsentStore } from './consent';
import { DEFAULT_TEXT_LIMITS, textConsentSettings } from './settings';
import { consentKeyword } from './consentKeyword';
import type { TextRecord } from './types';

/** The rule at the sender (TEXT_CONSENT), and the keywords a text that comes in may be. Never a real provider. */

const NUMBER = '+15555550177';
const FROM = '+15555550100';
const DESK = '+15555550190';

function sender(mode: 'record' | 'required', store: ConsentStore, exempt: string[] = []) {
  const provider = fakeTextProvider();
  const records: TextRecord[] = [];
  const texts = recordingTexts(provider, FROM, new TextKeys(), (r) => records.push(r), new TextLimits(DEFAULT_TEXT_LIMITS), { mode, app: 'shop', store, exempt });
  return { provider, records, texts };
}

const grant = (store: ConsentStore, status: 'granted' | 'revoked' | 'declined' = 'granted', number = NUMBER): void => {
  store.append({ app: 'shop', number, status, source: 'web', asked: 'a', answered: 'b', evidence: {} }, Date.UTC(2026, 11, 7, 12));
};

describe('TEXT_CONSENT at the sender', () => {
  it('required refuses a number with no consent, and records it', async () => {
    const { provider, records, texts } = sender('required', memoryConsentStore());
    const r = await texts.send({ to: NUMBER, body: 'hello' });
    expect(r).toEqual({ id: null, status: 'no-consent', error: 'no consent on record' });
    expect(provider.sent).toEqual([]);
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ direction: 'sent', number: '...0177', status: 'no-consent', error: 'no consent on record' });
  });

  it('required sends to a number whose latest is granted, and not after a STOP or a decline', async () => {
    const store = memoryConsentStore();
    const { provider, texts } = sender('required', store);
    grant(store);
    expect((await texts.send({ to: '(555) 555-0177'.replace('(555) 555-0177', '+1 555 555 0177'), body: 'a' })).status).toBe('queued');
    grant(store, 'revoked');
    expect((await texts.send({ to: NUMBER, body: 'b' })).status).toBe('no-consent');
    grant(store, 'granted');
    expect((await texts.send({ to: NUMBER, body: 'c' })).status).toBe('queued');
    grant(store, 'declined');
    expect((await texts.send({ to: NUMBER, body: 'd' })).status).toBe('no-consent');
    expect(provider.sent.map((s) => s.body)).toEqual(['a', 'c']);
  });

  it('exempt numbers are sent to without consent', async () => {
    const { provider, texts } = sender('required', memoryConsentStore(), [DESK]);
    expect((await texts.send({ to: DESK, body: 'fwd' })).status).toBe('queued');
    expect(provider.sent).toHaveLength(1);
  });

  it('a number that is no number has no consent, and a store that throws is no consent', async () => {
    const broken: ConsentStore = { append: () => { throw new Error('x'); }, history: () => [], latest: () => { throw new Error('torn line'); } };
    const a = sender('required', broken);
    expect(await a.texts.send({ to: NUMBER, body: 'x' })).toMatchObject({ status: 'no-consent', error: 'consent store unreadable' });
    const b = sender('required', memoryConsentStore());
    expect((await b.texts.send({ to: 'abc', body: 'x' })).status).toBe('no-consent');
  });

  it('a refused text is not kept under its key: the same key is asked again once consent is recorded', async () => {
    const store = memoryConsentStore();
    const { texts } = sender('required', store);
    expect((await texts.send({ to: NUMBER, body: 'x', key: 'k' })).status).toBe('no-consent');
    grant(store);
    expect((await texts.send({ to: NUMBER, body: 'x', key: 'k' })).status).toBe('queued');
  });

  it('consent is checked before the abuse limits: a refused text is not counted', async () => {
    const store = memoryConsentStore();
    const provider = fakeTextProvider();
    const limits = new TextLimits({ ...DEFAULT_TEXT_LIMITS, perNumber: 1 });
    const texts = recordingTexts(provider, FROM, new TextKeys(), () => {}, limits, { mode: 'required', app: 'shop', store, exempt: [] });
    await texts.send({ to: NUMBER, body: 'x' });
    grant(store);
    expect((await texts.send({ to: NUMBER, body: 'y' })).status).toBe('queued');
  });

  it('record keeps STOP but sends as before', async () => {
    const { provider, texts } = sender('record', memoryConsentStore());
    expect((await texts.send({ to: NUMBER, body: 'x' })).status).toBe('queued');
    expect(provider.sent).toHaveLength(1);
  });

  it('off changes nothing: no consent option, a send goes', async () => {
    const provider = fakeTextProvider();
    const texts = recordingTexts(provider, FROM, new TextKeys(), () => {});
    expect((await texts.send({ to: NUMBER, body: 'x' })).status).toBe('queued');
  });
});

describe('numbers held after a STOP that could not be kept', () => {
  it('a held number is refused under required whatever the store says, until it is let go', async () => {
    const store = memoryConsentStore();
    grant(store);
    const held = new Set<string>();
    const provider = fakeTextProvider();
    const texts = recordingTexts(provider, FROM, new TextKeys(), () => {}, null, { mode: 'required', app: 'shop', store, exempt: [], held });
    expect((await texts.send({ to: NUMBER, body: 'a' })).status).toBe('queued');
    held.add(NUMBER);
    expect((await texts.send({ to: NUMBER, body: 'b' })).status).toBe('no-consent');
    held.delete(NUMBER);
    expect((await texts.send({ to: NUMBER, body: 'c' })).status).toBe('queued');
  });
});

describe('the settings', () => {
  it('TEXT_CONSENT defaults to off; record and required need TEXT_CONSENT_DIR', () => {
    expect(textConsentSettings({})).toEqual({ mode: 'off', dir: null });
    expect(textConsentSettings({ TEXT_CONSENT: 'required', TEXT_CONSENT_DIR: '/var/consent' })).toEqual({ mode: 'required', dir: '/var/consent' });
    expect(() => textConsentSettings({ TEXT_CONSENT: 'record' })).toThrow(/TEXT_CONSENT_DIR/);
    expect(() => textConsentSettings({ TEXT_CONSENT: 'yes' })).toThrow(/TEXT_CONSENT is off, record or required/);
  });

  it('refuses a TEXT_CONSENT_DIR that is not an absolute path, naming the fix (final review, 2026-12-07)', () => {
    for (const dir of ['consent', './consent', '../data/consent', '~/consent']) {
      expect(() => textConsentSettings({ TEXT_CONSENT: 'required', TEXT_CONSENT_DIR: dir })).toThrow(/TEXT_CONSENT_DIR .* is not an absolute path: write the folder's whole path/);
    }
    // With TEXT_CONSENT off, the folder is not read, so it is not refused.
    expect(textConsentSettings({ TEXT_CONSENT: 'off', TEXT_CONSENT_DIR: 'consent' }).mode).toBe('off');
  });
});

describe('consentKeyword', () => {
  it('reads the STOP words and START words whole, trimmed and case-folded, and nothing else', () => {
    for (const w of ['stop', ' STOP ', 'StopAll', 'unsubscribe', 'cancel', 'END', 'quit']) expect(consentKeyword(w)).toBe('revoked');
    for (const w of ['start', 'Start\n', 'unstop']) expect(consentKeyword(w)).toBe('granted');
    for (const w of ['yes', 'please stop', 'stop it', '', 'stopp']) expect(consentKeyword(w)).toBeNull();
  });

  it('reads revoke, optout and opt out as STOP words, the space inside opt out however wide (final review, 2026-12-07)', () => {
    for (const w of ['revoke', 'REVOKE', 'optout', 'OptOut', 'opt out', ' Opt  Out ', 'opt\tout']) expect(consentKeyword(w)).toBe('revoked');
    for (const w of ['opt in', 'please opt out', 'opt out now', 'revoked', 'opt-out']) expect(consentKeyword(w)).toBeNull();
  });
});
