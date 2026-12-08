import { afterEach, describe, expect, it } from 'vitest';
import { copyFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startServer, type RunningServer } from './index';
import { loadConfig, type Env } from './config';
import { hostRouting } from './host';
import { verifyChain } from '../audit/verify';
import type { JevClient } from '../jev/types';
import { auditRowsIn, BOOKING, CALLER, Chat, CHAT_ORIGIN as ORIGIN, DAY, done, says, SLOT, text, yesJev } from '../testing/converse/chat';
import type { ServerMessage } from '../channel/chat/protocol';
import type { ConverseModel, ModelEvent } from '../converse/model/types';
import { fakeModel } from '../converse/model/fake';
import { fakeTextProvider } from '../texts/record';
import type { ConverseApp } from '../converse/app';
import { defineConverseApp } from '../converse/app';
import { CONVERSE_FIXTURE_DIR, converseFixture } from '../testing/converse/app';
import { registerApp, resetAppsForTest } from '../core/app/registry';
import { callbackApp } from '../testing/callback/app';
import type { HostedApp } from './host';

/**
 * The web chat on the converse runtime: an agent app (src/testing/converse) served over the real chat
 * socket, its model a fake script. The greeting follows ready; a reply streamed in sentences reaches a
 * client as one `say` (and as `say_delta` pieces first to a client that asks for them); a read-back
 * answered yes books the visit; the audit is one chain and the trace holds converse records; and a
 * restart in the middle of a read-back resumes the chat on the new server, where the yes books it once.
 */

const READ_BACK = "A visit Tuesday, January 15, 9 to 12 for Sam Example, on the number you're calling from, ending in 0123. Is that right?";

const servers: RunningServer[] = [];
const sockets: Chat[] = [];
const dirs: string[] = [];
afterEach(async () => {
  for (const c of sockets.splice(0)) c.close();
  for (const s of servers.splice(0)) await s.close();
  await new Promise((r) => setTimeout(r, 20));
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function folder(): string {
  const d = mkdtempSync(join(tmpdir(), 'converse-chat-'));
  dirs.push(d);
  return d;
}

function settings(dir: string, extra: Record<string, string> = {}): Env {
  return {
    PUBLIC_HOST: 'localhost', VOICE_PROVIDERS: 'none', CHAT: 'on', CHAT_ALLOWED_ORIGINS: ORIGIN, PORT: '0',
    TRACE_DIR: join(dir, 'traces'), AUDIT_DIR: join(dir, 'audit'), AUDIO_DIR: dir, DASHBOARD: 'off', JEV_CLIENT: 'stub',
    ...extra,
  };
}

async function boot(app: ConverseApp, model: ConverseModel, env: Env, jev: JevClient = yesJev()): Promise<{ server: RunningServer; base: string; logs: string[] }> {
  const logs: string[] = [];
  const apps = hostRouting({ apps: [{ id: app.id, app, dir: app.dir, env, own: [], ignored: [] }], numbers: [], defaultApp: app.id, env });
  const server = await startServer(loadConfig(env), { host: '127.0.0.1', client: jev, log: (l) => logs.push(l), env, apps, converseModel: () => model });
  servers.push(server);
  return { server, base: `http://127.0.0.1:${server.port}`, logs };
}

const auditRows = (dir: string): { type: string; callId: string; detail: Record<string, unknown> }[] => auditRowsIn(join(dir, 'audit', 'converse'));

describe('the web chat on the converse runtime', () => {
  it('sends ready, then the greeting', async () => {
    const { app } = converseFixture();
    const { base } = await boot(app, fakeModel([]), settings(folder()));
    const c = await Chat.open(base, sockets);
    c.send({ type: 'start', v: 1 });
    await c.until((r) => r.some((m) => m.type === 'say'));
    expect(c.received[0]).toMatchObject({ type: 'ready', locale: 'en' });
    expect(c.received[1]).toEqual({ type: 'say', text: 'Example Visits, how can I help?', lang: 'en' });
    expect(c.received).toHaveLength(2);
  });

  it('sends a reply streamed in sentences as one say, and its sentences as say_delta first to a client that asks for them', async () => {
    const { app } = converseFixture();
    const script: ModelEvent[][] = [BOOKING[0]!, BOOKING[1]!, BOOKING[0]!, BOOKING[1]!];
    const { base } = await boot(app, fakeModel(script), settings(folder()));
    const plain = await Chat.open(base, sockets);
    plain.send({ type: 'start', v: 1 });
    await plain.until((r) => r.some((m) => m.type === 'say'));
    const reply = await plain.say(`Is there a visit free on ${DAY}?`);
    await new Promise((r) => setTimeout(r, 50));
    expect(plain.received.slice(-reply.length)).toEqual([{ type: 'say', text: 'Let me look. We have the morning, 9 to 12, or the afternoon. Which would suit you?', lang: 'en' }]);

    const streaming = await Chat.open(base, sockets);
    streaming.send({ type: 'start', v: 1, stream: true });
    await streaming.until((r) => r.some((m) => m.type === 'say'));
    const streamed = await streaming.say(`Is there a visit free on ${DAY}?`);
    expect(streamed.filter((m) => m.type === 'say_delta').map((m) => (m as { text: string }).text.trim())).toEqual(['Let me look.', 'We have the morning, 9 to 12, or the afternoon.', 'Which would suit you?']);
    expect(says(streamed)).toEqual(['Let me look. We have the morning, 9 to 12, or the afternoon. Which would suit you?']);
    expect(streamed.at(-1)!.type).toBe('say');
  });

  it('books a visit after its read-back is answered yes; the audit is one chain and the trace is the converse runtime\'s', async () => {
    const dir = folder();
    const { app, booked } = converseFixture();
    const { base } = await boot(app, fakeModel(BOOKING), settings(dir));
    const c = await Chat.open(base, sockets);
    c.send({ type: 'start', v: 1, context: { callerNumber: CALLER } });
    await c.until((r) => r.some((m) => m.type === 'say'));
    const session = (c.received[0] as Extract<ServerMessage, { type: 'ready' }>).session;
    await c.say(`Is there a visit free on ${DAY}?`);
    expect(says(await c.say('The morning please, for Sam Example, on this number.'))).toEqual([READ_BACK]);
    expect(booked).toEqual([]);
    expect(says(await c.say('yes, that is right'))).toEqual(['You are booked for Tuesday morning.']);
    expect(booked).toMatchObject([{ window: SLOT, name: 'Sam Example', phone: CALLER }]);
    const last = await c.say('That is all, thanks.');
    await c.until((r) => r.some((m) => m.type === 'end'));
    expect(says(last)).toEqual(['Thanks for getting in touch. Goodbye.']);
    expect(c.received.at(-1)).toEqual({ type: 'end' });
    expect(await c.closed).toBe(1000);

    await new Promise((r) => setTimeout(r, 50));
    const auditDir = join(dir, 'audit', 'converse');
    for (const f of readdirSync(auditDir).filter((n) => n.endsWith('.jsonl'))) expect(verifyChain(join(auditDir, f))).toMatchObject({ ok: true });
    const rows = auditRows(dir).filter((r) => r.callId === session);
    expect(rows.filter((r) => r.type === 'confirmed').map((r) => r.detail.action)).toEqual(['book']);
    expect(rows.filter((r) => r.type === 'gate').map((r) => `${r.detail.tool} ${r.detail.verdict}`)).toEqual(['availability ALLOW', 'book BLOCK', 'book ALLOW']);
    expect(rows.at(-1)).toMatchObject({ type: 'call_ended', detail: { reason: 'completed' } });

    const trace = readFileSync(join(dir, 'traces', 'converse', `${session}.jsonl`), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(trace.map((r) => [r.kind, r.v, r.turnIndex])).toEqual([['converse', 3, 0], ['converse', 3, 1], ['converse', 3, 2], ['converse', 3, 3], ['converse', 3, 4]]);
    expect(trace[2]).toMatchObject({ said: 'The morning please, for Sam Example, on this number.', tools: [{ name: 'book', outcome: 'readBack', args: { phone: expect.stringMatching(/0123$/) } }] });
    expect(trace[3]).toMatchObject({ readBack: { confirmed: true }, tools: [{ name: 'book', outcome: 'confirmed' }] });
    // The caller's number reaches the tool whole and the records by its last four.
    expect(JSON.stringify(trace)).not.toContain(CALLER);
  });

  it('lists a converse chat on the console\'s Calls page, and its detail has its turns', async () => {
    const dir = folder();
    const { app } = converseFixture();
    const { base } = await boot(app, fakeModel(BOOKING), settings(dir, { DASHBOARD: 'on' }));
    const c = await Chat.open(base, sockets);
    c.send({ type: 'start', v: 1, context: { callerNumber: CALLER } });
    await c.until((r) => r.some((m) => m.type === 'say'));
    const session = (c.received[0] as Extract<ServerMessage, { type: 'ready' }>).session;
    await c.say(`Is there a visit free on ${DAY}?`);
    await c.say('The morning please, for Sam Example, on this number.');
    await c.say('yes');
    await c.say('That is all, thanks.');
    await c.until((r) => r.some((m) => m.type === 'end'));
    await new Promise((r) => setTimeout(r, 50));
    expect((await fetch(`${base}/dashboard`)).status).toBe(200);
    const calls = (await (await fetch(`${base}/dashboard/calls`)).json()) as { rows: Record<string, unknown>[] };
    expect(calls.rows).toEqual([expect.objectContaining({ callSid: session, app: 'converse', appName: 'Example Visits', channel: 'chat', from: 'web chat', turns: 4, tasks: [{ id: 'book', label: 'book' }], ending: { kind: 'handled', text: 'handled' } })]);
    const replay = (await (await fetch(`${base}/dashboard/traces/${session}?app=converse`)).json()) as { app: string; records: Record<string, unknown>[] };
    expect(replay.app).toBe('converse');
    expect(replay.records.map((r) => r.kind)).toEqual(['converse', 'converse', 'converse', 'converse', 'converse']);
    // The line as the trace keeps it: each value the business records masked (agent.yaml audit), masked.
    expect(replay.records[2]).toMatchObject({ said: 'The morning please, for Sam Example, on this number.', spokenText: 'A visit • for <11 chars>, on ...0123. Is that right?', tools: [{ name: 'book', outcome: 'readBack' }] });
    expect(JSON.stringify(replay)).not.toContain(CALLER);
  });

  it('takes no caller number from a chat\'s context unless app.yaml says so', async () => {
    const dir = folder();
    // The fixture's agent.yaml with an app.yaml that does not say chat.callerNumberFromContext: false.
    const own = join(dir, 'converse');
    rmSync(own, { recursive: true, force: true });
    const { mkdirSync } = await import('node:fs');
    mkdirSync(own);
    copyFileSync(join(CONVERSE_FIXTURE_DIR, 'agent.yaml'), join(own, 'agent.yaml'));
    writeFileSync(join(own, 'app.yaml'), 'id: converse\nmode: agent\n');
    const app = defineConverseApp(own, { tools: { availability: async () => [{ id: SLOT, label: 'Tuesday, January 15, 9 to 12' }], book: async () => 'booked' } });
    expect(app.chat.callerNumberFromContext).toBe(false);
    const model = fakeModel([BOOKING[0]!, BOOKING[1]!, BOOKING[2]!, [text('What number should we use?'), done()]]);
    const { base } = await boot(app, model, settings(dir));
    const c = await Chat.open(base, sockets);
    c.send({ type: 'start', v: 1, context: { callerNumber: CALLER } });
    await c.until((r) => r.some((m) => m.type === 'say'));
    await c.say(`Is there a visit free on ${DAY}?`);
    expect(says(await c.say('The morning, for Sam Example, on this number.'))).toEqual(['What number should we use?']);
    const results = model.requests.at(-1)!.messages.flatMap((m) => m.content).filter((x) => x.type === 'tool_result');
    expect(results.at(-1)).toMatchObject({ isError: true, content: expect.stringContaining('not known on this call') });
  });

  it('resumes a chat in the middle of a read-back on a restarted server, where the yes books it once', async () => {
    const dir = folder();
    const env = settings(dir, { SESSION_STORE: `file:${join(dir, 'sessions')}` });
    const { app, booked, calendar } = converseFixture();
    // One script across both servers: the model is asked where the chat left off.
    const model = fakeModel(BOOKING);
    const first = await boot(app, model, env);
    const c = await Chat.open(first.base, sockets);
    c.send({ type: 'start', v: 1, context: { callerNumber: CALLER } });
    await c.until((r) => r.some((m) => m.type === 'say'));
    const ready = c.received[0] as Extract<ServerMessage, { type: 'ready' }>;
    await c.say(`Is there a visit free on ${DAY}?`);
    expect(says(await c.say('The morning please, for Sam Example, on this number.'))).toEqual([READ_BACK]);
    await new Promise((r) => setTimeout(r, 50));
    await first.server.close();
    servers.splice(servers.indexOf(first.server), 1);
    expect(await c.closed).toBe(1001);
    const chats = join(dir, 'sessions', 'chats');
    expect(readdirSync(chats)).toHaveLength(1);
    const saved = JSON.parse(readFileSync(join(chats, readdirSync(chats)[0]!), 'utf8')) as { schema: unknown; session: { kind: string; pending: unknown } };
    expect(saved.schema).toBe('converse-1');
    expect(saved.session).toMatchObject({ kind: 'converse', pending: { action: 'book' } });

    const second = await boot(app, model, env);
    const d = await Chat.open(second.base, sockets);
    d.send({ type: 'start', v: 1, resume: ready.resume });
    const [back] = await d.until((r) => r.length >= 1);
    expect(back).toMatchObject({ type: 'ready', session: ready.session, locale: 'en' });
    expect(second.logs).toContain(`chat ${ready.session}: restored from the session store`);
    expect(says(await d.say('yes'))).toEqual(['You are booked for Tuesday morning.']);
    expect(booked).toHaveLength(1);
    expect((calendar as unknown as { bookings: unknown[] }).bookings).toHaveLength(1);
    const rows = auditRows(dir).filter((r) => r.callId === ready.session);
    expect(rows.filter((r) => r.type === 'confirmed').map((r) => r.detail.action)).toEqual(['book']);
    const auditDir = join(dir, 'audit', 'converse');
    for (const f of readdirSync(auditDir).filter((n) => n.endsWith('.jsonl'))) expect(verifyChain(join(auditDir, f))).toMatchObject({ ok: true });
    expect(existsSync(join(dir, 'traces', 'converse', `${ready.session}.jsonl`))).toBe(true);
  }, 20_000);

  it('serves an agent app\'s own pages under its id', async () => {
    const own = join(folder(), 'converse');
    const { mkdirSync } = await import('node:fs');
    mkdirSync(own);
    copyFileSync(join(CONVERSE_FIXTURE_DIR, 'agent.yaml'), join(own, 'agent.yaml'));
    writeFileSync(join(own, 'app.yaml'), 'id: converse\nmode: agent\n');
    const page = {
      label: 'a page', path: '/hello', localOnly: false,
      handle: async (_req: unknown, res: import('node:http').ServerResponse) => {
        res.writeHead(200, { 'content-type': 'text/plain' }).end('hello from the app');
        return true;
      },
    };
    const app = defineConverseApp(own, { tools: { availability: async () => [], book: async () => 'booked' }, pages: { routes: [page] } });
    const { base } = await boot(app, fakeModel([]), settings(folder()));
    const res = await fetch(`${base}/converse/hello`);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('hello from the app');
  });

  it('gives an agent app\'s actions its settings (ctx.env), the app\'s own over the server\'s', async () => {
    const dir = folder();
    const read: (string | undefined)[] = [];
    const app = defineConverseApp(CONVERSE_FIXTURE_DIR, {
      tools: {
        availability: async () => [{ id: SLOT, label: '9 to 12' }],
        book: async (_p, ctx) => (read.push(ctx.env('VISIT_DESK'), ctx.env('NOT_SET')), 'booked'),
      },
    });
    const env = settings(dir, { VISIT_DESK: 'desk-2' });
    const apps = hostRouting({ apps: [{ id: app.id, app, dir: app.dir, env, settings: { ...env, VISIT_DESK: 'desk-own' }, own: [], ignored: [] }], numbers: [], defaultApp: app.id, env });
    const server = await startServer(loadConfig(env), { host: '127.0.0.1', client: yesJev(), log: () => {}, env, apps, converseModel: () => fakeModel(BOOKING) });
    servers.push(server);
    const c = await Chat.open(`http://127.0.0.1:${server.port}`, sockets);
    c.send({ type: 'start', v: 1, context: { callerNumber: CALLER } });
    await c.until((r) => r.some((m) => m.type === 'say'));
    await c.say(`Is there a visit free on ${DAY}?`);
    await c.say('The morning please, for Sam Example, on this number.');
    await c.say('yes');
    expect(read).toEqual(['desk-own', undefined]);
  });

  it('reads agent.yaml\'s env references from the app\'s own settings as the server starts, never from the process at load', async () => {
    const dir = folder();
    const own = join(dir, 'converse');
    const { mkdirSync } = await import('node:fs');
    mkdirSync(own);
    writeFileSync(join(own, 'agent.yaml'), `${readFileSync(join(CONVERSE_FIXTURE_DIR, 'agent.yaml'), 'utf8').replace('sources:\n', 'sources:\n  accounts:\n    - { name: Example Regular, numbers: [env.VISIT_REGULAR_LINE] }\n')}`);
    writeFileSync(join(own, 'app.yaml'), 'id: converse\nmode: agent\nchat:\n  callerNumberFromContext: true\n');
    expect(process.env.VISIT_REGULAR_LINE).toBeUndefined();
    const app = defineConverseApp(own, { tools: { availability: async () => [], book: async () => 'booked' } });
    // Made with the app, the reference is kept as it is written: no setting is read until a server starts.
    expect(app.business.sources.accounts![0]!.numbers).toEqual(['env.VISIT_REGULAR_LINE']);
    const env = settings(dir);
    const model = fakeModel([[text('Hello again.'), done()]]);
    const apps = hostRouting({ apps: [{ id: app.id, app, dir: app.dir, env, settings: { ...env, VISIT_REGULAR_LINE: CALLER }, own: [], ignored: [] }], numbers: [], defaultApp: app.id, env });
    const server = await startServer(loadConfig(env), { host: '127.0.0.1', client: yesJev(), log: () => {}, env, apps, converseModel: () => model });
    servers.push(server);
    const c = await Chat.open(`http://127.0.0.1:${server.port}`, sockets);
    c.send({ type: 'start', v: 1, context: { callerNumber: CALLER } });
    await c.until((r) => r.some((m) => m.type === 'say'));
    await c.say('hi');
    expect(model.requests[0]!.system).toContain('on file for the account "Example Regular"');
  });

  it('makes an agent app\'s pages as the server starts, with its settings, its sender, the clock and the log', async () => {
    const dir = folder();
    let given: { base: string; desk: string | undefined; texts: boolean; now: number } | null = null;
    const page = {
      label: 'a page', path: '/hello', localOnly: false,
      handle: async (_req: unknown, res: import('node:http').ServerResponse) => (res.writeHead(200, { 'content-type': 'text/plain' }).end('hello'), true),
    };
    const app = defineConverseApp(CONVERSE_FIXTURE_DIR, {
      tools: { availability: async () => [], book: async () => 'booked' },
      pages: (deps) => {
        given = { base: deps.base, desk: deps.env('VISIT_DESK'), texts: deps.texts !== undefined, now: deps.now() };
        deps.log('made the page');
        return { routes: [page] };
      },
    });
    expect(given).toBeNull();
    const env = settings(dir, { TEXT_FROM: '+15555550100', TWILIO_ACCOUNT_SID: `AC${'1'.repeat(32)}`, TWILIO_AUTH_TOKEN: 't' });
    const apps = hostRouting({ apps: [{ id: app.id, app, dir: app.dir, env, settings: { ...env, VISIT_DESK: 'desk-2' }, own: [], ignored: [] }], numbers: [], defaultApp: app.id, env });
    const logs: string[] = [];
    const server = await startServer(loadConfig(env), { host: '127.0.0.1', client: yesJev(), log: (l) => logs.push(l), env, apps, converseModel: () => fakeModel([]), textProvider: fakeTextProvider(), now: () => 1234 });
    servers.push(server);
    expect(given).toEqual({ base: '/converse', desk: 'desk-2', texts: true, now: 1234 });
    expect(logs.some((l) => l.includes('made the page'))).toBe(true);
    expect((await fetch(`http://127.0.0.1:${server.port}/converse/hello`)).status).toBe(200);
  });

  it("gives an agent app's pages its chat's path and a reader of a call's conversation", async () => {
    const dir = folder();
    type Deps = import('../converse/app').ConversePageDeps;
    let deps: Deps | null = null;
    const app = defineConverseApp(CONVERSE_FIXTURE_DIR, {
      tools: { availability: async () => [], book: async () => 'booked' },
      pages: (d) => ((deps = d), { routes: [] }),
    });
    const env = settings(dir);
    const apps = hostRouting({ apps: [{ id: app.id, app, dir: app.dir, env, own: [], ignored: [] }], numbers: [], defaultApp: app.id, env });
    const server = await startServer(loadConfig(env), { host: '127.0.0.1', client: yesJev(), log: () => {}, env, apps, converseModel: () => fakeModel([BOOKING[0]!]) });
    servers.push(server);
    const page = deps as Deps | null;
    expect(page!.chatPath).toBe('/chat');
    expect(await page!.readCall('no-such-call')).toBeNull();
    const c = await Chat.open(`http://127.0.0.1:${server.port}`, sockets);
    c.send({ type: 'start', v: 1, context: { callerNumber: CALLER } });
    await c.until((r) => r.some((m) => m.type === 'say'));
    const session = (c.received[0] as Extract<ServerMessage, { type: 'ready' }>).session;
    await c.say(`Is there a visit free on ${DAY}?`);
    const turns = await page!.readCall(session);
    expect(turns!.length).toBeGreaterThanOrEqual(2);
    expect(turns![0]).toMatchObject({ turn: 0, said: null });
    expect(turns![0]!.replies).toContain('Example Visits, how can I help?');
    expect(turns!.some((t) => t.said === `Is there a visit free on ${DAY}?`)).toBe(true);
  });

  it('ends a chat the person ends: the read-back waiting is dropped, and the end recorded', async () => {
    const dir = folder();
    const { app, booked } = converseFixture();
    const { base } = await boot(app, fakeModel(BOOKING), settings(dir));
    const c = await Chat.open(base, sockets);
    c.send({ type: 'start', v: 1, context: { callerNumber: CALLER } });
    await c.until((r) => r.some((m) => m.type === 'say'));
    const session = (c.received[0] as Extract<ServerMessage, { type: 'ready' }>).session;
    await c.say(`Is there a visit free on ${DAY}?`);
    await c.say('The morning please, for Sam Example, on this number.');
    c.send({ type: 'end' });
    await c.until((r) => r.at(-1)?.type === 'end');
    expect(await c.closed).toBe(1000);
    await new Promise((r) => setTimeout(r, 50));
    expect(booked).toEqual([]);
    const rows = auditRows(dir).filter((r) => r.callId === session);
    expect(rows.slice(-2)).toMatchObject([{ type: 'converse_left', detail: { pending: 'book' } }, { type: 'call_ended', detail: { reason: 'hangup' } }]);
    const trace = readFileSync(join(dir, 'traces', 'converse', `${session}.jsonl`), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(trace.at(-1)).toMatchObject({ kind: 'converse', said: null, replies: [] });
  });

  it('streams a resumed chat as the resuming client\'s start says, whatever the first said', async () => {
    const { app } = converseFixture();
    const { base } = await boot(app, fakeModel([BOOKING[0]!, BOOKING[1]!, BOOKING[0]!, BOOKING[1]!]), settings(folder()));
    const first = await Chat.open(base, sockets);
    first.send({ type: 'start', v: 1, stream: true });
    await first.until((r) => r.some((m) => m.type === 'say'));
    const ready = first.received[0] as Extract<ServerMessage, { type: 'ready' }>;
    expect((await first.say(`Is there a visit free on ${DAY}?`)).filter((m) => m.type === 'say_delta')).toHaveLength(3);
    first.close();
    await first.closed;
    const again = await Chat.open(base, sockets);
    again.send({ type: 'start', v: 1, resume: ready.resume });
    await again.until((r) => r.some((m) => m.type === 'ready'));
    const reply = await again.say(`Is there a visit free on ${DAY}?`);
    expect(reply.map((m) => m.type)).toEqual(['say']);
  });

  it('books once where the server stopped after the booking ran and before the chat was saved: the resumed yes runs it again under the same key', async () => {
    const dir = folder();
    const env = settings(dir, { SESSION_STORE: `file:${join(dir, 'sessions')}` });
    const { app, booked, calendar } = converseFixture();
    const model = fakeModel([BOOKING[0]!, BOOKING[1]!, BOOKING[2]!, BOOKING[3]!, [text('You are booked for Tuesday morning.'), done()]]);
    const first = await boot(app, model, env);
    const c = await Chat.open(first.base, sockets);
    c.send({ type: 'start', v: 1, context: { callerNumber: CALLER } });
    await c.until((r) => r.some((m) => m.type === 'say'));
    const ready = c.received[0] as Extract<ServerMessage, { type: 'ready' }>;
    await c.say(`Is there a visit free on ${DAY}?`);
    expect(says(await c.say('The morning please, for Sam Example, on this number.'))).toEqual([READ_BACK]);
    await new Promise((r) => setTimeout(r, 50));
    // The chat as saved before the yes: what the store would hold had the server stopped before its next save.
    const chats = join(dir, 'sessions', 'chats');
    const file = join(chats, readdirSync(chats)[0]!);
    const beforeYes = readFileSync(file, 'utf8');
    expect(says(await c.say('yes'))).toEqual(['You are booked for Tuesday morning.']);
    await new Promise((r) => setTimeout(r, 50));
    await first.server.close();
    servers.splice(servers.indexOf(first.server), 1);
    writeFileSync(file, beforeYes);

    const second = await boot(app, model, env);
    const d = await Chat.open(second.base, sockets);
    d.send({ type: 'start', v: 1, resume: ready.resume });
    await d.until((r) => r.some((m) => m.type === 'ready'));
    expect(says(await d.say('yes'))).toEqual(['You are booked for Tuesday morning.']);
    // The tool ran twice, under one key; the calendar took the second as a repeat.
    expect(booked).toHaveLength(2);
    expect(booked[1]!.key).toBe(booked[0]!.key);
    expect((calendar as unknown as { bookings: unknown[] }).bookings).toHaveLength(1);
    const results = model.requests.at(-1)!.messages.flatMap((m) => m.content).filter((x) => x.type === 'tool_result');
    expect(results.at(-1)).toMatchObject({ content: expect.stringContaining('book: already booked (bk-1)') });
  }, 20_000);

  it('takes an agent app\'s calls as the server starts, and still serves its chat', async () => {
    const dir = folder();
    const { app } = converseFixture();
    const env = settings(dir, { VOICE_PROVIDERS: 'twilio', TWILIO_AUTH_TOKEN: 't', HANDOFF_NUMBER: '+15555550199', SIGNATURE_CHECK: 'off' });
    const { base, logs } = await boot(app, fakeModel([]), env);
    expect(logs.some((l) => l.includes('app converse') && l.includes('its chat and its calls on the converse runtime'))).toBe(true);
    const answer = await fetch(`${base}/voice/twilio`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ CallSid: 'CAconversechat000000000000000001', From: CALLER, To: '+15555550101' }).toString() });
    expect(answer.status).toBe(200);
    expect(await answer.text()).toMatch(/token=[0-9a-f]{32}/);
    const c = await Chat.open(base, sockets);
    c.send({ type: 'start', v: 1 });
    await c.until((r) => r.some((m) => m.type === 'say'));
    expect(says(c.received)).toEqual(['Example Visits, how can I help?']);
  });

  it('starts where a number of a host with a phone line puts a call through to an agent app', async () => {
    resetAppsForTest();
    registerApp(callbackApp);
    try {
      const dir = folder();
      const { app } = converseFixture();
      const env = settings(dir, { VOICE_PROVIDERS: 'twilio', TWILIO_AUTH_TOKEN: 't', HANDOFF_NUMBER: '+15555550199', MAIN_LINE: '+15555550101', PRIORITY_LINE: '+15555550102', CALLBACK_DESK: '+15555550103', SECURITY_DESK: '+15555550104', VISIT_LINE: '+15555550105' });
      const apps = hostRouting<HostedApp>({
        apps: [{ id: 'callback', app: callbackApp, env, own: [], ignored: [] }, { id: app.id, app, dir: app.dir, env, own: [], ignored: [] }],
        numbers: [{ variable: 'VISIT_LINE', app: app.id }], defaultApp: 'callback', env,
      });
      const server = await startServer(loadConfig(env), { host: '127.0.0.1', client: yesJev(), log: () => {}, env, apps, converseModel: () => fakeModel([]) });
      servers.push(server);
      expect(server.port).toBeGreaterThan(0);
    } finally {
      resetAppsForTest();
    }
  });
});
