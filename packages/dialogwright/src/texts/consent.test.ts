import { appendFileSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { GENESIS } from '../audit/log';
import { consentNumber, fileConsentStore, memoryConsentStore, verifyConsentDir, type ConsentDraft } from './consent';

const scratch: string[] = [];
const dirOf = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'dw-consent-'));
  scratch.push(d);
  return d;
};
afterEach(() => { for (const d of scratch.splice(0)) rmSync(d, { recursive: true, force: true }); });

const draft = (over: Partial<ConsentDraft> = {}): ConsentDraft => ({
  app: 'shop', number: '+15555550177', status: 'granted', source: 'web', asked: 'May we text you about your visit?', answered: 'yes', evidence: { page: 'opt-in' }, ...over,
});
const T0 = Date.UTC(2026, 11, 7, 12, 0, 0);

describe('the consent store', () => {
  it('appends a record with a chain', () => {
    const store = fileConsentStore(dirOf());
    const a = store.append(draft(), T0);
    const b = store.append(draft({ status: 'revoked', source: 'keyword', answered: 'STOP' }), T0 + 1000);
    expect(a).toMatchObject({ v: 1, id: 'shop-20261207-1', at: '2026-12-07T12:00:00.000Z', prevHash: GENESIS });
    expect(b).toMatchObject({ id: 'shop-20261207-2', prevHash: a.hash });
    expect(a.hash).toMatch(/^[0-9a-f]{64}$/);
    const next = store.append(draft(), T0 + 24 * 3600 * 1000);
    expect(next).toMatchObject({ id: 'shop-20261208-1', prevHash: GENESIS });
  });

  it('numbers are one number however written', () => {
    for (const store of [fileConsentStore(dirOf()), memoryConsentStore()]) {
      store.append(draft({ number: '(555) 555-0177' }), T0);
      for (const form of ['+15555550177', '555-555-0177', '5555550177', ' 555.555.0177 ']) expect(store.latest('shop', form)?.number).toBe('+15555550177');
      expect(store.latest('shop', '+15555550178')).toBeNull();
      expect(store.latest('other', '+15555550177')).toBeNull();
    }
    expect(consentNumber('555-0177')).toBeNull();
    expect(consentNumber('hello')).toBeNull();
  });

  it('latest is the newest record', () => {
    for (const store of [fileConsentStore(dirOf()), memoryConsentStore()]) {
      store.append(draft(), T0);
      store.append(draft({ status: 'revoked', source: 'keyword' }), T0 + 5000);
      expect(store.latest('shop', '+15555550177')?.status).toBe('revoked');
      expect(store.history('shop', '+15555550177').map((r) => r.status)).toEqual(['granted', 'revoked']);
    }
  });

  it('a store opened on a day file with records continues its chain', () => {
    const dir = dirOf();
    const first = fileConsentStore(dir).append(draft(), T0);
    const second = fileConsentStore(dir).append(draft({ status: 'declined' }), T0 + 1000);
    expect(second).toMatchObject({ id: 'shop-20261207-2', prevHash: first.hash });
    expect(verifyConsentDir(dir)).toEqual({ ok: true, lines: ['shop/2026-12-07.jsonl: 2 records, chain intact'] });
  });

  it('a record changed by hand breaks verify at its line', () => {
    const dir = dirOf();
    const store = fileConsentStore(dir);
    for (let i = 0; i < 3; i++) store.append(draft(), T0 + i);
    const file = join(dir, 'shop', '2026-12-07.jsonl');
    const lines = readFileSync(file, 'utf8').split('\n').filter(Boolean);
    lines[1] = lines[1]!.replace('"granted"', '"declined"');
    writeFileSync(file, lines.join('\n') + '\n');
    const r = verifyConsentDir(dir);
    expect(r.ok).toBe(false);
    expect(r.lines).toEqual(['shop/2026-12-07.jsonl: BROKEN at line 2 of 3 (hash mismatch)']);
  });

  it('a line added without the chain breaks verify', () => {
    const dir = dirOf();
    fileConsentStore(dir).append(draft(), T0);
    appendFileSync(join(dir, 'shop', '2026-12-07.jsonl'), JSON.stringify({ ...draft(), v: 1, prevHash: GENESIS, hash: 'x' }) + '\n');
    expect(verifyConsentDir(dir).lines).toEqual(['shop/2026-12-07.jsonl: BROKEN at line 2 of 2 (broken link)']);
  });

  it('files are 600 and folders 700', () => {
    const dir = join(dirOf(), 'consent');
    fileConsentStore(dir).append(draft(), T0);
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    expect(statSync(join(dir, 'shop')).mode & 0o777).toBe(0o700);
    const [file] = readdirSync(join(dir, 'shop'));
    expect(statSync(join(dir, 'shop', file!)).mode & 0o777).toBe(0o600);
  });

  it('a number that is not a phone number is refused', () => {
    for (const store of [fileConsentStore(dirOf()), memoryConsentStore()]) {
      expect(() => store.append(draft({ number: '555-0177' }), T0)).toThrow(/"555-0177" is not a phone number/);
    }
  });

  it('a missing folder verifies as no records', () => {
    expect(verifyConsentDir(join(dirOf(), 'none')).ok).toBe(true);
  });

  it('the 11-digit national form with a leading 1 is the same number', () => {
    for (const form of ['1 555 555 0177', '1-555-555-0177', '15555550177', '+1 (555) 555-0177']) expect(consentNumber(form), form).toBe('+15555550177');
    expect(consentNumber('25555550177')).toBeNull();
  });

  it('append starts a new line when the file does not end in one', () => {
    const dir = dirOf();
    const store = fileConsentStore(dir);
    store.append(draft(), T0);
    const file = join(dir, 'shop', '2026-12-07.jsonl');
    writeFileSync(file, readFileSync(file, 'utf8').trimEnd());
    const b = store.append(draft({ status: 'revoked' }), T0 + 1000);
    expect(readFileSync(file, 'utf8').split('\n').filter(Boolean)).toHaveLength(2);
    expect(b.id).toBe('shop-20261207-2');
    expect(verifyConsentDir(dir).ok).toBe(true);
  });

  it('a line that does not parse makes latest and history throw, naming the file and line, and append refuses', () => {
    const dir = dirOf();
    const store = fileConsentStore(dir);
    store.append(draft(), T0);
    const file = join(dir, 'shop', '2026-12-07.jsonl');
    appendFileSync(file, '{"v":1,"id":"shop-2026');
    expect(() => store.latest('shop', '+15555550177')).toThrow(new RegExp(`${file.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}.*line 2`));
    expect(() => store.history('shop', '+15555550177')).toThrow(/line 2/);
    expect(() => store.append(draft(), T0 + 1000)).toThrow(/line 2/);
    expect(readFileSync(file, 'utf8').endsWith('"shop-2026')).toBe(true);
  });

  it('latest and history work detached from the store', () => {
    for (const store of [fileConsentStore(dirOf()), memoryConsentStore()]) {
      const { append, latest, history } = store;
      append(draft(), T0);
      expect(latest('shop', '+15555550177')?.status).toBe('granted');
      expect(history('shop', '+15555550177')).toHaveLength(1);
    }
  });

  it('reads come from a map of the app\'s records, loaded once and kept up to date by each append; the day files are read again only when one changes (final review, 2026-12-07)', () => {
    const dir = dirOf();
    const store = fileConsentStore(dir);
    store.append(draft({ number: '+15555550178' }), T0);
    store.append(draft(), T0 + 24 * 3600 * 1000);
    expect(store.latest('shop', '+15555550178')?.id).toBe('shop-20261207-1');
    // The first day's file rewritten by hand to the same length and time: the map answers, not the file.
    const first = join(dir, 'shop', '2026-12-07.jsonl');
    const st = statSync(first);
    const text = readFileSync(first, 'utf8');
    writeFileSync(first, text.replace('"granted"', '"revoked"'));
    utimesSync(first, st.atimeMs / 1000, st.mtimeMs / 1000);
    expect(statSync(first).size).toBe(st.size);
    expect(store.latest('shop', '+15555550178')?.status).toBe('granted');
    // An append is in the map at once, after the records before it.
    const c = store.append(draft({ status: 'revoked', source: 'keyword', answered: 'STOP' }), T0 + 24 * 3600 * 1000 + 1000);
    expect(store.latest('shop', '+15555550177')).toEqual(c);
    expect(store.history('shop', '+15555550177').map((r) => r.id)).toEqual(['shop-20261208-1', 'shop-20261208-2']);
    // A write by another store is read again: the file it changed, and only that one.
    fileConsentStore(dir).append(draft({ number: '+15555550178', status: 'declined' }), T0 + 24 * 3600 * 1000 + 2000);
    expect(store.latest('shop', '+15555550178')?.status).toBe('declined');
    expect(store.history('shop', '+15555550178').map((r) => r.status)).toEqual(['granted', 'declined']);
  });

  it('a refused number or app creates no folder', () => {
    const dir = join(dirOf(), 'consent');
    const store = fileConsentStore(dir);
    expect(() => store.append(draft({ number: 'nope' }), T0)).toThrow(/not a phone number/);
    expect(() => store.append(draft({ app: '../x' }), T0)).toThrow(/not an app id/);
    expect(existsSync(dir)).toBe(false);
  });
});
