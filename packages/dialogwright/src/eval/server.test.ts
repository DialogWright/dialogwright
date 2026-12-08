import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { defineConverseApp, type ConverseApp } from '../converse/app';
import { fakeModel } from '../converse/model/fake';
import { CONVERSE_FIXTURE_DIR } from '../testing/converse/app';
import { CALLER, done, text } from '../testing/converse/chat';
import { driveChat } from './chatDriver';
import { consentEnv, EVAL_MODEL_TIMEOUT_MS, evalApp, startEvalServer, type EvalServer } from './server';

/**
 * The server a simulated call runs on (eval/server.ts): for an agent app, a server of its own per call,
 * on the app made fresh, taking the number a persona calls from out of the chat's context whatever the
 * app's app.yaml says (the harness's override, never a setting a deployment has).
 */

const dirs: string[] = [];
const servers: EvalServer[] = [];
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function folder(): string {
  const d = mkdtempSync(join(tmpdir(), 'eval-server-'));
  dirs.push(d);
  return d;
}

const ORIGIN = 'https://eval.example.com';
const env = (dir: string): Record<string, string> => ({ PUBLIC_HOST: 'localhost', VOICE_PROVIDERS: 'none', CHAT: 'on', CHAT_ALLOWED_ORIGINS: ORIGIN, PORT: '0', AUDIO_DIR: dir, DASHBOARD: 'off', JEV_CLIENT: 'stub' });

/** An agent app whose app.yaml says callerNumberFromContext: false (a deployment's), and a regular account on the number CALLER. */
function deployedApp(): string {
  const own = join(folder(), 'converse');
  mkdirSync(own);
  copyFileSync(join(CONVERSE_FIXTURE_DIR, 'agent.yaml'), join(own, 'agent.yaml'));
  writeFileSync(join(own, 'agent.yaml'), readFileSync(join(own, 'agent.yaml'), 'utf8').replace('sources:\n', `sources:\n  accounts:\n    - { name: Example Regular, numbers: ["${CALLER}"] }\n`));
  writeFileSync(join(own, 'app.yaml'), 'id: converse\nmode: agent\nchat:\n  callerNumberFromContext: false\n');
  return own;
}

/** Starts a chat naming CALLER in its context, says hello, and waits for the reply. */
async function chat(url: string): Promise<void> {
  const ws = new WebSocket(url, { origin: ORIGIN });
  await new Promise<void>((resolve, reject) => (ws.once('open', () => resolve()), ws.once('error', reject)));
  const said: string[] = [];
  const arrived = (n: number): Promise<void> => new Promise((resolve) => {
    const check = (): void => void (said.length >= n ? resolve() : setTimeout(check, 10));
    check();
  });
  ws.on('message', (d) => {
    const m = JSON.parse(d.toString()) as { type: string };
    if (m.type === 'say') said.push('say');
  });
  ws.send(JSON.stringify({ type: 'start', v: 1, context: { callerNumber: CALLER } }));
  await arrived(1);
  ws.send(JSON.stringify({ type: 'text', text: 'hello' }));
  await arrived(2);
  ws.close();
}

describe('startEvalServer', () => {
  it('takes the number a persona calls from for an agent app whose app.yaml does not: the harness\'s override alone', async () => {
    const dir = deployedApp();
    const model = fakeModel([[text('Hello.'), done()]]);
    const app = defineConverseApp(dir, { tools: { availability: async () => [], book: async () => 'booked' } });
    expect(app.chat.callerNumberFromContext).toBe(false);
    const s = await startEvalServer(app, env(folder()), { work: folder(), converseModel: () => model });
    servers.push(s);
    await chat(s.url);
    expect(model.requests[0]!.system).toContain('on file for the account "Example Regular"');
    // The app itself is untouched: a server started from it as a deployment would be takes no number.
    expect(app.chat.callerNumberFromContext).toBe(false);
  });

  it('runs each call of an agent app on the app made fresh, with an audit and traces of its own', async () => {
    const dir = deployedApp();
    let made = 0;
    const make = (): ConverseApp => defineConverseApp(dir, { tools: { availability: async () => [], book: async () => 'booked' }, fresh: () => (made += 1, make()) });
    const app = make();
    const a = await startEvalServer(app, env(folder()), { work: folder(), converseModel: () => fakeModel([[text('Hi.'), done()]]) });
    servers.push(a);
    const b = await startEvalServer(app, env(folder()), { work: folder(), converseModel: () => fakeModel([[text('Hi.'), done()]]) });
    servers.push(b);
    expect(made).toBe(2);
    expect(a.auditDir).not.toBe(b.auditDir);
    expect(a.traceDir).not.toBe(b.traceDir);
  });

  it('gives each call a consent store of its own where TEXT_CONSENT keeps one: a folder per call under TEXT_CONSENT_DIR (or the call\'s own folder), so calls in parallel on one number never supersede each other\'s records', async () => {
    // Named by the run's own work folder and the call's server folder, so two runs into one TEXT_CONSENT_DIR never share a folder (fix round 3).
    expect(consentEnv({ TEXT_CONSENT: 'required', TEXT_CONSENT_DIR: '/runs/consent' }, '/tmp/dialogwright-eval-abc/server-3')).toEqual({ TEXT_CONSENT: 'required', TEXT_CONSENT_DIR: join('/runs/consent', 'dialogwright-eval-abc', 'server-3') });
    expect(consentEnv({ TEXT_CONSENT: 'required', TEXT_CONSENT_DIR: '/runs/consent' }, '/tmp/dialogwright-eval-xyz/server-3').TEXT_CONSENT_DIR).not.toBe(join('/runs/consent', 'dialogwright-eval-abc', 'server-3'));
    expect(consentEnv({ TEXT_CONSENT: 'record' }, '/work/server-4')).toEqual({ TEXT_CONSENT: 'record', TEXT_CONSENT_DIR: join('/work/server-4', 'consent') });
    // Off (or unset): nothing changes, as the server keeps no store.
    expect(consentEnv({ TEXT_CONSENT: 'off', TEXT_CONSENT_DIR: '/runs/consent' }, '/work/server-5')).toEqual({ TEXT_CONSENT: 'off', TEXT_CONSENT_DIR: '/runs/consent' });
    expect(consentEnv({}, '/work/server-6')).toEqual({});
    const root = folder();
    const app = defineConverseApp(deployedApp(), { tools: { availability: async () => [], book: async () => 'booked' } });
    const a = await startEvalServer(app, { ...env(folder()), TEXT_CONSENT: 'required', TEXT_CONSENT_DIR: root }, { work: folder(), converseModel: () => fakeModel([]) });
    servers.push(a);
    const b = await startEvalServer(app, { ...env(folder()), TEXT_CONSENT: 'required', TEXT_CONSENT_DIR: root }, { work: folder(), converseModel: () => fakeModel([]) });
    servers.push(b);
    expect(a.consentDir).not.toBe(b.consentDir);
    expect([a.consentDir, b.consentDir].every((d) => d !== undefined && d.startsWith(root))).toBe(true);
  });

  it('gives each call\'s app the model a run names, at its effort (none where it says none), and the eval\'s long timeout, leaving the app as it is', () => {
    const app = defineConverseApp(deployedApp(), { tools: { availability: async () => [], book: async () => 'booked' } });
    const before = structuredClone(app.business.model);
    expect(before.timeoutMs).toBeLessThan(EVAL_MODEL_TIMEOUT_MS);
    expect(evalApp(app).business.model).toEqual({ ...before, timeoutMs: EVAL_MODEL_TIMEOUT_MS });
    expect(evalApp(app, { default: 'meta:muse-ember-1.0', effort: 'low' }).business.model).toEqual({ ...before, default: 'meta:muse-ember-1.0', effort: 'low', timeoutMs: EVAL_MODEL_TIMEOUT_MS });
    expect(evalApp({ ...app, business: { ...app.business, model: { ...before, effort: 'minimal' } } }, { default: 'anthropic:claude-haiku-5-5', effort: null }).business.model).not.toHaveProperty('effort');
    expect(app.business.model).toEqual(before);
  });

  it('gives each call\'s app the opener a run names, leaving the app as it is', () => {
    const app = defineConverseApp(deployedApp(), { tools: { availability: async () => [], book: async () => 'booked' } });
    expect(app.business.persona.opener).toBeUndefined();
    expect(evalApp(app, undefined, { opener: 'acknowledge' }).business.persona).toEqual({ ...app.business.persona, opener: 'acknowledge' });
    expect(evalApp(app).business.persona).toEqual(app.business.persona);
    expect(app.business.persona.opener).toBeUndefined();
  });

  it('asks the model of a call at the effort the run names', async () => {
    const model = fakeModel([[text('Hello.'), done()]]);
    const app = defineConverseApp(deployedApp(), { tools: { availability: async () => [], book: async () => 'booked' } });
    const s = await startEvalServer(app, env(folder()), { work: folder(), converseModel: () => model, model: { default: 'anthropic:claude-haiku-5-5', effort: 'low' } });
    servers.push(s);
    await chat(s.url);
    expect(model.requests[0]).toMatchObject({ effort: 'low' });
  });

  it('tells its driver each turn\'s end, so a reply ends there rather than after a pause', async () => {
    const model = fakeModel([[text('Hello there.'), done()]]);
    const app = defineConverseApp(deployedApp(), { tools: { availability: async () => [], book: async () => 'booked' } });
    const s = await startEvalServer(app, env(folder()), { work: folder(), converseModel: () => model });
    servers.push(s);
    let asked = 0;
    const began = Date.now();
    // A settle far longer than the test may take: each reply must end at its turn's end.
    const call = await driveChat({ url: s.url, origin: ORIGIN, persona: { id: 'p', goal: 'Say hello.', truth: {}, manner: 'Plain.', expects: 'answer' }, maxTurns: 3, timeoutMs: 20_000, settleMs: 20_000, turnEnds: s.turnEnds, caller: async () => (asked++ === 0 ? 'hello' : null) });
    expect(Date.now() - began).toBeLessThan(5000);
    expect(call.turns.map((t) => t.who)).toEqual(['line', 'caller', 'line']);
    expect(call.turns[2]!.text).toBe('Hello there.');
  });
});
