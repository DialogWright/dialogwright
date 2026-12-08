import { afterEach, describe, expect, it, vi } from 'vitest';
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startServer, type RunningServer } from './index';
import { loadConfig, type Env } from './config';
import { computeTwilioSignature } from './signature';
import { registerApp, resetAppsForTest } from '../core/app/registry';
import type { App } from '../core/app/types';
import { routedApp } from '../testing/routed/app';
import { HeuristicStubClient } from '../jev/heuristicStub';
import { fakeTextProvider } from '../texts/record';
import { fileConsentStore } from '../texts/consent';
import type { IncomingText, TextContext } from '../texts/types';
import { noulValue, type AnswerMap } from '../jev/types';

/**
 * Texts that come in (`POST /messages/twilio`): Twilio's signature checked as the voice webhook's is,
 * refused when invalid; the message's fields, its media by their URLs, handed to the app's onText with
 * the server's sender; Twilio answered with an empty response; the message and each text sent recorded in
 * the app's audit, numbers by their last four. The routed fixture app is given an onText that forwards
 * what comes in to a desk; the sender is a fake: no test reaches Twilio.
 */

const TOKEN = 'authtok';
const DESK = '+15555550190';
const received: { m: IncomingText; ctx: TextContext }[] = [];
/** What the hook read of a reply that begins "yes" (ctx.decide), in order. */
const decided: (AnswerMap | null)[] = [];
const app: App = {
  ...routedApp,
  async onText(m, ctx) {
    received.push({ m, ctx });
    if (m.body.startsWith('yes')) decided.push(await ctx.decide({ confirmsYes: { type: 'noul', instructions: 'Does the reply say yes to the offer it answers?' } }, { offer: 'Reply to accept.' }));
    if (m.body === 'ping') await ctx.texts?.send({ to: m.from, body: 'pong' });
    await ctx.texts?.send({ to: ctx.env('DESK_PHONE') ?? '', body: `From ...${m.from.slice(-4)}: ${m.body}`, media: m.media.map((x) => x.url) });
  },
};
resetAppsForTest();
registerApp(app);

let running: RunningServer | null = null;
const dirs: string[] = [];
afterEach(async () => {
  await running?.close();
  running = null;
  received.length = 0;
  decided.length = 0;
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const APP_ENV: Env = { MAIN_LINE: '+15555550201', AFTER_HOURS_DESK: '+15555550202', VIP_DESK: '+15555550203', SPANISH_LINE: '+15555550312' };

async function start(env: Env = {}): Promise<{ base: string; audit: string; provider: ReturnType<typeof fakeTextProvider> }> {
  const dir = mkdtempSync(join(tmpdir(), 'messages-'));
  dirs.push(dir);
  const server: Env = { PUBLIC_HOST: 'localhost', TWILIO_AUTH_TOKEN: TOKEN, HANDOFF_NUMBER: '+15551234567', PORT: '0', TODAY_OVERRIDE: '2026-09-18', TRACE_DIR: join(dir, 'traces'), AUDIT_DIR: join(dir, 'audit'), AUDIO_DIR: dir, NO_INPUT_MS: '0', DASHBOARD: 'off' };
  const provider = fakeTextProvider();
  running = await startServer(loadConfig(server), {
    host: '127.0.0.1', client: new HeuristicStubClient({ todayIso: '2026-09-18' }), log: () => {}, textProvider: provider,
    env: { ...server, ...APP_ENV, TEXT_FROM: '+15555550100', TWILIO_ACCOUNT_SID: `AC${'2'.repeat(32)}`, DESK_PHONE: DESK, ...env },
  });
  return { base: `http://127.0.0.1:${running.port}`, audit: join(dir, 'audit'), provider };
}

/** A message posted as Twilio posts it, signed with the account's token (or not). */
async function post(base: string, params: Record<string, string>, sign: string | null = TOKEN): Promise<{ status: number; text: string; type: string | null }> {
  const headers: Record<string, string> = { 'content-type': 'application/x-www-form-urlencoded' };
  if (sign !== null) headers['x-twilio-signature'] = computeTwilioSignature('https://localhost/messages/twilio', params, sign);
  const res = await fetch(`${base}/messages/twilio`, { method: 'POST', headers, body: new URLSearchParams(params).toString() });
  return { status: res.status, text: await res.text(), type: res.headers.get('content-type') };
}

/** Every audit row written so far, in order. */
function auditRows(dir: string): { type: string; callId: string; channel: string; detail: Record<string, unknown> }[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((f) => f.endsWith('.jsonl')).flatMap((f) => readFileSync(join(dir, f), 'utf8').split('\n').filter((l) => l !== '').map((l) => JSON.parse(l) as never));
}

const PHOTO = { MessageSid: 'SM00000000000000000000000000000001', From: '+15555550177', To: '+15555550201', Body: 'here it is', NumMedia: '2', MediaUrl0: 'https://api.twilio.com/2010-04-01/Accounts/AC1/Messages/MM1/Media/ME1', MediaContentType0: 'image/jpeg', MediaUrl1: 'https://api.twilio.com/2010-04-01/Accounts/AC1/Messages/MM1/Media/ME2', MediaContentType1: 'image/png' };

describe('POST /messages/twilio', () => {
  it('a signed message reaches the app\'s hook with its media URLs, Twilio gets an empty answer, and the app\'s forward carries the URLs', async () => {
    const { base, audit, provider } = await start();
    const r = await post(base, PHOTO);
    expect(r).toEqual({ status: 200, text: '<?xml version="1.0" encoding="UTF-8"?><Response/>', type: 'text/xml' });
    await vi.waitFor(() => expect(provider.sent).toHaveLength(1));
    expect(received[0]!.m).toEqual({
      id: PHOTO.MessageSid, from: '+15555550177', to: '+15555550201', body: 'here it is', provider: 'twilio',
      media: [{ url: PHOTO.MediaUrl0, contentType: 'image/jpeg' }, { url: PHOTO.MediaUrl1, contentType: 'image/png' }],
    });
    // The app's own settings (ctx.env) and its systems reach the hook.
    expect(received[0]!.ctx.env('DESK_PHONE')).toBe(DESK);
    expect(received[0]!.ctx.sys).toBeDefined();
    expect(provider.sent[0]).toEqual({ from: '+15555550100', to: DESK, body: 'From ...0177: here it is', media: [PHOTO.MediaUrl0, PHOTO.MediaUrl1] });
    // Recorded: the message under its id on the sms channel, then the forward; no number whole, no words, no URL.
    await vi.waitFor(() => expect(auditRows(audit).map((x) => x.type)).toEqual(['text_received', 'text_sent']));
    const rows = auditRows(audit);
    expect(rows[0]).toMatchObject({ callId: PHOTO.MessageSid, channel: 'sms', detail: { number: '...0177', bodyLength: 10, media: 2, id: PHOTO.MessageSid, status: 'received', provider: 'twilio' } });
    expect(rows[1]).toMatchObject({ callId: PHOTO.MessageSid, channel: 'sms', detail: { number: '...0190', bodyLength: 24, media: 2, id: 'SMfake1', status: 'queued' } });
    const all = JSON.stringify(rows);
    for (const secret of ['5555550177', '5555550190', 'here it is', 'ME1']) expect(all).not.toContain(secret);
  });

  it('a message Twilio sends again (the same MessageSid) gets the empty answer and is handed to the app once (call 46)', async () => {
    const { base, audit, provider } = await start();
    expect((await post(base, PHOTO)).status).toBe(200);
    await vi.waitFor(() => expect(provider.sent).toHaveLength(1));
    expect(await post(base, PHOTO)).toMatchObject({ status: 200, text: '<?xml version="1.0" encoding="UTF-8"?><Response/>' });
    await new Promise((r) => setTimeout(r, 50));
    expect(received).toHaveLength(1);
    expect(provider.sent).toHaveLength(1);
    expect(auditRows(audit).filter((x) => x.type === 'text_received')).toHaveLength(1);
  });

  it('media not at Twilio\'s URLs are dropped before the app sees them, and the drop recorded', async () => {
    const { base, audit } = await start();
    expect((await post(base, { ...PHOTO, MessageSid: 'SM00000000000000000000000000000009', MediaUrl1: 'https://example.com/x.jpg' })).status).toBe(200);
    await vi.waitFor(() => expect(received).toHaveLength(1));
    expect(received[0]!.m.media.map((x) => x.url)).toEqual([PHOTO.MediaUrl0]);
    await vi.waitFor(() => expect(auditRows(audit).find((x) => x.type === 'text_received')?.detail).toMatchObject({ media: 1, mediaDropped: 1 }));
  });

  it('a send over the per-number limit is refused and recorded limited (TEXT_LIMIT_PER_NUMBER)', async () => {
    const { base, audit, provider } = await start({ TEXT_LIMIT_PER_NUMBER: '1' });
    await post(base, PHOTO);
    await post(base, { ...PHOTO, MessageSid: 'SM00000000000000000000000000000002' });
    await vi.waitFor(() => expect(auditRows(audit).filter((x) => x.type === 'text_sent')).toHaveLength(2));
    expect(provider.sent).toHaveLength(1);
    expect(auditRows(audit).filter((x) => x.type === 'text_sent').map((x) => x.detail.status)).toEqual(['queued', 'limited']);
  });

  it('the hook asks the decision model about the text (ctx.decide): the server\'s client answers, and the asking is recorded beside the message with no words', async () => {
    const { base, audit, provider } = await start();
    expect((await post(base, { ...PHOTO, Body: 'yes please, go ahead', NumMedia: '0' })).status).toBe(200);
    await vi.waitFor(() => expect(provider.sent).toHaveLength(1));
    // The server's client (the heuristic stub here) read the text's words.
    expect(noulValue(decided[0]!, 'confirmsYes')).toBeGreaterThan(0.5);
    await vi.waitFor(() => expect(auditRows(audit).map((x) => x.type)).toEqual(['text_received', 'text_decision', 'text_sent']));
    const row = auditRows(audit)[1]!;
    expect(row).toMatchObject({ callId: PHOTO.MessageSid, channel: 'sms', detail: { questions: ['confirmsYes'], answers: ['confirmsYes 0.9'], about: ['offer'], source: 'stub:heuristic', estimated: true, error: null } });
    expect(row.detail.inputTokens).toBeGreaterThan(0);
    expect(JSON.stringify(row)).not.toContain('go ahead');
    expect(JSON.stringify(row)).not.toContain('Reply to accept');
  });

  it('a bad signature is refused, and nothing reaches the app', async () => {
    const { base, provider } = await start();
    expect((await post(base, PHOTO, 'wrong')).status).toBe(403);
    expect((await post(base, PHOTO, null)).status).toBe(403);
    expect(received).toEqual([]);
    expect(provider.sent).toEqual([]);
  });

  it('a post that names no message is a 400', async () => {
    const { base } = await start();
    expect((await post(base, { From: '+15555550177', Body: 'hi' })).status).toBe(400);
  });

  it('with no sender (TEXT_FROM unset), the message is still recorded and handed to the app, which has none to send with', async () => {
    const { base, audit, provider } = await start({ TEXT_FROM: '' });
    expect((await post(base, PHOTO)).status).toBe(200);
    await vi.waitFor(() => expect(received).toHaveLength(1));
    expect(received[0]!.ctx.texts).toBeUndefined();
    expect(provider.sent).toEqual([]);
    await vi.waitFor(() => expect(auditRows(audit).map((x) => x.type)).toEqual(['text_received']));
  });
});

describe('TEXT_CONSENT', () => {
  const ping = (n: number, body: string, from = '+15555550177') => ({ ...PHOTO, MessageSid: `SM${String(n).padStart(32, '0')}`, From: from, Body: body, NumMedia: '0' });
  const consentEnv = (): { dir: string; env: Env } => {
    const dir = mkdtempSync(join(tmpdir(), 'consent-'));
    dirs.push(dir);
    return { dir, env: { TEXT_CONSENT: 'required', TEXT_CONSENT_DIR: dir, TEXT_LIMIT_EXEMPT: DESK } };
  };
  const sentTo = (audit: string) => auditRows(audit).filter((x) => x.type === 'text_sent' && x.detail.number === '...0177').map((x) => x.detail.status);

  it('STOP refuses the next text and START allows it again', async () => {
    const { dir, env } = consentEnv();
    const store = fileConsentStore(dir);
    store.append({ app: 'routed', number: '+15555550177', status: 'granted', source: 'web', asked: 'a', answered: 'b', evidence: {} }, Date.now());
    const { base, audit, provider } = await start(env);
    await post(base, ping(1, 'ping'));
    await vi.waitFor(() => expect(sentTo(audit)).toEqual(['queued']));
    await post(base, ping(2, 'STOP'));
    await vi.waitFor(() => expect(store.latest('routed', '+15555550177')?.status).toBe('revoked'));
    await post(base, ping(3, 'ping'));
    await vi.waitFor(() => expect(sentTo(audit)).toEqual(['queued', 'no-consent']));
    await post(base, ping(4, ' Start '));
    await vi.waitFor(() => expect(store.latest('routed', '+15555550177')?.status).toBe('granted'));
    await post(base, ping(5, 'ping'));
    await vi.waitFor(() => expect(sentTo(audit)).toEqual(['queued', 'no-consent', 'queued']));
    expect(provider.sent.filter((s) => s.body === 'pong')).toHaveLength(2);
    // The keyword is recorded: source keyword, the words answered, and an audit row with the number by its last four.
    const rec = store.latest('routed', '+15555550177')!;
    expect(rec).toMatchObject({ source: 'keyword', asked: '', answered: ' Start ' });
    const rows = auditRows(audit).filter((x) => x.type === 'consent');
    expect(rows.map((x) => x.detail.status)).toEqual(['revoked', 'granted']);
    expect(rows[0]).toMatchObject({ callId: ping(2, '').MessageSid, channel: 'sms', detail: { number: '...0177', source: 'keyword' } });
    expect(JSON.stringify(rows)).not.toContain('5555550177');
    // The text is handed to the app as before.
    expect(received.map((r) => r.m.body)).toContain('STOP');
  });

  it('a STOP the store cannot keep still holds the number from texts, until a START is recorded', async () => {
    const { dir, env } = consentEnv();
    const store = fileConsentStore(dir);
    store.append({ app: 'routed', number: '+15555550177', status: 'granted', source: 'web', asked: 'a', answered: 'b', evidence: {} }, Date.now());
    const day = join(dir, 'routed', readdirSync(join(dir, 'routed'))[0]!);
    const { base, audit } = await start(env);
    chmodSync(day, 0o400);
    try {
      await post(base, ping(1, 'STOP'));
      await vi.waitFor(() => expect(received.map((r) => r.m.body)).toContain('STOP'));
      expect(store.latest('routed', '+15555550177')?.status).toBe('granted');
      await post(base, ping(2, 'ping'));
      await vi.waitFor(() => expect(sentTo(audit)).toEqual(['no-consent']));
      chmodSync(day, 0o600);
      await post(base, ping(3, 'start'));
      await vi.waitFor(() => expect(store.latest('routed', '+15555550177')?.status).toBe('granted'));
      await vi.waitFor(() => expect(auditRows(audit).filter((x) => x.type === 'consent')).toHaveLength(1));
      await post(base, ping(4, 'ping'));
      await vi.waitFor(() => expect(sentTo(audit)).toEqual(['no-consent', 'queued']));
    } finally {
      chmodSync(day, 0o600);
    }
  });

  it('a STOP whose received row the audit cannot write is still kept, refuses the next text, and a text the provider does deliver again is handled, not dropped as seen (final review, 2026-12-07)', async () => {
    const { dir, env } = consentEnv();
    const store = fileConsentStore(dir);
    store.append({ app: 'routed', number: '+15555550177', status: 'granted', source: 'web', asked: 'a', answered: 'b', evidence: {} }, Date.now());
    const { base, audit } = await start(env);
    // The audit's folder and day files read-only: the received row's append throws.
    const lock = (mode: number): void => {
      for (const f of existsSync(audit) ? readdirSync(audit) : []) chmodSync(join(audit, f), mode === 0o500 ? 0o400 : 0o600);
      chmodSync(audit, mode);
    };
    lock(0o500);
    try {
      await post(base, ping(1, 'STOP'));
      await vi.waitFor(() => expect(store.latest('routed', '+15555550177')?.status).toBe('revoked'));
      await new Promise((r) => setTimeout(r, 50));
      expect(received.map((r) => r.m.body)).not.toContain('STOP');
    } finally {
      lock(0o700);
    }
    await post(base, ping(2, 'ping'));
    await vi.waitFor(() => expect(sentTo(audit)).toEqual(['no-consent']));
    // The provider delivers the STOP again (carriers do not resend after a 200, but one that does): handled this time (recorded, handed on), and kept once.
    await post(base, ping(1, 'STOP'));
    await vi.waitFor(() => expect(received.map((r) => r.m.body)).toContain('STOP'));
    await vi.waitFor(() => expect(auditRows(audit).filter((x) => x.type === 'text_received' && x.callId === ping(1, '').MessageSid)).toHaveLength(1));
    expect(store.history('routed', '+15555550177').map((r) => r.status)).toEqual(['granted', 'revoked']);
  });

  it('each STOP is a record of its own', async () => {
    const { dir, env } = consentEnv();
    const store = fileConsentStore(dir);
    const { base } = await start(env);
    await post(base, ping(1, 'stop'));
    await post(base, ping(2, 'STOP'));
    await vi.waitFor(() => expect(store.history('routed', '+15555550177')).toHaveLength(2));
    expect(store.history('routed', '+15555550177').map((r) => r.status)).toEqual(['revoked', 'revoked']);
  });

  it('record keeps STOP and sends as before', async () => {
    const { dir } = consentEnv();
    const store = fileConsentStore(dir);
    const { base, audit, provider } = await start({ TEXT_CONSENT: 'record', TEXT_CONSENT_DIR: dir });
    await post(base, ping(1, 'STOP'));
    await post(base, ping(2, 'ping'));
    await vi.waitFor(() => expect(sentTo(audit)).toEqual(['queued']));
    expect(store.latest('routed', '+15555550177')?.status).toBe('revoked');
    expect(provider.sent.some((s) => s.body === 'pong')).toBe(true);
  });

  it('off records nothing and a "yes" is no opt-in', async () => {
    const { dir } = consentEnv();
    const { base, audit } = await start();
    await post(base, ping(1, 'STOP'));
    await vi.waitFor(() => expect(received).toHaveLength(1));
    expect(auditRows(audit).some((x) => x.type === 'consent')).toBe(false);
    const on = consentEnv();
    await running?.close();
    const second = await start(on.env);
    await post(second.base, ping(2, 'yes'));
    await vi.waitFor(() => expect(received.length).toBeGreaterThan(1));
    expect(fileConsentStore(on.dir).latest('routed', '+15555550177')).toBeNull();
    void dir;
  });

  it('the server refuses to start with TEXT_CONSENT on and no TEXT_CONSENT_DIR', async () => {
    await expect(start({ TEXT_CONSENT: 'required' })).rejects.toThrow(/TEXT_CONSENT_DIR/);
  });
});
