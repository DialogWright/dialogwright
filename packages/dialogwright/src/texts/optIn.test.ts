import { afterEach, describe, expect, it, vi } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { clientAddress, optInRoute, optInSettings, textsOptInSchema, OPT_IN_PATH, type OptInRouteDeps, type TextsOptIn } from './optIn';
import { verifyTurnstile, TURNSTILE_VERIFY_URL, type TurnstileVerdict } from './turnstile';
import { NANP_NOT_US_CA, optInTakes } from './optInSchema';
import { memoryConsentStore, type ConsentRecord, type ConsentStore } from './consent';
import { fakeTextProvider, recordingTexts, TextKeys } from './record';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stringify } from 'yaml';
import { checkApp, checkAppFully } from '../define/check';
import { formatProblem } from '../define/problems';
import { TEXTING_DIR, textingCode } from '../testing/texting/app';
import { CONVERSE_FIXTURE_DIR } from '../testing/converse/app';

/**
 * The opt-in page (texts/optIn.ts; the design's "The opt-in page"): the page a reviewer opens, and what it
 * does with a submit: the form's token and Origin, Turnstile (a verifier given here, never Cloudflare), the
 * limits, then the consent kept and the confirmation texted (a fake provider: no test sends a text).
 */

const APP = 'example';
const NUMBER = '+15555550177';
const FROM = '+15555550100';
const PUBLIC = 'optin.example.com';
const ORIGIN = `https://${PUBLIC}`;

const OPT_IN: TextsOptIn = {
  business: 'Example Visits',
  purpose: 'Texts about your visits: reminders and updates when something changes.',
  wording: 'I agree to receive texts from Example Visits about my visits. Message frequency varies. Msg & data rates may apply. Reply HELP for help, STOP to opt out.',
  confirmation: 'Example Visits: you are signed up for texts about your visits. Msg & data rates may apply. Reply HELP for help, STOP to opt out.',
  terms: 'https://www.example.com/terms',
  privacy: 'https://www.example.com/privacy',
  help: 'Message frequency varies. Msg & data rates may apply. Reply HELP for help, STOP to opt out. Consent is not a condition of purchase.',
  version: '2026-12-07',
};

interface Harness {
  base: string;
  store: ConsentStore;
  provider: ReturnType<typeof fakeTextProvider>;
  asked: { secret: string; token: string; ip: string | null }[];
  recorded: ConsentRecord[];
  logs: string[];
}

const servers: Server[] = [];
afterEach(async () => {
  for (const s of servers.splice(0)) await new Promise<void>((r) => s.close(() => r()));
});

/** The route alone, on a server of its own: its path as the route sees it, a 404 for anything it does not own. */
async function serve(over: Partial<OptInRouteDeps> & { verdict?: TurnstileVerdict } = {}): Promise<Harness> {
  const store = over.store === undefined ? memoryConsentStore() : over.store;
  const provider = fakeTextProvider();
  // The app's sender as a page is given it, held to the rule at its strictest: the confirmation goes only once the consent is kept.
  const texts = over.texts === undefined ? recordingTexts(provider, FROM, new TextKeys(), () => {}, null, { mode: 'required', app: APP, store: store ?? memoryConsentStore(), exempt: [] }) : over.texts;
  const asked: Harness['asked'] = [];
  const recorded: ConsentRecord[] = [];
  const logs: string[] = [];
  const { route } = optInRoute({
    appId: APP,
    base: `/${APP}`,
    optIn: OPT_IN,
    settings: { turnstile: true, siteKey: '1x00000000000000000000AA', secretKey: 'test-secret', perHour: 5, perDay: 50 },
    store,
    texts,
    recorded: (r) => void recorded.push(r),
    now: () => Date.UTC(2026, 11, 7, 15),
    log: (l) => void logs.push(l),
    publicHost: PUBLIC,
    verify: async (secret, token, ip) => {
      asked.push({ secret, token, ip });
      return over.verdict ?? { ok: true, codes: [], hostname: PUBLIC, action: 'optin' };
    },
    ...over,
  });
  const server = createServer((req, res) => {
    void route.handle(req, res, (req.url ?? '/').split('?')[0]!).then((done) => {
      if (!done) res.writeHead(404).end('not found');
    });
  });
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return { base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, store: store!, provider, asked, recorded, logs };
}

/** The page's form token, read from a fresh GET. */
async function formToken(base: string): Promise<string> {
  const html = await (await fetch(`${base}${OPT_IN_PATH}`)).text();
  const m = /name="token" value="([^"]+)"/.exec(html);
  if (m === null) throw new Error('no form token on the page');
  return m[1]!;
}

interface Post { token?: string | null; number?: string; consent?: string | null; turnstile?: string | null; origin?: string | null; headers?: Record<string, string> }

async function submit(base: string, p: Post = {}): Promise<{ status: number; html: string }> {
  const form = new URLSearchParams();
  const token = p.token === undefined ? await formToken(base) : p.token;
  if (token !== null) form.set('token', token);
  form.set('number', p.number ?? '(555) 555-0177');
  if (p.consent !== null) form.set('consent', p.consent ?? 'yes');
  if (p.turnstile !== null) form.set('cf-turnstile-response', p.turnstile ?? 'XXXX.DUMMY.TOKEN');
  const headers: Record<string, string> = { 'content-type': 'application/x-www-form-urlencoded', 'user-agent': 'test-agent/1.0', ...(p.headers ?? {}) };
  if (p.origin !== null) headers.origin = p.origin ?? ORIGIN;
  const res = await fetch(`${base}${OPT_IN_PATH}`, { method: 'POST', headers, body: form.toString(), redirect: 'manual' });
  return { status: res.status, html: await res.text() };
}

describe('textsOptInSchema', () => {
  const issues = (o: Partial<TextsOptIn>): string[] => {
    const r = textsOptInSchema.safeParse({ ...OPT_IN, ...o });
    return r.success ? [] : r.error.issues.map((i) => `${i.path.join('.')}: ${i.message} -> ${((i as { params?: { fix?: string } }).params)?.fix ?? ''}`);
  };

  it('takes wording that carries STOP and the rates notice, and a confirmation that also names the business and HELP', () => {
    expect(issues({})).toEqual([]);
    expect(issues({ wording: 'Yes, text me. STOP to end. Message and data RATES MAY APPLY.' })).toEqual([]);
  });

  it('refuses wording or a confirmation without STOP or the rates notice, and a confirmation without the business or HELP, naming the field and its fix', () => {
    expect(issues({ wording: 'I agree to texts. Msg & data rates may apply.' })).toEqual([expect.stringMatching(/^wording: .*STOP.* -> .+/)]);
    expect(issues({ wording: 'I agree to texts. Reply STOP to opt out.' })).toEqual([expect.stringMatching(/^wording: .*rates may apply.* -> .+/)]);
    expect(issues({ confirmation: 'Example Visits: you are signed up. Msg & data rates may apply. Reply HELP for help.' })).toEqual([expect.stringMatching(/^confirmation: .*STOP.* -> .+/)]);
    expect(issues({ confirmation: 'Signed up for texts. Reply HELP for help, STOP to opt out. Msg & data rates may apply.' })).toEqual([expect.stringMatching(/^confirmation: .*Example Visits.* -> .+/)]);
    expect(issues({ confirmation: 'Example Visits: signed up. Reply STOP to opt out. Msg & data rates may apply.' })).toEqual([expect.stringMatching(/^confirmation: .*HELP.* -> .+/)]);
  });

  it('refuses help without STOP, HELP or the rates notice', () => {
    expect(issues({ help: 'Message frequency varies. Reply HELP for help. Msg & data rates may apply. Consent is not a condition of purchase.' })).toEqual([expect.stringMatching(/^help: .*STOP.* -> add "Reply STOP to opt out" to help/)]);
    expect(issues({ help: 'Reply STOP to opt out. Msg & data rates may apply. Consent is not a condition of purchase.' })).toEqual([expect.stringMatching(/^help: .*HELP.* -> add "Reply HELP for help" to help/)]);
    expect(issues({ help: 'Reply HELP for help, STOP to opt out. Consent is not a condition of purchase.' })).toEqual([expect.stringMatching(/^help: .*rates may apply.* -> .+/)]);
  });

  it('refuses help that does not say consent is not a condition of purchase, naming the fix', () => {
    expect(issues({ help: 'Message frequency varies. Msg & data rates may apply. Reply HELP for help, STOP to opt out.' })).toEqual([expect.stringMatching(/^help: .*not a condition of purchase.* -> add "Consent is not a condition of purchase\." to help/)]);
    expect(issues({ help: 'Msg & data rates may apply. Reply HELP for help, STOP to opt out. Consent is optional.' })).toEqual([expect.stringMatching(/^help: .*not a condition of purchase/)]);
    expect(issues({ help: 'Msg & data rates may apply. Reply HELP for help, STOP to opt out. Consent is NOT a condition of any purchase.' })).toEqual([]);
    expect(issues({ help: 'Msg & data rates may apply. Reply HELP for help, STOP to opt out. Consent is not a condition of purchase.' })).toEqual([]);
  });

  it('takes numbers: us-ca or any, and nothing else', () => {
    expect(issues({ numbers: 'any' })).toEqual([]);
    expect(issues({ numbers: 'us-ca' })).toEqual([]);
    expect(issues({ numbers: 'world' as never })).toEqual([expect.stringMatching(/^numbers: /)]);
  });

  it('us-ca takes the US, its territories and Canada, and none of the other NANP countries\' codes nor the non-geographic ones', () => {
    for (const code of ['212', '416', '604', '787', '939', '340', '671', '670', '684', '555']) expect(optInTakes(`+1${code}5550177`), code).toBe(true);
    for (const code of ['242', '246', '264', '268', '284', '345', '441', '473', '649', '658', '664', '721', '758', '767', '784', '809', '829', '849', '868', '869', '876', '800', '900']) {
      expect(NANP_NOT_US_CA.has(code), code).toBe(true);
      expect(optInTakes(`+1${code}5550177`), code).toBe(false);
    }
    expect(optInTakes('+442079460958')).toBe(false);
    expect(optInTakes('+442079460958', 'any')).toBe(true);
  });

  it('takes terms and privacy as https addresses only', () => {
    expect(issues({ terms: 'http://www.example.com/terms' })).toEqual([expect.stringMatching(/^terms: /)]);
    expect(issues({ privacy: 'privacy.html' })).toEqual([expect.stringMatching(/^privacy: /)]);
  });
});

describe('pnpm check', () => {
  const PACKAGE_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
  const scratch: string[] = [];
  afterEach(() => {
    for (const d of scratch.splice(0)) rmSync(d, { recursive: true, force: true });
  });
  /** A copy of a fixture's YAML, with `file` given `texts` at its end. */
  const withTexts = (from: string, file: string, texts: unknown): string => {
    const dir = mkdtempSync(join(tmpdir(), 'optin-check-'));
    scratch.push(dir);
    cpSync(from, dir, { recursive: true, filter: (src) => !src.endsWith('.ts') });
    writeFileSync(join(dir, file), `${readFileSync(join(dir, file), 'utf8')}\n${stringify({ texts })}`);
    return dir;
  };
  const NO_STOP = { optIn: { ...OPT_IN, wording: 'I agree to receive texts from Example Visits. Msg & data rates may apply.' } };
  const NO_RATES = { optIn: { ...OPT_IN, confirmation: 'Example Visits: you are signed up. Reply HELP for help, STOP to opt out.' } };

  it('check refuses wording without STOP or the rates notice (app.yaml, a scripted app)', async () => {
    const scripted = async (texts: unknown) => (await checkAppFully(withTexts(TEXTING_DIR, 'app.yaml', texts), { code: textingCode, fixturesRoot: PACKAGE_DIR })).problems.map(formatProblem);
    expect(await scripted({ optIn: OPT_IN })).toEqual([]);
    expect(await scripted(NO_STOP)).toEqual([expect.stringMatching(/app\.yaml:\d+:\d+\s+texts\.optIn\.wording\s+.*STOP.*->\s+add "Reply STOP to opt out" to wording/)]);
    expect(await scripted(NO_RATES)).toEqual([expect.stringMatching(/texts\.optIn\.confirmation\s+.*rates may apply.*->\s+add "Msg & data rates may apply" to confirmation/)]);
  });

  it('check refuses wording without STOP or the rates notice (agent.yaml, an agent app), and an agent app\'s texts in app.yaml', async () => {
    const agent = async (file: string, texts: unknown) => (await checkApp(withTexts(CONVERSE_FIXTURE_DIR, file, texts))).map(formatProblem);
    expect(await agent('agent.yaml', { optIn: OPT_IN })).toEqual([]);
    expect(await agent('agent.yaml', NO_STOP)).toEqual([expect.stringMatching(/agent\.yaml:\d+:\d+\s+texts\.optIn\.wording\s+.*STOP/)]);
    expect(await agent('agent.yaml', NO_RATES)).toEqual([expect.stringMatching(/agent\.yaml:\d+:\d+\s+texts\.optIn\.confirmation\s+.*rates may apply/)]);
    expect(await agent('app.yaml', { optIn: OPT_IN })).toEqual([expect.stringMatching(/app\.yaml:\d+:\d+\s+texts\s+.*agent\.yaml.*->\s+move texts to agent\.yaml/)]);
  });
});

describe('optInSettings', () => {
  it('defaults: Turnstile on, 5 an hour from one address, 50 a day in all', () => {
    expect(optInSettings({})).toEqual({ turnstile: true, siteKey: null, secretKey: null, perHour: 5, perDay: 50 });
    expect(optInSettings({ TEXT_OPTIN_TURNSTILE: 'off', TURNSTILE_SITE_KEY: 'site', TURNSTILE_SECRET_KEY: 'secret', TEXT_OPTIN_LIMIT_PER_HOUR: '2', TEXT_OPTIN_LIMIT_PER_DAY: '9' })).toEqual({ turnstile: false, siteKey: 'site', secretKey: 'secret', perHour: 2, perDay: 9 });
  });

  it('refuses a value it does not take, naming the setting', () => {
    expect(() => optInSettings({ TEXT_OPTIN_TURNSTILE: 'maybe' })).toThrow(/TEXT_OPTIN_TURNSTILE/);
    expect(() => optInSettings({ TEXT_OPTIN_LIMIT_PER_HOUR: '0' })).toThrow(/TEXT_OPTIN_LIMIT_PER_HOUR/);
    expect(() => optInSettings({ TEXT_OPTIN_LIMIT_PER_DAY: 'lots' })).toThrow(/TEXT_OPTIN_LIMIT_PER_DAY/);
  });

  it('TEXT_OPTIN_ALERT_TO: unset, no alert (as before); a number in E.164 is taken; anything else refused, naming it (decided 2026-12-07)', () => {
    expect(optInSettings({})).not.toHaveProperty('alertTo');
    expect(optInSettings({ TEXT_OPTIN_ALERT_TO: ' +15555550190 ' }).alertTo).toBe('+15555550190');
    for (const bad of ['555-555-0190', 'owner', '+1555']) expect(() => optInSettings({ TEXT_OPTIN_ALERT_TO: bad })).toThrow(/TEXT_OPTIN_ALERT_TO is not a phone number in E\.164 form/);
  });
});

describe('the opt-in page', () => {
  it('the page shows the field, the unticked box, the wording and the links', async () => {
    const h = await serve();
    const res = await fetch(`${h.base}${OPT_IN_PATH}`);
    expect(res.status).toBe(200);
    expect(res.headers.get('set-cookie')).toBeNull();
    const csp = res.headers.get('content-security-policy') ?? '';
    expect(csp).toMatch(/script-src[^;]*https:\/\/challenges\.cloudflare\.com/);
    expect(csp).toMatch(/frame-src[^;]*https:\/\/challenges\.cloudflare\.com/);
    expect(csp).toContain("frame-ancestors 'none'");
    const html = await res.text();
    expect(html).toContain('<title>Example Visits');
    expect(html).toMatch(/<input[^>]*type="tel"[^>]*autocomplete="tel"/);
    const box = /<input[^>]*type="checkbox"[^>]*>/.exec(html)?.[0] ?? '';
    expect(box).toContain('required');
    expect(box).not.toContain('checked');
    expect(html).toContain('Msg &amp; data rates may apply. Reply HELP for help, STOP to opt out.');
    expect(html).toContain(OPT_IN.purpose);
    expect(html).toContain('href="https://www.example.com/terms"');
    expect(html).toContain('href="https://www.example.com/privacy"');
    expect(html).toContain('src="https://challenges.cloudflare.com/turnstile/v0/api.js"');
    expect(html).toContain('data-sitekey="1x00000000000000000000AA"');
    expect(html).toContain(`action="/${APP}/texts"`);
    // One form, and no field but the number, the box, the token and Turnstile's.
    expect(html.match(/<form/g)).toHaveLength(1);
    expect([...html.matchAll(/<input[^>]*name="([^"]+)"/g)].map((m) => m[1]).sort()).toEqual(['consent', 'number', 'token']);
    expect((await fetch(`${h.base}${OPT_IN_PATH}`, { method: 'HEAD' })).status).toBe(200);
    expect((await fetch(`${h.base}${OPT_IN_PATH}/other`)).status).toBe(404);
  });

  it('a good submit records a web consent and sends the confirmation', async () => {
    const h = await serve();
    const r = await submit(h.base);
    expect(r.status).toBe(200);
    expect(r.html).toContain('...0177');
    expect(r.html).not.toContain('5555550177');
    const kept = h.store.history(APP, NUMBER);
    expect(kept).toHaveLength(1);
    expect(kept[0]).toMatchObject({
      app: APP, number: NUMBER, status: 'granted', source: 'web', asked: OPT_IN.wording, answered: 'box ticked (page version 2026-12-07)',
      evidence: { version: '2026-12-07', userAgent: 'test-agent/1.0', turnstile: true },
    });
    expect(kept[0]!.evidence.ipHash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(kept[0])).not.toContain('127.0.0.1');
    expect(h.provider.sent).toEqual([expect.objectContaining({ from: FROM, to: NUMBER, body: OPT_IN.confirmation })]);
    expect(h.asked).toEqual([{ secret: 'test-secret', token: 'XXXX.DUMMY.TOKEN', ip: '127.0.0.1' }]);
    expect(h.recorded.map((x) => x.id)).toEqual([kept[0]!.id]);
  });

  it('the address a tunnel names is the one counted and hashed, never kept whole', async () => {
    const h = await serve();
    await submit(h.base, { headers: { 'cf-connecting-ip': '203.0.113.9', 'x-forwarded-for': '198.51.100.1, 203.0.113.10' } });
    expect(h.asked[0]!.ip).toBe('203.0.113.9');
    await submit(h.base, { number: '+15555550178', headers: { 'x-forwarded-for': '198.51.100.1, 203.0.113.10' } });
    expect(h.asked[1]!.ip).toBe('203.0.113.10');
    const all = JSON.stringify([...h.store.history(APP, NUMBER), ...h.store.history(APP, '+15555550178')]);
    for (const ip of ['203.0.113.9', '203.0.113.10']) expect(all).not.toContain(ip);
  });

  describe('the page refuses and records nothing when', () => {
    it.each<[string, Post, number]>([
      ['there is no Turnstile token', { turnstile: null }, 403],
      ['the Origin is another site\'s', { origin: 'https://elsewhere.example' }, 403],
      ['the form token is missing', { token: null }, 403],
      ['the form token is not this server\'s', { token: `${Date.UTC(2026, 11, 7, 15).toString(36)}.AAAA` }, 403],
      ['the box is not ticked', { consent: null }, 400],
      ['the number is not one', { number: '12345' }, 400],
    ])('%s', async (_why, post, status) => {
      const h = await serve();
      const r = await submit(h.base, post);
      expect(r.status).toBe(status);
      expect(r.html).toContain('role="alert"');
      expect(h.store.history(APP, NUMBER)).toEqual([]);
      expect(h.provider.sent).toEqual([]);
    });

    it('Turnstile fails the token', async () => {
      const h = await serve({ verdict: { ok: false, codes: ['invalid-input-response'] } });
      expect((await submit(h.base)).status).toBe(403);
      expect(h.store.history(APP, NUMBER)).toEqual([]);
      expect(h.provider.sent).toEqual([]);
    });

    it.each<[string, TurnstileVerdict]>([
      ['Turnstile passed a widget on another hostname', { ok: true, codes: [], hostname: 'elsewhere.example', action: 'optin' }],
      ['Turnstile passed a widget that named another action', { ok: true, codes: [], hostname: PUBLIC, action: 'login' }],
      ['Turnstile\'s answer names no hostname or action', { ok: true, codes: [] }],
    ])('%s', async (_why, verdict) => {
      const h = await serve({ verdict });
      expect((await submit(h.base)).status).toBe(403);
      expect(h.store.history(APP, NUMBER)).toEqual([]);
      expect(h.provider.sent).toEqual([]);
      expect(h.logs.some((l) => l.includes('Turnstile refused'))).toBe(true);
    });

    it.each<[string, string]>([
      ['the number is another country\'s (+44)', '+44 20 7946 0958'],
      ['the number is a +1 number of another NANP country (Jamaica, 876)', '+1 876 555 0177'],
      ['the number is a +1 toll-free number', '+1 800 555 0177'],
      ['the number is a +1 premium-rate number', '+1 900 555 0177'],
    ])('%s', async (_why, number) => {
      const h = await serve();
      const r = await submit(h.base, { number });
      expect(r.status).toBe(400);
      expect(r.html).toContain('US and Canadian mobile numbers only');
      expect(h.asked).toEqual([]);
      expect(h.provider.sent).toEqual([]);
    });

    it('the number\'s latest record is a STOP: and the page says to text START', async () => {
      const store = memoryConsentStore();
      store.append({ app: APP, number: NUMBER, status: 'revoked', source: 'keyword', asked: '', answered: 'STOP', evidence: {} }, Date.UTC(2026, 11, 7, 12));
      const h = await serve({ store });
      const r = await submit(h.base);
      expect(r.status).toBe(409);
      expect(r.html).toContain('Texts to this phone were stopped. To receive them again, reply START to a text from Example Visits.');
      expect(store.history(APP, NUMBER).map((x) => x.status)).toEqual(['revoked']);
      expect(h.provider.sent).toEqual([]);
    });

    it('a refusal for a STOP comes after the limits and uses one up, so the page cannot be asked which numbers texted STOP for free (final review, 2026-12-07)', async () => {
      const store = memoryConsentStore();
      store.append({ app: APP, number: NUMBER, status: 'revoked', source: 'keyword', asked: '', answered: 'STOP', evidence: {} }, Date.UTC(2026, 11, 7, 12));
      const h = await serve({ store, settings: { turnstile: true, siteKey: 's', secretKey: 'k', perHour: 1, perDay: 50 } });
      const from = { 'cf-connecting-ip': '203.0.113.7' };
      expect((await submit(h.base, { headers: from })).status).toBe(409);
      // The refusal took the address's one sign-up of the hour: the next, for any number, is over the limit.
      expect((await submit(h.base, { number: '+15555550178', headers: from })).status).toBe(429);
      // And over the limit, a number that texted STOP is refused for the limit, saying nothing of the STOP.
      const r = await submit(h.base, { headers: from });
      expect(r.status).toBe(429);
      expect(r.html).not.toContain('stopped');
      expect(h.provider.sent).toEqual([]);
      expect(h.store.history(APP, '+15555550178')).toEqual([]);
    });

    it('a form token has expired', async () => {
      let now = Date.UTC(2026, 11, 7, 15);
      const h = await serve({ now: () => now });
      const token = await formToken(h.base);
      now += 3 * 60 * 60 * 1000;
      expect((await submit(h.base, { token })).status).toBe(403);
      expect(h.store.history(APP, NUMBER)).toEqual([]);
    });

    it('one address is over the hour\'s limit', async () => {
      const h = await serve({ settings: { turnstile: true, siteKey: 's', secretKey: 'k', perHour: 1, perDay: 50 } });
      const from = { 'cf-connecting-ip': '203.0.113.7' };
      expect((await submit(h.base, { headers: from })).status).toBe(200);
      const r = await submit(h.base, { number: '+15555550178', headers: from });
      expect(r.status).toBe(429);
      expect(h.store.history(APP, '+15555550178')).toEqual([]);
      expect(h.provider.sent).toHaveLength(1);
      // Another address is not held by it.
      expect((await submit(h.base, { number: '+15555550179', headers: { 'cf-connecting-ip': '203.0.113.8' } })).status).toBe(200);
    });

    it('the day\'s limit is reached, from any address', async () => {
      const h = await serve({ settings: { turnstile: true, siteKey: 's', secretKey: 'k', perHour: 5, perDay: 1 } });
      expect((await submit(h.base, { headers: { 'cf-connecting-ip': '203.0.113.7' } })).status).toBe(200);
      expect((await submit(h.base, { number: '+15555550178', headers: { 'cf-connecting-ip': '203.0.113.8' } })).status).toBe(429);
      expect(h.store.history(APP, '+15555550178')).toEqual([]);
      expect(h.provider.sent).toHaveLength(1);
    });

    it('the day\'s limit reached texts TEXT_OPTIN_ALERT_TO once in the window through the app\'s sender; a second refusal in the window sends none; unset, none (decided 2026-12-07)', async () => {
      const ALERT = '+15555550190';
      const alerted = async (alertTo: string | undefined): Promise<{ h: Harness; provider: ReturnType<typeof fakeTextProvider> }> => {
        const store = memoryConsentStore();
        const provider = fakeTextProvider();
        // The business's own phone, as TEXT_LIMIT_EXEMPT gives it: not held to consent.
        const texts = recordingTexts(provider, FROM, new TextKeys(), () => {}, null, { mode: 'required', app: APP, store, exempt: [ALERT] });
        const h = await serve({ store, texts, settings: { turnstile: true, siteKey: 's', secretKey: 'k', perHour: 5, perDay: 1, ...(alertTo !== undefined ? { alertTo } : {}) } });
        return { h, provider };
      };
      const { h, provider } = await alerted(ALERT);
      expect((await submit(h.base, { headers: { 'cf-connecting-ip': '203.0.113.7' } })).status).toBe(200);
      expect((await submit(h.base, { number: '+15555550178', headers: { 'cf-connecting-ip': '203.0.113.8' } })).status).toBe(429);
      await vi.waitFor(() => expect(provider.sent.filter((x) => x.to === ALERT)).toHaveLength(1));
      expect((await submit(h.base, { number: '+15555550179', headers: { 'cf-connecting-ip': '203.0.113.9' } })).status).toBe(429);
      await new Promise((r) => setTimeout(r, 20));
      const alerts = provider.sent.filter((x) => x.to === ALERT);
      expect(alerts).toEqual([expect.objectContaining({ from: FROM, to: ALERT, body: 'Example Visits: the opt-in page reached its limit of 1 sign-up in 24 hours and is refusing further sign-ups for now. If this was not expected, look at the server\'s log.' })]);
      expect(h.logs.some((l) => l.includes('alert') && l.includes('...0190'))).toBe(true);
      // Unset: no alert.
      const quiet = await alerted(undefined);
      expect((await submit(quiet.h.base, { headers: { 'cf-connecting-ip': '203.0.113.7' } })).status).toBe(200);
      expect((await submit(quiet.h.base, { number: '+15555550178', headers: { 'cf-connecting-ip': '203.0.113.8' } })).status).toBe(429);
      expect(quiet.provider.sent.map((x) => x.to)).toEqual([NUMBER]);
    });

    it('an alert that fails is logged, never retried in the window, and the page still refuses (decided 2026-12-07)', async () => {
      const failing = { send: async () => { throw new Error('carrier down'); } };
      const h = await serve({ texts: failing, settings: { turnstile: true, siteKey: 's', secretKey: 'k', perHour: 5, perDay: 1, alertTo: '+15555550190' } });
      expect((await submit(h.base, { headers: { 'cf-connecting-ip': '203.0.113.7' } })).status).toBe(200);
      expect((await submit(h.base, { number: '+15555550178', headers: { 'cf-connecting-ip': '203.0.113.8' } })).status).toBe(429);
      await vi.waitFor(() => expect(h.logs.filter((l) => l.includes('alert') && l.includes('not sent'))).toHaveLength(1));
      expect((await submit(h.base, { number: '+15555550179', headers: { 'cf-connecting-ip': '203.0.113.9' } })).status).toBe(429);
      await new Promise((r) => setTimeout(r, 20));
      expect(h.logs.filter((l) => l.includes('alert') && l.includes('not sent'))).toHaveLength(1);
    });

    it('the app keeps no consent records (TEXT_CONSENT off), or has no sender (TEXT_FROM unset): and the page says so', async () => {
      for (const over of [{ store: null }, { texts: null }] as const) {
        const h = await serve(over);
        const page = await (await fetch(`${h.base}${OPT_IN_PATH}`)).text();
        expect(page).toContain('not open');
        const r = await submit(h.base);
        expect(r.status).toBe(503);
        expect(h.provider.sent).toEqual([]);
        if (over.store === undefined) expect(h.store.history(APP, NUMBER)).toEqual([]);
      }
    });

    it('Turnstile is on and its keys are not set', async () => {
      const h = await serve({ settings: { turnstile: true, siteKey: null, secretKey: null, perHour: 5, perDay: 50 } });
      expect((await submit(h.base)).status).toBe(503);
      expect(h.asked).toEqual([]);
      expect(h.store.history(APP, NUMBER)).toEqual([]);
    });
  });

  it('a US number, a Canadian one and one of a US territory are taken; with numbers: any, another country\'s too', async () => {
    const h = await serve();
    for (const n of ['+1 212 555 0177', '+1 416 555 0178', '+1 787 555 0179']) expect((await submit(h.base, { number: n })).status).toBe(200);
    // Each sent to its number as E.164, by its area code (the 555-01xx lines are fictional).
    expect(h.provider.sent.map((x) => /^\+1(\d{3})555017\d$/.exec(x.to)?.[1])).toEqual(['212', '416', '787']);
    const any = await serve({ optIn: { ...OPT_IN, numbers: 'any' } });
    expect((await submit(any.base, { number: '+44 20 7946 0958' })).status).toBe(200);
    expect(any.store.latest(APP, '+442079460958')?.status).toBe('granted');
  });

  it('a confirmation whose send throws leaves the consent kept, the page saying the text did not go, and its form answered the same again', async () => {
    const store = memoryConsentStore();
    const h = await serve({ store, texts: { send: async () => { throw new Error('audit sink down'); } } });
    const token = await formToken(h.base);
    const r = await submit(h.base, { token });
    expect(r.status).toBe(200);
    expect(r.html).toContain('could not be sent');
    expect(store.history(APP, NUMBER)).toHaveLength(1);
    const again = await submit(h.base, { token });
    expect(again.status).toBe(200);
    expect(again.html).toContain('could not be sent');
    expect(store.history(APP, NUMBER)).toHaveLength(1);
  });

  it('a double submit records once', async () => {
    const h = await serve();
    const token = await formToken(h.base);
    const [a, b] = await Promise.all([submit(h.base, { token }), submit(h.base, { token })]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect((await submit(h.base, { token })).status).toBe(200);
    expect(h.store.history(APP, NUMBER)).toHaveLength(1);
    expect(h.provider.sent).toHaveLength(1);
  });

  it('with Turnstile off the page takes a consent without it, and says so in the record', async () => {
    const h = await serve({ settings: { turnstile: false, siteKey: null, secretKey: null, perHour: 5, perDay: 50 } });
    const res = await fetch(`${h.base}${OPT_IN_PATH}`);
    expect(res.headers.get('content-security-policy')).not.toContain('challenges.cloudflare.com');
    expect(await res.text()).not.toContain('challenges.cloudflare.com');
    expect((await submit(h.base, { turnstile: null })).status).toBe(200);
    expect(h.asked).toEqual([]);
    expect(h.store.latest(APP, NUMBER)?.evidence.turnstile).toBe(false);
  });

  it('a confirmation the sender cannot send still leaves the consent kept, and the page says the text did not go', async () => {
    const provider = fakeTextProvider({ fail: () => true });
    const store = memoryConsentStore();
    const h = await serve({ store, texts: recordingTexts(provider, FROM, new TextKeys(), () => {}) });
    const r = await submit(h.base);
    expect(r.status).toBe(200);
    expect(r.html).toContain('could not be sent');
    expect(store.latest(APP, NUMBER)?.status).toBe('granted');
  });
});

describe('clientAddress', () => {
  const req = (remote: string, headers: Record<string, string>) => ({ socket: { remoteAddress: remote }, headers }) as never;
  it('a tunnel on this machine names the client: Cloudflare\'s header, else the last address X-Forwarded-For was given', () => {
    expect(clientAddress(req('127.0.0.1', { 'cf-connecting-ip': '203.0.113.9' }))).toBe('203.0.113.9');
    expect(clientAddress(req('::1', { 'x-forwarded-for': '198.51.100.1, 203.0.113.10' }))).toBe('203.0.113.10');
    expect(clientAddress(req('127.0.0.1', {}))).toBe('127.0.0.1');
  });
  it('a request from anywhere else is its socket\'s address, whatever its headers claim', () => {
    expect(clientAddress(req('198.51.100.4', { 'cf-connecting-ip': '203.0.113.9', 'x-forwarded-for': '203.0.113.10' }))).toBe('198.51.100.4');
  });
});

describe('verifyTurnstile', () => {
  it('asks Cloudflare\'s siteverify with the secret, the token and the address, and reads its answer', async () => {
    const sent: { url: string; body: string }[] = [];
    const fake = (async (url: string | URL | Request, init?: RequestInit) => {
      sent.push({ url: String(url), body: String(init?.body) });
      return new Response(JSON.stringify({ success: true, 'error-codes': [] }), { status: 200, headers: { 'content-type': 'application/json' } });
    }) as typeof fetch;
    expect(await verifyTurnstile('sec', 'tok', '203.0.113.9', fake)).toEqual({ ok: true, codes: [] });
    expect(sent[0]!.url).toBe(TURNSTILE_VERIFY_URL);
    expect(TURNSTILE_VERIFY_URL).toBe('https://challenges.cloudflare.com/turnstile/v0/siteverify');
    expect(Object.fromEntries(new URLSearchParams(sent[0]!.body))).toEqual({ secret: 'sec', response: 'tok', remoteip: '203.0.113.9' });
  });

  it('a refusal, an error answer and a network failure are each not ok', async () => {
    const answer = (status: number, body: unknown) => (async () => new Response(JSON.stringify(body), { status })) as typeof fetch;
    expect(await verifyTurnstile('sec', 'tok', null, answer(200, { success: false, 'error-codes': ['timeout-or-duplicate'] }))).toEqual({ ok: false, codes: ['timeout-or-duplicate'] });
    expect((await verifyTurnstile('sec', 'tok', null, answer(500, {}))).ok).toBe(false);
    expect(await verifyTurnstile('sec', 'tok', null, (async () => { throw new Error('offline'); }) as typeof fetch)).toEqual({ ok: false, codes: ['unreachable'] });
  });
});
