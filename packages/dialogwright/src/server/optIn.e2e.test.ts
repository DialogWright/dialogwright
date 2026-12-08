import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { startServer, type RunningServer } from './index';
import { loadConfig, type Env } from './config';
import { registerApp, registerConverseApp, resetAppsForTest } from '../core/app/registry';
import type { App } from '../core/app/types';
import { routedApp } from '../testing/routed/app';
import { HeuristicStubClient } from '../jev/heuristicStub';
import { fakeTextProvider } from '../texts/record';
import { fileConsentStore } from '../texts/consent';
import { OPT_IN_PATH, type TextsOptIn } from '../texts/optIn';
import { TURNSTILE_VERIFY_URL } from '../texts/turnstile';
import { converseFixture } from '../testing/converse/app';
import { fakeModel } from '../converse/model/fake';
import { yesJev } from '../testing/converse/chat';

/**
 * The opt-in page on a server (texts.optIn, app.yaml's or agent.yaml's): mounted at /<app id>/texts, public,
 * its confirmation sent through the app's own sender (recorded in its audit, held to TEXT_CONSENT) and its
 * consent kept in the app's consent store, a `consent` row in the audit beside it. Turnstile is a fake fetch:
 * no test asks Cloudflare, and the sender is a fake: no test sends a text.
 */

const NUMBER = '+15555550177';
const FROM = '+15555550100';
const OPT_IN: TextsOptIn = {
  business: 'Example Requests',
  purpose: 'Texts about your requests: when one is opened, and when it changes.',
  wording: 'I agree to receive texts from Example Requests about my requests. Message frequency varies. Msg & data rates may apply. Reply HELP for help, STOP to opt out.',
  confirmation: 'Example Requests: you are signed up for texts about your requests. Msg & data rates may apply. Reply HELP for help, STOP to opt out.',
  terms: 'https://www.example.com/terms',
  privacy: 'https://www.example.com/privacy',
  help: 'Message frequency varies. Msg & data rates may apply. Reply HELP for help, STOP to opt out. Consent is not a condition of purchase.',
  version: '2026-12-07',
};

/** A page for the console's owner beside the opt-in page: it must stay local while the opt-in page is public. */
const consolePage = {
  label: 'records page',
  path: '/records',
  localOnly: true,
  auth: 'console' as const,
  async handle(_req: IncomingMessage, res: ServerResponse) {
    res.writeHead(200, { 'content-type': 'text/plain' }).end('records');
    return true;
  },
};

const app: App = { ...routedApp, texts: { optIn: OPT_IN } };
const APP_ENV: Env = { MAIN_LINE: '+15555550201', AFTER_HOURS_DESK: '+15555550202', VIP_DESK: '+15555550203', SPANISH_LINE: '+15555550312' };

const servers: RunningServer[] = [];
const dirs: string[] = [];
beforeEach(() => resetAppsForTest());
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  resetAppsForTest();
});

interface Booted { base: string; dir: string; provider: ReturnType<typeof fakeTextProvider>; logs: string[]; verified: string[] }

async function boot(env: Env = {}, o: { converse?: boolean; turnstile?: boolean } = {}): Promise<Booted> {
  const dir = mkdtempSync(join(tmpdir(), 'optin-'));
  dirs.push(dir);
  const server: Env = {
    PUBLIC_HOST: 'localhost', TWILIO_AUTH_TOKEN: 'authtok', HANDOFF_NUMBER: '+15551234567', PORT: '0', TODAY_OVERRIDE: '2026-12-07', TRACE_DIR: join(dir, 'traces'),
    AUDIT_DIR: join(dir, 'audit'), AUDIO_DIR: dir, NO_INPUT_MS: '0', DASHBOARD: 'off', ...(o.converse ? { VOICE_PROVIDERS: 'none', CHAT: 'on', CHAT_ALLOWED_ORIGINS: 'https://www.example.com', JEV_CLIENT: 'stub' } : {}),
  };
  const provider = fakeTextProvider();
  const logs: string[] = [];
  const verified: string[] = [];
  const turnstileFetch = (async (url: string | URL | Request, init?: RequestInit) => {
    verified.push(`${String(url)} ${String(init?.body)}`);
    return new Response(JSON.stringify({ success: o.turnstile !== false, 'error-codes': o.turnstile === false ? ['invalid-input-response'] : [], hostname: 'localhost', action: 'optin' }), { status: 200 });
  }) as typeof fetch;
  const all: Env = {
    ...server, ...APP_ENV, TEXT_FROM: FROM, TWILIO_ACCOUNT_SID: `AC${'2'.repeat(32)}`, TEXT_CONSENT: 'required', TEXT_CONSENT_DIR: join(dir, 'consent'),
    TURNSTILE_SITE_KEY: '1x00000000000000000000AA', TURNSTILE_SECRET_KEY: 'test-secret', ...env,
  };
  const running = await startServer(loadConfig(server), {
    host: '127.0.0.1', client: o.converse ? yesJev() : new HeuristicStubClient({ todayIso: '2026-12-07' }), log: (l) => void logs.push(l), textProvider: provider, env: all, turnstileFetch,
    ...(o.converse ? { converseModel: () => fakeModel([]) } : { routes: () => ({ routes: [consolePage] }) }),
  });
  servers.push(running);
  return { base: `http://127.0.0.1:${running.port}`, dir, provider, logs, verified };
}

async function signUp(base: string, appId: string, o: { turnstile?: boolean; number?: string } = {}): Promise<{ status: number; html: string }> {
  const page = await (await fetch(`${base}/${appId}${OPT_IN_PATH}`)).text();
  const token = /name="token" value="([^"]+)"/.exec(page)?.[1] ?? '';
  const form = new URLSearchParams({ token, number: o.number ?? '555-555-0177', consent: 'yes', ...(o.turnstile === false ? {} : { 'cf-turnstile-response': 'XXXX.DUMMY.TOKEN' }) });
  const res = await fetch(`${base}/${appId}${OPT_IN_PATH}`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', origin: base, 'user-agent': 'e2e' }, body: form.toString() });
  return { status: res.status, html: await res.text() };
}

function auditRows(dir: string): { type: string; callId: string; channel: string; detail: Record<string, unknown> }[] {
  const walk = (d: string): string[] => (existsSync(d) ? readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(d, e.name)) : e.name.endsWith('.jsonl') ? [join(d, e.name)] : [])) : []);
  return walk(dir).flatMap((f) => readFileSync(f, 'utf8').split('\n').filter((l) => l !== '').map((l) => JSON.parse(l) as never));
}

describe('the opt-in page on a scripted app (app.yaml texts.optIn)', () => {
  it('records a web consent in the app\'s store, texts the confirmation through the app\'s sender under required, and audits both by the last four', async () => {
    registerApp(app);
    const b = await boot();
    expect(b.logs.some((l) => l.includes('opt-in page'))).toBe(false);
    const r = await signUp(b.base, app.id);
    expect(r.status).toBe(200);
    const kept = fileConsentStore(join(b.dir, 'consent')).latest(app.id, NUMBER);
    expect(kept).toMatchObject({ status: 'granted', source: 'web', asked: OPT_IN.wording, answered: 'box ticked (page version 2026-12-07)', evidence: { turnstile: true, userAgent: 'e2e' } });
    expect(b.provider.sent).toEqual([expect.objectContaining({ from: FROM, to: NUMBER, body: OPT_IN.confirmation })]);
    expect(b.verified).toEqual([`${TURNSTILE_VERIFY_URL} ${new URLSearchParams({ secret: 'test-secret', response: 'XXXX.DUMMY.TOKEN', remoteip: '127.0.0.1' }).toString()}`]);
    const rows = auditRows(join(b.dir, 'audit'));
    expect(rows.find((x) => x.type === 'consent')).toMatchObject({ callId: kept!.id, channel: 'sms', detail: { id: kept!.id, number: '...0177', status: 'granted', source: 'web' } });
    expect(rows.find((x) => x.type === 'text_sent')).toMatchObject({ channel: 'sms', detail: { number: '...0177', status: 'queued' } });
    expect(JSON.stringify(rows)).not.toContain('5555550177');
  });

  it('the page\'s confirmations never use the app\'s hour of texts (TEXT_LIMIT_PER_HOUR): each is sent, held to the page\'s own limits (final review, 2026-12-07)', async () => {
    registerApp(app);
    const b = await boot({ TEXT_LIMIT_PER_HOUR: '1' });
    expect((await signUp(b.base, app.id, { number: '555-555-0171' })).status).toBe(200);
    expect((await signUp(b.base, app.id, { number: '555-555-0172' })).status).toBe(200);
    expect(b.provider.sent.map((s) => s.to)).toEqual(['+15555550171', '+15555550172']);
    expect(auditRows(join(b.dir, 'audit')).filter((x) => x.type === 'text_sent').map((x) => x.detail.status)).toEqual(['queued', 'queued']);
  });

  it('the page is public and the app\'s console pages stay local', async () => {
    registerApp(app);
    const b = await boot();
    const through = { headers: { 'x-forwarded-for': '203.0.113.9', host: 'line.example.com' } };
    expect((await fetch(`${b.base}/${app.id}${OPT_IN_PATH}`, through)).status).toBe(200);
    expect((await fetch(`${b.base}/records`, through)).status).toBe(404);
    expect((await fetch(`${b.base}/records`)).status).toBe(200);
  });

  it('a Turnstile token Cloudflare refuses records nothing and sends nothing', async () => {
    registerApp(app);
    const b = await boot({}, { turnstile: false });
    expect((await signUp(b.base, app.id)).status).toBe(403);
    expect(fileConsentStore(join(b.dir, 'consent')).latest(app.id, NUMBER)).toBeNull();
    expect(b.provider.sent).toEqual([]);
  });

  it('with TEXT_OPTIN_TURNSTILE=off the page takes a consent without Turnstile', async () => {
    registerApp(app);
    const b = await boot({ TEXT_OPTIN_TURNSTILE: 'off', TURNSTILE_SITE_KEY: '', TURNSTILE_SECRET_KEY: '' });
    expect(b.logs.some((l) => l.startsWith('WARNING:') && l.includes('TEXT_OPTIN_TURNSTILE=off'))).toBe(true);
    expect((await signUp(b.base, app.id, { turnstile: false })).status).toBe(200);
    expect(b.verified).toEqual([]);
    expect(fileConsentStore(join(b.dir, 'consent')).latest(app.id, NUMBER)?.evidence.turnstile).toBe(false);
  });

  it('with TEXT_CONSENT off the page is served, takes no consent and says why, and the start warns', async () => {
    registerApp(app);
    const b = await boot({ TEXT_CONSENT: 'off' });
    expect(b.logs.some((l) => l.startsWith('WARNING:') && l.includes('TEXT_CONSENT'))).toBe(true);
    expect(await (await fetch(`${b.base}/${app.id}${OPT_IN_PATH}`)).text()).toContain('not open');
    expect((await signUp(b.base, app.id)).status).toBe(503);
    expect(b.provider.sent).toEqual([]);
  });

  it('an app with no texts.optIn has no page', async () => {
    registerApp(routedApp);
    const b = await boot();
    expect((await fetch(`${b.base}/${routedApp.id}${OPT_IN_PATH}`)).status).toBe(404);
  });
});

describe('the opt-in page on an agent app (agent.yaml texts.optIn)', () => {
  it('is mounted at /<app id>/texts and records as a scripted app\'s does', async () => {
    const fixture = converseFixture().app;
    registerConverseApp({ ...fixture, business: { ...fixture.business, texts: { optIn: OPT_IN } } });
    const b = await boot({}, { converse: true });
    expect((await signUp(b.base, fixture.id)).status).toBe(200);
    expect(fileConsentStore(join(b.dir, 'consent')).latest(fixture.id, NUMBER)?.status).toBe('granted');
    expect(b.provider.sent.map((s) => s.body)).toEqual([OPT_IN.confirmation]);
  });
});
