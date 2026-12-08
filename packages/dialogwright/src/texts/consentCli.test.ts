import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { fileConsentStore } from './consent';
import { main } from './consentCli';

const scratch: string[] = [];
const dirOf = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'dw-consent-cli-'));
  scratch.push(d);
  return d;
};
afterEach(() => { for (const d of scratch.splice(0)) rmSync(d, { recursive: true, force: true }); });

const T0 = Date.UTC(2026, 11, 7, 12, 0, 0);
const run = (command: 'consent:verify' | 'consent:show', argv: string[], env: NodeJS.ProcessEnv = {}) => {
  const out: string[] = [];
  const code = main(command, argv, { out: (l) => out.push(l), env, cwd: process.cwd() });
  return { code, out };
};
const seeded = (): string => {
  const dir = dirOf();
  const store = fileConsentStore(dir);
  const base = { app: 'shop', source: 'web' as const, asked: 'May we text you?', evidence: {} };
  store.append({ ...base, number: '+15555550177', status: 'granted', answered: 'yes' }, T0);
  store.append({ ...base, number: '+15555550142', status: 'granted', answered: 'yes' }, T0 + 1000);
  store.append({ ...base, number: '+15555550177', status: 'revoked', source: 'keyword', answered: 'STOP' }, T0 + 2000);
  return dir;
};

describe('consent commands', () => {
  it('consent:show prints every record for a number, oldest first, with the chain checked', () => {
    const dir = seeded();
    const r = run('consent:show', ['555-555-0177', '--dir', dir]);
    expect(r.code).toBe(0);
    const heads = r.out.filter((l) => /^\d{4}-/.test(l));
    expect(heads).toHaveLength(2);
    expect(heads[0]).toContain('+15555550177  granted  web  shop-20261207-1');
    expect(heads[1]).toContain('+15555550177  revoked  keyword  shop-20261207-3');
    expect(r.out.join('\n')).not.toContain('0142');
    expect(r.out.at(-1)).toBe('shop/2026-12-07.jsonl: 3 records, chain intact');
  });

  it('consent:show reads TEXT_CONSENT_DIR from the environment or an ENV_FILE', () => {
    const dir = seeded();
    expect(run('consent:show', ['+15555550177'], { TEXT_CONSENT_DIR: dir }).code).toBe(0);
    const file = join(dirOf(), '.env');
    writeFileSync(file, `TEXT_CONSENT_DIR=${dir}\n`);
    const r = run('consent:show', ['+15555550177'], { ENV_FILE: file });
    expect(r.out.filter((l) => /^\d{4}-/.test(l))).toHaveLength(2);
    expect(run('consent:show', ['+15555550177']).code).toBe(2);
  });

  it('refuses a TEXT_CONSENT_DIR that is not an absolute path, as the server does; a folder named on the command line is read from where the command runs (final review, 2026-12-07)', () => {
    const r = run('consent:verify', [], { TEXT_CONSENT_DIR: 'consent' });
    expect(r.code).toBe(2);
    expect(r.out.join('\n')).toMatch(/TEXT_CONSENT_DIR consent is not an absolute path/);
    expect(run('consent:show', ['+15555550177'], { TEXT_CONSENT_DIR: 'consent' }).code).toBe(2);
  });

  it('consent:show says so for a number with no records and refuses what is not a number', () => {
    const dir = seeded();
    expect(run('consent:show', ['+15555550999', '--dir', dir])).toEqual({ code: 0, out: ['no consent records for +15555550999'] });
    expect(run('consent:show', ['12', '--dir', dir]).code).toBe(2);
  });

  it('consent:show reports a broken chain and exits 1', () => {
    const dir = seeded();
    const file = join(dir, 'shop', '2026-12-07.jsonl');
    writeFileSync(file, readFileSync(file, 'utf8').replace('"STOP"', '"yes"'));
    const r = run('consent:show', ['+15555550177', '--dir', dir]);
    expect(r.code).toBe(1);
    expect(r.out.at(-1)).toBe('shop/2026-12-07.jsonl: BROKEN at line 3 of 3 (hash mismatch)');
  });

  it('consent:verify exits 1 at the first break', () => {
    const dir = seeded();
    expect(run('consent:verify', [dir])).toEqual({ code: 0, out: ['shop/2026-12-07.jsonl: 3 records, chain intact'] });
    const file = join(dir, 'shop', '2026-12-07.jsonl');
    writeFileSync(file, readFileSync(file, 'utf8').replace('"yes"', '"no"'));
    expect(run('consent:verify', [], { TEXT_CONSENT_DIR: dir })).toEqual({ code: 1, out: ['shop/2026-12-07.jsonl: BROKEN at line 1 of 3 (hash mismatch)'] });
  });
});
