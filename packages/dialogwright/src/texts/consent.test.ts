import { appendFileSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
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
});
