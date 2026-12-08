import { afterEach, describe, expect, it } from 'vitest';
import { generateKeyPairSync } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { consentRecordChecks, converseChecks, formatResult, optInChecks, textChecks, googleCalendarChecks, hostChecks, languageChecks, main, noiseSuppressionChecks, runDoctor, settingsFileCheck, wordingChecks, type CheckId, type CheckResult, type DoctorDeps } from './doctor';
import { main as cliMain } from '../define/cli';
import { loadAppFolder, OLD_AGENT_MODE_FIX } from '../define/load';
import { CONVERSE_FIXTURE_DIR } from '../testing/converse/app';
import { CALLBACK_DIR } from '../testing/callback/app';
import { loadConfig } from './config';
import { pgliteSql } from './stores/pgliteSql';
import { ensureSchema } from './stores/postgres';
import { openPostgresAudit } from '../audit/postgres';
import { PostgresNotices } from './stores/notices';
import { FakeS3 } from '../testing/fakeS3';
import type { SqlClient } from './stores/sql';
import { PgUnavailableError } from './stores/sql';

/**
 * `pnpm diagnose` (doctor.ts): each check's ok and its warn or fail, with fetch, DNS, the clock and the
 * free space stubbed, so no test reaches the network or depends on this machine's disk. The settings are
 * throwaway values; a settings file is written in a temp folder.
 */

const ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
const NOW = Date.UTC(2026, 9, 4, 12, 0, 0);
const GB = 1024 ** 3;
const TELNYX_PUBLIC_KEY = generateKeyPairSync('ed25519').publicKey.export({ format: 'der', type: 'spki' }).subarray(12).toString('base64');

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) {
    try {
      chmodSync(d, 0o700);
    } catch {
      // Already gone.
    }
    rmSync(d, { recursive: true, force: true });
  }
});

function tempDir(): string {
  const d = mkdtempSync(join(tmpdir(), 'doctor-'));
  dirs.push(d);
  return d;
}

/** A phone line through a named tunnel, on Telnyx, with a model: everything a doctor should pass. */
function goodEnv(dir: string): Record<string, string> {
  return {
    PUBLIC_HOST: 'ivr.example.com',
    VOICE_PROVIDERS: 'telnyx',
    TELNYX_PUBLIC_KEY,
    // Ofcom's range for drama (07700 900xxx): fictional, and not a 555 number.
    HANDOFF_NUMBER: '+447700900123',
    JEV_CLIENT: 'jev',
    JEV_PROVIDER: 'openrouter',
    OPENROUTER_API_KEY: 'test-key-not-real',
    TRACE_DIR: join(dir, 'traces'),
    AUDIT_DIR: join(dir, 'audit'),
  };
}

interface Seen {
  fetched: string[];
  looked: string[];
  /** Each request's method and headers, to show none carries a key. */
  requests: { url: string; method: string; headers: Record<string, string> }[];
}

/**
 * Stubs answering as a healthy server behind its tunnel would, each part overridable. The server's own
 * answers carry this machine's time (through a tunnel, it is this machine's clock); `date` is the time
 * other hosts answer a HEAD with, and `clock` replaces their answer.
 */
function deps(over: Partial<{ health: Response | Error; dashboard: Response | Error; clock: Response | Error; lookup: Error | null; date: number; free: number | null }> = {}): DoctorDeps & { seen: Seen } {
  const seen: Seen = { fetched: [], looked: [], requests: [] };
  const own = new Date(NOW).toUTCString();
  const date = new Date(over.date ?? NOW).toUTCString();
  return {
    seen,
    now: () => NOW,
    lookup: async (host) => {
      seen.looked.push(host);
      if (over.lookup) throw over.lookup;
    },
    fetch: (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      seen.fetched.push(method === 'GET' ? url : `${method} ${url}`);
      seen.requests.push({ url, method, headers: Object.fromEntries(new Headers(init?.headers).entries()) });
      if (method === 'HEAD') {
        if (over.clock instanceof Error) throw over.clock;
        return over.clock ?? new Response(null, { status: 404, headers: { date } });
      }
      const which = url.endsWith('/health') ? over.health : over.dashboard;
      if (which instanceof Error) throw which;
      if (which) return which;
      return url.endsWith('/health')
        ? new Response(JSON.stringify({ ok: true, sessions: 0, retained: 0 }), { status: 200, headers: { date: own } })
        : new Response('not found', { status: 404, headers: { date: own } });
    }) as typeof fetch,
    freeBytes: () => (over.free === undefined ? 50 * GB : over.free),
  };
}

const byId = (results: CheckResult[], id: CheckId): CheckResult => {
  const r = results.find((x) => x.id === id);
  if (!r) throw new Error(`no ${id} check in ${JSON.stringify(results)}`);
  return r;
};

describe('pnpm diagnose', () => {
  it('passes a deployment with nothing wrong, asking its own health through the tunnel', async () => {
    const dir = tempDir();
    const d = deps();
    const results = await runDoctor({ env: goodEnv(dir), cwd: dir }, d);
    expect(results.map((r) => `${r.id} ${r.status}`)).toEqual([
      'config ok', 'reach ok', 'console ok', 'carrier ok', 'model ok', 'handoff ok', 'folders ok', 'space ok', 'retention ok', 'clock ok',
    ]);
    expect(d.seen.looked).toEqual(['ivr.example.com']);
    expect(d.seen.fetched).toEqual(['https://ivr.example.com/health', 'https://ivr.example.com/dashboard', 'HEAD https://api.telnyx.com/']);
  });

  describe('6b. the variables app.yaml names (env.<NAME>)', () => {
    const appDir = (yaml: string): string => {
      const dir = tempDir();
      writeFileSync(join(dir, 'app.yaml'), yaml);
      return dir;
    };

    it('says each is set by its length, never its value, and fails one that is unset, too long or has a control character', async () => {
      const dir = appDir('id: lines\nstartParameters:\n  line: env.CALLBACK_LINE\n  site: env.SITE_CODE\n  token: env.LINE_TOKEN\n  tab: env.TABBED\n');
      const env = { ...goodEnv(dir), CALLBACK_LINE: 'support-east', LINE_TOKEN: 'x'.repeat(501), TABBED: 'a\tb' };
      const results = (await runDoctor({ env, cwd: dir, appDir: dir, offline: true }, deps())).filter((r) => r.id === 'variables');
      expect(results).toEqual([
        { id: 'variables', status: 'ok', message: "app.yaml's startParameters.line reads CALLBACK_LINE: set, 12 characters" },
        { id: 'variables', status: 'fail', message: "app.yaml's startParameters.site reads SITE_CODE, which is not set: the server will not start", fix: 'set SITE_CODE in the settings file' },
        { id: 'variables', status: 'fail', message: "app.yaml's startParameters.token reads LINE_TOKEN: set, 501 characters, more than the 500 a custom parameter takes", fix: 'shorten LINE_TOKEN' },
        { id: 'variables', status: 'fail', message: "app.yaml's startParameters.tab reads TABBED: set, 3 characters, with a control character a start document cannot carry", fix: 'write TABBED on one line, with no tab or other control character' },
      ]);
      expect(JSON.stringify(results)).not.toContain('support-east');
    });

    it('knows a called condition by where it is, not by a key named called', async () => {
      const dir = appDir('id: lines\nstartParameters:\n  called: env.CALLED_PARAM\n');
      const env = { ...goodEnv(dir), CALLED_PARAM: 'east' };
      const results = (await runDoctor({ env, cwd: dir, appDir: dir, offline: true }, deps())).filter((r) => r.id === 'variables');
      expect(results).toEqual([{ id: 'variables', status: 'ok', message: "app.yaml's startParameters.called reads CALLED_PARAM: set, 4 characters" }]);
    });

    it('reads routes.yaml\'s too: a called condition\'s number is E.164, and the file is named', async () => {
      const dir = appDir('id: lines\ntransfer:\n  targets:\n    - when: { called: env.SALES_LINE }\n      to: env.SALES_DESK\n  default: env.HANDOFF_NUMBER\n');
      writeFileSync(join(dir, 'routes.yaml'), 'start:\n  - when: { called: [env.SPANISH_LINE, env.OTHER_LINE] }\n    then: locale\n    locale: es\n  - else: continue\n');
      const env = { ...goodEnv(dir), SALES_LINE: '+15555550177', SALES_DESK: '+442079460123', SPANISH_LINE: '+15555550188', OTHER_LINE: 'sip:x@example.com' };
      const results = (await runDoctor({ env, cwd: dir, appDir: dir, offline: true }, deps())).filter((r) => r.id === 'variables');
      expect(results).toEqual([
        { id: 'variables', status: 'ok', message: "app.yaml's transfer.targets.0.when.called reads SALES_LINE: set, a phone number (the number called is compared with it)" },
        { id: 'variables', status: 'ok', message: "app.yaml's transfer.targets.0.to reads SALES_DESK: set, a phone number" },
        expect.objectContaining({ message: expect.stringContaining("app.yaml's transfer.default reads HANDOFF_NUMBER") }),
        { id: 'variables', status: 'ok', message: "routes.yaml's start.0.when.called.0 reads SPANISH_LINE: set, a phone number (the number called is compared with it)" },
        { id: 'variables', status: 'fail', message: "routes.yaml's start.0.when.called.1 reads OTHER_LINE: set, but it is not an E.164 number: the server will not start", fix: 'set OTHER_LINE to the number callers dial, like +15551234567' },
      ]);
    });

    it('reads voice.numbers\' keys too: a number in the settings (env.<NAME>) is E.164, as a called condition\'s, and the server will not start without it', async () => {
      const yaml = 'id: lines\nvoice:\n  numbers:\n    env.SPANISH_LINE: es\n    "+15555550142": es\n    env.FRENCH_LINE: fr\n    env.GERMAN_LINE: de\n';
      const dir = appDir(yaml);
      const env = { ...goodEnv(dir), SPANISH_LINE: '+15555550188', GERMAN_LINE: '555-0189' };
      const results = (await runDoctor({ env, cwd: dir, appDir: dir, offline: true }, deps())).filter((r) => r.id === 'variables');
      expect(results).toEqual([
        { id: 'variables', status: 'ok', message: "app.yaml's voice.numbers reads SPANISH_LINE: set, a phone number (the number called is compared with it)" },
        { id: 'variables', status: 'fail', message: "app.yaml's voice.numbers reads FRENCH_LINE, which is not set: the server will not start", fix: 'set FRENCH_LINE in the settings file' },
        { id: 'variables', status: 'fail', message: "app.yaml's voice.numbers reads GERMAN_LINE: set, but it is not an E.164 number: the server will not start", fix: 'set GERMAN_LINE to the number callers dial, like +15551234567' },
      ]);
      expect(JSON.stringify(results)).not.toContain('5555550188');
    });

    it('fails a number voice.numbers lists in two locales, as the server refuses to start on it, the numbers by their last four', async () => {
      const yaml = 'id: lines\nvoice:\n  numbers:\n    "+15555550142": es\n    env.FRENCH_LINE: fr\n    env.OTHER_SPANISH: es\n';
      const dir = appDir(yaml);
      const results = (await runDoctor({ env: { ...goodEnv(dir), FRENCH_LINE: '15555550142', OTHER_SPANISH: '+15555550142' }, cwd: dir, appDir: dir, offline: true }, deps())).filter((r) => r.id === 'variables');
      // FRENCH_LINE is not E.164 (a fail of its own) and is left out of the comparison, as the server stops on it first.
      expect(results.filter((r) => r.message.includes('the same number'))).toEqual([]);
      const clash = (await runDoctor({ env: { ...goodEnv(dir), FRENCH_LINE: '+15555550142', OTHER_SPANISH: '+15555550142' }, cwd: dir, appDir: dir, offline: true }, deps())).filter((r) => r.id === 'variables');
      expect(clash.filter((r) => r.status === 'fail')).toEqual([
        { id: 'variables', status: 'fail', message: "app.yaml's voice.numbers starts …0142 in es and …0142 (FRENCH_LINE), the same number, in fr: the server will not start", fix: 'give each locale a number of its own' },
        { id: 'variables', status: 'fail', message: "app.yaml's voice.numbers starts …0142 (FRENCH_LINE) in fr and …0142 (OTHER_SPANISH), the same number, in es: the server will not start", fix: 'give each locale a number of its own' },
      ]);
      expect(JSON.stringify(clash)).not.toContain('5555550142');
    });

    it('holds a transfer target to an E.164 number or a sip: URI, warns of a 555 one, and never says the value', async () => {
      const yaml = 'id: lines\ntransfer:\n  targets:\n    - when: { reason: emergency }\n      to: env.DESK_SIP\n    - when: { reason: security }\n      to: env.SECURITY_LINE\n    - when: { reason: frustrated }\n      to: env.BAD_LINE\n  default: env.MAIN_LINE\n';
      const dir = appDir(yaml);
      const env = { ...goodEnv(dir), DESK_SIP: 'sip:agents@contact.example.net', SECURITY_LINE: '+15555550123', BAD_LINE: 'desk', MAIN_LINE: '+442079460123' };
      const results = (await runDoctor({ env, cwd: dir, appDir: dir, offline: true }, deps())).filter((r) => r.id === 'variables');
      expect(results).toEqual([
        { id: 'variables', status: 'ok', message: "app.yaml's transfer.targets.0.to reads DESK_SIP: set, a SIP address" },
        { id: 'variables', status: 'warn', message: "app.yaml's transfer.targets.1.to reads SECURITY_LINE: a 555 number, so calls handed off there will go nowhere", fix: 'set SECURITY_LINE to a phone a person answers' },
        {
          id: 'variables', status: 'fail',
          message: "app.yaml's transfer.targets.2.to reads BAD_LINE: set, but it is neither an E.164 number (+15551234567) nor a sip: URI (sip:desk@pbx.example.com): the server will not start",
          fix: 'set BAD_LINE to an E.164 number like +15551234567 or a sip: URI like sip:desk@pbx.example.com',
        },
        { id: 'variables', status: 'ok', message: "app.yaml's transfer.default reads MAIN_LINE: set, a phone number" },
      ]);
      expect(JSON.stringify(results)).not.toContain('contact.example.net');
      expect(JSON.stringify(results)).not.toContain('2079460123');
    });

    it('says nothing for an app.yaml that names none, or no app; and skips one it cannot read', async () => {
      const plain = appDir('id: lines\n');
      const quiet = await runDoctor({ env: goodEnv(plain), cwd: plain, appDir: plain, offline: true }, deps());
      expect(quiet.some((r) => r.id === 'variables')).toBe(false);
      expect((await runDoctor({ env: goodEnv(plain), cwd: plain, offline: true }, deps())).some((r) => r.id === 'variables')).toBe(false);
      const broken = appDir('id: [unclosed\n');
      expect(byId(await runDoctor({ env: goodEnv(broken), cwd: broken, appDir: broken, offline: true }, deps()), 'variables')).toMatchObject({ status: 'skip' });
    });
  });

  describe('1. the config', () => {
    it('fails with the startup message, and skips what needs it', async () => {
      const dir = tempDir();
      const { HANDOFF_NUMBER: _h, ...env } = goodEnv(dir);
      const results = await runDoctor({ env, cwd: dir }, deps());
      expect(byId(results, 'config')).toMatchObject({ status: 'fail', message: 'missing required environment variable HANDOFF_NUMBER' });
      expect(results.map((r) => r.id)).toEqual(['config']);
    });

    it('fails on a carrier\'s own barge-in or a playback ceiling the server would refuse, with its message', async () => {
      const dir = tempDir();
      const bargeIn = await runDoctor({ env: { ...goodEnv(dir), BARGE_IN_TELNYX: 'off' }, cwd: dir, offline: true }, deps());
      expect(byId(bargeIn, 'config')).toMatchObject({ status: 'fail', message: 'BARGE_IN_TELNYX must be any, speech, dtmf or none, got "off"' });
      const factor = await runDoctor({ env: { ...goodEnv(dir), END_PLAYBACK_FACTOR: '0.5' }, cwd: dir, offline: true }, deps());
      expect(byId(factor, 'config')).toMatchObject({ status: 'fail', message: expect.stringContaining('END_PLAYBACK_FACTOR must be a number from 1 to 10') });
      const margin = await runDoctor({ env: { ...goodEnv(dir), END_PLAYBACK_MARGIN_MS: '-5' }, cwd: dir, offline: true }, deps());
      expect(byId(margin, 'config')).toMatchObject({ status: 'fail', message: expect.stringContaining('END_PLAYBACK_MARGIN_MS must be a whole number') });
    });

    it('warns that a quick tunnel sets PUBLIC_HOST each run when it is unset', async () => {
      const dir = tempDir();
      const { PUBLIC_HOST: _p, ...env } = goodEnv(dir);
      const d = deps();
      const results = await runDoctor({ env, cwd: dir }, d);
      expect(byId(results, 'config')).toMatchObject({ status: 'warn', message: expect.stringContaining('PUBLIC_HOST is not set: pnpm start --tunnel quick sets it each run') });
      expect(byId(results, 'reach').status).toBe('skip');
      // Nothing of the server's is asked; only the carrier's host, for the clock.
      expect(d.seen.fetched).toEqual(['HEAD https://api.telnyx.com/']);
    });
  });

  describe('2. reaching it through PUBLIC_HOST', () => {
    it('fails when the name does not resolve', async () => {
      const dir = tempDir();
      const results = await runDoctor({ env: goodEnv(dir), cwd: dir }, deps({ lookup: new Error('ENOTFOUND') }));
      expect(byId(results, 'reach')).toMatchObject({ status: 'fail', message: 'ivr.example.com does not resolve (ENOTFOUND)', fix: 'the carrier cannot reach this server: is the tunnel running?' });
    });

    it('fails when health does not answer', async () => {
      const dir = tempDir();
      const results = await runDoctor({ env: goodEnv(dir), cwd: dir }, deps({ health: new Error('timed out') }));
      expect(byId(results, 'reach')).toMatchObject({ status: 'fail', message: 'https://ivr.example.com/health did not answer (timed out)', fix: 'the carrier cannot reach this server: is the tunnel running?' });
      expect(byId(results, 'console').status).toBe('skip');
    });

    it('fails when something else answers', async () => {
      const dir = tempDir();
      const results = await runDoctor({ env: goodEnv(dir), cwd: dir }, deps({ health: new Response('bad gateway', { status: 502 }) }));
      expect(byId(results, 'reach')).toMatchObject({ status: 'fail', message: 'https://ivr.example.com/health answered 502' });
    });

    it('is skipped offline, and on a laptop', async () => {
      const dir = tempDir();
      const d = deps();
      const offline = await runDoctor({ env: goodEnv(dir), cwd: dir, offline: true }, d);
      expect(['reach', 'console', 'clock'].map((id) => byId(offline, id as CheckId).status)).toEqual(['skip', 'skip', 'skip']);
      const laptop = await runDoctor({ env: { ...goodEnv(dir), PUBLIC_HOST: 'localhost' }, cwd: dir }, d);
      expect(byId(laptop, 'reach')).toMatchObject({ status: 'skip', message: expect.stringContaining('localhost') });
      // A laptop uses no carrier: the clock is read from the model's host alone.
      expect(d.seen.fetched).toEqual(['HEAD https://openrouter.ai/']);
    });
  });

  describe('3. the console is not public', () => {
    it('fails when /dashboard answers through the tunnel', async () => {
      const dir = tempDir();
      const results = await runDoctor({ env: { ...goodEnv(dir), CONSOLE_LOCAL_ONLY: 'off' }, cwd: dir }, deps({ dashboard: new Response('<html>', { status: 200 }) }));
      expect(byId(results, 'console')).toMatchObject({ status: 'fail', message: 'https://ivr.example.com/dashboard answered 200: the console is public', fix: 'set CONSOLE_LOCAL_ONLY=on (the default): anyone could watch calls' });
    });

    /** deps(), with the console's own paths answered as `answers` says (by the end of the URL). */
    function consoleDeps(answers: Record<string, Response | Error>): DoctorDeps & { seen: Seen } {
      const d = deps();
      const inner = d.fetch;
      d.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input);
        const answer = Object.entries(answers).find(([end]) => url.endsWith(end))?.[1];
        if (answer === undefined) return inner(input, init);
        d.seen.fetched.push(url);
        expect(init?.redirect).toBe('manual');
        if (answer instanceof Error) throw answer;
        return answer;
      }) as typeof fetch;
      return d;
    }
    const signIn = () => new Response(null, { status: 302, headers: { location: '/dashboard/login' } });
    const refused = () => new Response('sign in first: /dashboard/login', { status: 401 });

    it('with CONSOLE_AUTH=token, passes when the page sends to sign in and its data asks for one', async () => {
      const dir = tempDir();
      const d = consoleDeps({ '/dashboard': signIn(), '/dashboard/traces': refused() });
      const results = await runDoctor({ env: { ...goodEnv(dir), CONSOLE_AUTH: 'token' }, cwd: dir }, d);
      expect(byId(results, 'console')).toMatchObject({ status: 'ok', message: 'the console asks for sign-in through the tunnel (CONSOLE_AUTH=token): /dashboard goes to /dashboard/login, and its data answers 401' });
      expect(d.seen.fetched).toContain('https://ivr.example.com/dashboard/traces');
    });

    it('with CONSOLE_AUTH=token, fails when the page or its data answers without a sign-in', async () => {
      const dir = tempDir();
      const env = { ...goodEnv(dir), CONSOLE_AUTH: 'token' };
      const page = await runDoctor({ env, cwd: dir }, consoleDeps({ '/dashboard': new Response('<html>', { status: 200 }), '/dashboard/traces': refused() }));
      expect(byId(page, 'console')).toMatchObject({ status: 'fail', message: 'https://ivr.example.com/dashboard answered 200 without a sign-in: the console is public', fix: 'restart the server with these settings (CONSOLE_AUTH=token): anyone could watch calls' });
      const data = await runDoctor({ env, cwd: dir }, consoleDeps({ '/dashboard': signIn(), '/dashboard/traces': new Response('[]', { status: 200 }) }));
      expect(byId(data, 'console')).toMatchObject({ status: 'fail', message: 'https://ivr.example.com/dashboard/traces answered 200 without a sign-in: the calls are public' });
      const elsewhere = await runDoctor({ env, cwd: dir }, consoleDeps({ '/dashboard': new Response(null, { status: 302, headers: { location: 'https://elsewhere.example.org/' } }), '/dashboard/traces': refused() }));
      expect(byId(elsewhere, 'console').status).toBe('fail');
    });

    it('with CONSOLE_AUTH=token, warns when the running server still keeps the console local (404)', async () => {
      const dir = tempDir();
      const results = await runDoctor({ env: { ...goodEnv(dir), CONSOLE_AUTH: 'token' }, cwd: dir }, consoleDeps({ '/dashboard': new Response('not found', { status: 404 }) }));
      expect(byId(results, 'console')).toMatchObject({ status: 'warn', message: 'https://ivr.example.com/dashboard answered 404: the running server keeps the console local, though CONSOLE_AUTH is token here', fix: 'restart the server to take CONSOLE_AUTH=token' });
    });
  });

  describe('4. the carrier', () => {
    it('fails a Twilio auth token that is not 32 hexadecimal characters', async () => {
      const dir = tempDir();
      const env = { ...goodEnv(dir), VOICE_PROVIDERS: 'twilio', TWILIO_AUTH_TOKEN: 'not-a-token' };
      expect(byId(await runDoctor({ env, cwd: dir }, deps()), 'carrier')).toMatchObject({
        status: 'fail',
        message: 'TWILIO_AUTH_TOKEN is 11 characters, not the 32 hexadecimal characters of an auth token',
        fix: "copy the account's auth token from the Twilio Console: every call would be refused as unsigned",
      });
      expect(byId(await runDoctor({ env: { ...env, TWILIO_AUTH_TOKEN: '0123456789abcdef0123456789abcdef' }, cwd: dir }, deps()), 'carrier').status).toBe('ok');
    });

    it('warns when signatures are not checked on a public host', async () => {
      const dir = tempDir();
      expect(byId(await runDoctor({ env: { ...goodEnv(dir), SIGNATURE_CHECK: 'off' }, cwd: dir }, deps()), 'carrier')).toMatchObject({ status: 'warn', fix: 'set SIGNATURE_CHECK=on: anyone could post a webhook' });
    });
  });

  describe('5. the model', () => {
    it('warns that a stub understands only by examples', async () => {
      const dir = tempDir();
      const { JEV_CLIENT: _c, ...env } = goodEnv(dir);
      expect(byId(await runDoctor({ env, cwd: dir }, deps()), 'model')).toMatchObject({ status: 'warn', message: 'JEV_CLIENT is stub: callers will be understood only by examples' });
      expect(byId(await runDoctor({ env: { ...env, JEV_CLIENT: 'heuristic' }, cwd: dir }, deps()), 'model').status).toBe('warn');
    });

    it('names the model, the provider and the key variable, never the key', async () => {
      const dir = tempDir();
      const r = byId(await runDoctor({ env: goodEnv(dir), cwd: dir }, deps()), 'model');
      expect(r).toMatchObject({ status: 'ok', message: 'model typesafe/jev-1.13 from openrouter, key in OPENROUTER_API_KEY' });
      expect(JSON.stringify(r)).not.toContain('test-key-not-real');
    });
  });

  describe('6. the handoff number', () => {
    it('warns about a 555 number', async () => {
      const dir = tempDir();
      for (const n of ['+15555550123', '+15550001111']) {
        expect(byId(await runDoctor({ env: { ...goodEnv(dir), HANDOFF_NUMBER: n }, cwd: dir }, deps()), 'handoff')).toMatchObject({ status: 'warn', message: `HANDOFF_NUMBER ${n} is a 555 number: calls handed off will go nowhere` });
      }
    });
  });

  describe('7. the folders and the space', () => {
    it('fails a folder the server cannot write, read from where the server runs', async () => {
      const dir = tempDir();
      const locked = join(dir, 'locked');
      mkdirSync(locked);
      chmodSync(locked, 0o500);
      const env = { ...goodEnv(dir), TRACE_DIR: 'locked/traces', AUDIT_DIR: 'audit' };
      const r = byId(await runDoctor({ env, cwd: dir }, deps()), 'folders');
      if (process.getuid?.() === 0) return; // root writes anywhere
      expect(r).toMatchObject({ status: 'fail', message: `TRACE_DIR ${join(dir, 'locked/traces')} cannot be written` });
    });

    it('warns below a gigabyte free', async () => {
      const dir = tempDir();
      expect(byId(await runDoctor({ env: goodEnv(dir), cwd: dir }, deps({ free: 0.5 * GB })), 'space')).toMatchObject({ status: 'warn', message: expect.stringContaining('0.5 GB free') });
    });
  });

  describe('10. the session store', () => {
    it('is not checked with the memory store (the default): a deployment that sets nothing sees what it saw', async () => {
      const dir = tempDir();
      const results = await runDoctor({ env: { ...goodEnv(dir), SESSION_STORE: 'memory' }, cwd: dir }, deps());
      expect(results.map((r) => r.id)).not.toContain('store');
    });

    it('passes a folder the server can write that a reboot keeps, read from where the server runs, and names the fallback', async () => {
      const dir = tempDir();
      const results = await runDoctor({ env: { ...goodEnv(dir), SESSION_STORE: 'file:sessions' }, cwd: dir }, { ...deps(), temporary: () => false });
      expect(results.map((r) => r.id)).toEqual(['config', 'reach', 'console', 'carrier', 'model', 'handoff', 'folders', 'store', 'space', 'retention', 'clock']);
      expect(byId(results, 'store')).toEqual({
        id: 'store', status: 'ok',
        message: `sessions in ${join(dir, 'sessions')}: a restart resumes the calls under way (a carrier that calls back while no server listens needs its fallback document: pnpm fallback)`,
      });
    });

    it('fails a folder the server cannot write', async () => {
      const dir = tempDir();
      const locked = join(dir, 'locked');
      mkdirSync(locked);
      chmodSync(locked, 0o500);
      const r = byId(await runDoctor({ env: { ...goodEnv(dir), SESSION_STORE: 'file:locked/sessions' }, cwd: dir }, { ...deps(), temporary: () => false }), 'store');
      if (process.getuid?.() === 0) return; // root writes anywhere
      expect(r).toEqual({
        id: 'store', status: 'fail', message: `SESSION_STORE folder ${join(dir, 'locked/sessions')} cannot be written`,
        fix: 'make it writable by the user the server runs as, or point SESSION_STORE elsewhere',
      });
    });

    it('warns about a folder on a temporary filesystem, which a reboot empties', async () => {
      const dir = tempDir();
      const r = byId(await runDoctor({ env: { ...goodEnv(dir), SESSION_STORE: `file:${join(dir, 'sessions')}` }, cwd: dir }, { ...deps(), temporary: () => true }), 'store');
      expect(r).toEqual({
        id: 'store', status: 'warn', message: `SESSION_STORE folder ${join(dir, 'sessions')} is on a temporary filesystem: a reboot empties it, and the calls in it with it`,
        fix: 'point SESSION_STORE at a folder that outlives a reboot, beside the app (file:sessions)',
      });
    });

    it('warns when others than its owner can read the folder, which holds what callers said', async () => {
      const dir = tempDir();
      const open = join(dir, 'sessions');
      mkdirSync(open);
      chmodSync(open, 0o755);
      const r = byId(await runDoctor({ env: { ...goodEnv(dir), SESSION_STORE: 'file:sessions' }, cwd: dir }, { ...deps(), temporary: () => false }), 'store');
      expect(r).toEqual({
        id: 'store', status: 'warn', message: `SESSION_STORE folder ${open} can be read by others than its owner (mode 755)`,
        fix: `chmod 700 ${open}`,
      });
    });

    describe('with SESSION_STORE=postgres://...', () => {
      const URL_WITH_PASSWORD = 'postgres://dialogwright:s3cret-pw@db.example:5432/dialogwright';
      const MASKED = 'postgres://dialogwright:***@db.example:5432/dialogwright';
      const pg = (db: PGlite): Pick<DoctorDeps, 'postgres'> & { asked: string[] } => {
        const asked: string[] = [];
        return { asked, postgres: async (url) => (asked.push(url), pgliteSql(db)) };
      };
      const said = (r: CheckResult): string => JSON.stringify(r);

      it('passes a database that answers, at this version, where a test lease is taken and given up; never the password', async () => {
        const dir = tempDir();
        const db = await PGlite.create();
        try {
          await ensureSchema(pgliteSql(db));
          const p = pg(db);
          const results = await runDoctor({ env: { ...goodEnv(dir), SESSION_STORE: URL_WITH_PASSWORD }, cwd: dir }, { ...deps(), ...p });
          expect(results.map((r) => r.id)).toEqual(['config', 'reach', 'console', 'carrier', 'model', 'handoff', 'folders', 'store', 'space', 'retention', 'clock']);
          expect(byId(results, 'store')).toMatchObject({ id: 'store', status: 'ok' });
          // The test's clock is fixed in 2026; PGlite's is this machine's: the offset is said, for information.
          expect(byId(results, 'store').message).toMatch(new RegExp(`^SESSION_STORE ${MASKED.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} answers, its session tables are version 1, and a test lease was taken and given up: the servers on it share their calls; its clock is -?\\d+\\.\\d s from this machine's \\(leases are timed by the database's\\)$`));
          expect(p.asked).toEqual([URL_WITH_PASSWORD]);
          expect(results.map(said).join('\n')).not.toContain('s3cret-pw');
          // The test lease leaves nothing behind.
          expect((await db.query('SELECT * FROM dw_call_leases')).rows).toEqual([]);
        } finally {
          await db.close();
        }
      });

      it('fails a user that may not write a notice (tried in a transaction undone), saying which rights it needs', async () => {
        const dir = tempDir();
        const db = await PGlite.create();
        try {
          await ensureSchema(pgliteSql(db));
          await PostgresNotices.open(pgliteSql(db), { origin: 'x' }).then((n) => n.close());
          await db.exec(`CREATE ROLE dw_app LOGIN; GRANT SELECT, INSERT, UPDATE, DELETE ON dw_schema, dw_calls, dw_call_leases, dw_chats, dw_tokens TO dw_app;
            GRANT SELECT ON dw_notices TO dw_app; SET ROLE dw_app;`);
          const r = byId(await runDoctor({ env: { ...goodEnv(dir), SESSION_STORE: URL_WITH_PASSWORD }, cwd: dir }, { ...deps(), ...pg(db) }), 'store');
          expect(r).toMatchObject({ id: 'store', status: 'fail', fix: 'give the user in SESSION_STORE the right to select, insert and delete on dw_notices and to use the sequence dw_notices_id_seq' });
          expect(r.message).toMatch(/^SESSION_STORE postgres:\/\/dialogwright:\*\*\*@db\.example:5432\/dialogwright: a notice could not be written: permission denied/);
          await db.exec('RESET ROLE; GRANT INSERT ON dw_notices TO dw_app; GRANT USAGE ON SEQUENCE dw_notices_id_seq TO dw_app; SET ROLE dw_app;');
          expect(byId(await runDoctor({ env: { ...goodEnv(dir), SESSION_STORE: URL_WITH_PASSWORD }, cwd: dir }, { ...deps(), ...pg(db) }), 'store').status).toBe('ok');
          expect((await db.query('SELECT * FROM dw_notices')).rows).toEqual([]);
        } finally {
          await db.close();
        }
      });

      it('passes a database whose tables are not made yet, saying the server makes them', async () => {
        const dir = tempDir();
        const db = await PGlite.create();
        try {
          const r = byId(await runDoctor({ env: { ...goodEnv(dir), SESSION_STORE: URL_WITH_PASSWORD }, cwd: dir }, { ...deps(), ...pg(db) }), 'store');
          expect(r).toEqual({ id: 'store', status: 'ok', message: `SESSION_STORE ${MASKED} answers; its session tables are made when the server first starts (version 1)` });
          expect((await db.query("SELECT to_regclass('dw_calls')::text AS t")).rows).toEqual([{ t: null }]);
        } finally {
          await db.close();
        }
      });

      it('fails tables at another version, with what to do', async () => {
        const dir = tempDir();
        const db = await PGlite.create();
        try {
          await ensureSchema(pgliteSql(db));
          await db.query('UPDATE dw_schema SET version = 2');
          const r = byId(await runDoctor({ env: { ...goodEnv(dir), SESSION_STORE: URL_WITH_PASSWORD }, cwd: dir }, { ...deps(), ...pg(db) }), 'store');
          expect(r).toEqual({
            id: 'store', status: 'fail', message: `SESSION_STORE ${MASKED}: its session tables are version 2, and this server reads 1`,
            fix: 'run the newer server, or point SESSION_STORE at another database',
          });
        } finally {
          await db.close();
        }
      });

      it('fails a database that does not answer, with the driver\'s reason and its password taken out', async () => {
        const dir = tempDir();
        const r = byId(await runDoctor({ env: { ...goodEnv(dir), SESSION_STORE: URL_WITH_PASSWORD }, cwd: dir }, {
          ...deps(),
          postgres: async () => ({
            query: async () => { throw new Error(`password authentication failed for ${URL_WITH_PASSWORD}`); },
            transaction: async () => { throw new Error('unused'); },
            close: async () => {},
          }),
        }), 'store');
        expect(r).toEqual({
          id: 'store', status: 'fail', message: `SESSION_STORE ${MASKED} cannot be reached: password authentication failed for ${MASKED}`,
          fix: "check the host, the port, the database, the user and the password in SESSION_STORE, and that this machine may connect to it (the database's allowed hosts, a firewall)",
        });
      });

      it('fails when the pg package is not installed, naming the command that adds it', async () => {
        const dir = tempDir();
        const r = byId(await runDoctor({ env: { ...goodEnv(dir), SESSION_STORE: URL_WITH_PASSWORD }, cwd: dir }, { ...deps(), postgres: async () => { throw new PgUnavailableError(new Error("Cannot find package 'pg'")); } }), 'store');
        expect(r).toEqual({ id: 'store', status: 'fail', message: `SESSION_STORE ${MASKED}: the pg package is not installed here`, fix: 'pnpm add pg (or npm install pg) in the project' });
      });

      it('asks nothing with --offline', async () => {
        const dir = tempDir();
        const p = { asked: [] as string[], postgres: async (url: string) => { p.asked.push(url); throw new Error('asked'); } };
        const r = byId(await runDoctor({ env: { ...goodEnv(dir), SESSION_STORE: URL_WITH_PASSWORD }, cwd: dir, offline: true }, { ...deps(), ...p }), 'store');
        expect(r).toEqual({ id: 'store', status: 'skip', message: `SESSION_STORE ${MASKED}: not asked (--offline)` });
        expect(p.asked).toEqual([]);
      });
    });

    it('says the retention policy: none set, everything kept; set, what goes and when, and where the log rolls', async () => {
      const dir = tempDir();
      expect(byId(await runDoctor({ env: goodEnv(dir), cwd: dir }, deps()), 'retention')).toEqual({
        id: 'retention', status: 'ok',
        message: "traces kept for ever; the audit kept for ever (a record: AUDIT_RETENTION_DAYS only for how long it must be kept); no free-space warning; the server's log where its service manager puts it (no LOG_FILE)",
      });
      const set = byId(await runDoctor({ env: { ...goodEnv(dir), TRACE_RETENTION_DAYS: '30', TRACE_MAX_GB: '5', DISK_WARN_FREE_GB: '2', LOG_FILE: join(dir, 'server.log'), LOG_MAX_MB: '10', LOG_KEEP: '5' }, cwd: dir }, deps()), 'retention');
      expect(set.message).toBe(`traces kept 30 days and at most 5 GB; the audit kept for ever (a record: AUDIT_RETENTION_DAYS only for how long it must be kept); /health warns under 2 GB free; the server's log in ${join(dir, 'server.log')}, rolled at 10 MB, 5 kept`);
    });

    describe('with AUDIT_STORE=postgres://... (check 11)', () => {
      const URL_WITH_PASSWORD = 'postgres://audit:s3cret-pw@db.example:5432/records';
      const MASKED = 'postgres://audit:***@db.example:5432/records';

      it('passes a database at this version where an entry can be written, writing nothing; says one not made yet; never the password', async () => {
        const dir = tempDir();
        const db = await PGlite.create();
        try {
          const postgres = async (): Promise<SqlClient> => pgliteSql(db);
          const fresh = byId(await runDoctor({ env: { ...goodEnv(dir), AUDIT_STORE: URL_WITH_PASSWORD }, cwd: dir }, { ...deps(), postgres }), 'audit');
          expect(fresh).toEqual({ id: 'audit', status: 'ok', message: `AUDIT_STORE ${MASKED} answers; its audit tables are made when the server first starts (version 2)` });
          await openPostgresAudit(pgliteSql(db));
          const results = await runDoctor({ env: { ...goodEnv(dir), AUDIT_STORE: URL_WITH_PASSWORD }, cwd: dir }, { ...deps(), postgres });
          expect(results.map((r) => r.id)).toEqual(['config', 'reach', 'console', 'carrier', 'model', 'handoff', 'folders', 'audit', 'space', 'retention', 'clock']);
          expect(byId(results, 'audit')).toEqual({ id: 'audit', status: 'ok', message: `AUDIT_STORE ${MASKED} answers, its audit tables are version 2, and an entry can be written (tried in a transaction undone): pnpm audit:verify reads it` });
          expect((await db.query('SELECT * FROM dw_audit_entries')).rows).toEqual([]);
          expect((await db.query('SELECT * FROM dw_audit_anchors')).rows).toEqual([]);
          expect(JSON.stringify(results)).not.toContain('s3cret-pw');
          await db.query("UPDATE dw_schema SET version = 3 WHERE name = 'audit'");
          expect(byId(await runDoctor({ env: { ...goodEnv(dir), AUDIT_STORE: URL_WITH_PASSWORD }, cwd: dir }, { ...deps(), postgres }), 'audit')).toEqual({
            id: 'audit', status: 'fail', message: `AUDIT_STORE ${MASKED}: its audit tables are version 3, and this server reads 2`, fix: 'run the newer server, or point AUDIT_STORE at another database',
          });
          const offline = byId(await runDoctor({ env: { ...goodEnv(dir), AUDIT_STORE: URL_WITH_PASSWORD }, cwd: dir, offline: true }, { ...deps(), postgres: async () => { throw new Error('asked'); } }), 'audit');
          expect(offline).toEqual({ id: 'audit', status: 'skip', message: `AUDIT_STORE ${MASKED}: not asked (--offline)` });
        } finally {
          await db.close();
        }
      });
    });

    describe('with TRACE_STORE=s3://... (check 12)', () => {
      const KEYS = { accessKeyId: 'AKIDDIAGNOSE', secretAccessKey: 'diagnose-secret-never-said' };

      it('writes a test object, reads it back and deletes it; fails a store that refuses, saying why and never a key', async () => {
        const dir = tempDir();
        const s3 = await FakeS3.start({ bucket: 'call-traces', region: 'us-east-1', credentials: KEYS });
        try {
          const env = { ...goodEnv(dir), TRACE_STORE: 's3://call-traces/prod', S3_ENDPOINT: s3.endpoint, S3_ACCESS_KEY_ID: KEYS.accessKeyId, S3_SECRET_ACCESS_KEY: KEYS.secretAccessKey, S3_FORCE_PATH_STYLE: 'on' };
          const ok = byId(await runDoctor({ env, cwd: dir }, deps()), 'traces');
          expect(ok).toEqual({ id: 'traces', status: 'ok', message: `TRACE_STORE s3://call-traces/prod/ at 127.0.0.1:${s3.port} (us-east-1) takes a test object, lists it, gives it back and deletes it: each server writes its calls' segments there` });
          expect(s3.objects.size).toBe(0);
          expect(s3.requests.map((r) => r.method)).toEqual(['PUT', 'GET', 'GET', 'DELETE']);
          expect(s3.requests[0]!.key).toMatch(/^prod\/dw-diagnose-[0-9a-f]{8}\.txt$/);
          const wrong = byId(await runDoctor({ env: { ...env, S3_SECRET_ACCESS_KEY: 'not-the-secret' }, cwd: dir }, deps()), 'traces');
          expect(wrong.status).toBe('fail');
          expect(wrong.message).toMatch(/^TRACE_STORE s3:\/\/call-traces\/prod\/ at 127\.0\.0\.1:\d+ \(us-east-1\): S3 put prod\/dw-diagnose-[0-9a-f]{8}\.txt: 403 SignatureDoesNotMatch$/);
          expect(JSON.stringify(wrong)).not.toContain('not-the-secret');
          expect(JSON.stringify(wrong)).not.toContain(KEYS.accessKeyId);
          const before = s3.requests.length;
          expect(byId(await runDoctor({ env, cwd: dir, offline: true }, deps()), 'traces').status).toBe('skip');
          expect(s3.requests.length).toBe(before);
        } finally {
          await s3.close();
        }
      });
    });

    it('takes the temporary folders this machine has for temporary', async () => {
      const { onTemporaryFilesystem } = await import('./doctor');
      expect(onTemporaryFilesystem(join(tmpdir(), 'x', 'sessions'))).toBe(true);
      expect(onTemporaryFilesystem('/tmp/sessions')).toBe(true);
      expect(onTemporaryFilesystem(join(ROOT, 'apps', 'clinic', 'sessions'))).toBe(false);
    });
  });

  describe('9. the clock', () => {
    it("fails when it is more than a minute from the carrier's clock, read from a HEAD that carries no key", async () => {
      const dir = tempDir();
      const d = deps({ date: NOW - 125_000 });
      const r = byId(await runDoctor({ env: goodEnv(dir), cwd: dir }, d), 'clock');
      expect(r).toMatchObject({ status: 'fail', message: 'the clock is 125 s ahead of api.telnyx.com', fix: 'let the clock set itself (Telnyx refuses a webhook whose signature is more than five minutes off)' });
      const head = d.seen.requests.filter((q) => q.method === 'HEAD');
      expect(head).toEqual([{ url: 'https://api.telnyx.com/', method: 'HEAD', headers: {} }]);
    });

    it("never compares with PUBLIC_HOST's Date, which through a tunnel is this machine's own clock", async () => {
      const dir = tempDir();
      // The server's own answers carry NOW; the carrier's is two minutes behind: the check must see the gap.
      const r = byId(await runDoctor({ env: goodEnv(dir), cwd: dir }, deps({ date: NOW - 120_000 })), 'clock');
      expect(r.status).toBe('fail');
      expect(r.message).not.toContain('ivr.example.com');
    });

    it('reads it even when the server cannot be reached', async () => {
      const dir = tempDir();
      const r = byId(await runDoctor({ env: goodEnv(dir), cwd: dir }, deps({ lookup: Object.assign(new Error('x'), { code: 'ENOTFOUND' }) })), 'clock');
      expect(r).toEqual({ id: 'clock', status: 'ok', message: 'the clock is within a minute of api.telnyx.com' });
    });

    it("falls back to the model provider's host, and never to a model on this machine", async () => {
      const dir = tempDir();
      const answered: string[] = [];
      const d = deps();
      const inner = d.fetch;
      d.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
        if (init?.method === 'HEAD') answered.push(String(input));
        if (String(input).startsWith('https://api.telnyx.com')) throw new Error('offline');
        return inner(input, init);
      }) as typeof fetch;
      expect(byId(await runDoctor({ env: goodEnv(dir), cwd: dir }, d), 'clock')).toMatchObject({ status: 'ok', message: 'the clock is within a minute of openrouter.ai' });
      expect(answered).toEqual(['https://api.telnyx.com/', 'https://openrouter.ai/']);

      const local = { ...goodEnv(dir), JEV_PROVIDER: 'custom', JEV_BASE_URL: 'http://localhost:8000', JEV_MODEL: 'local-model' };
      const d2 = deps({ clock: new Error('offline') });
      expect(byId(await runDoctor({ env: local, cwd: dir }, d2), 'clock')).toMatchObject({ status: 'skip', message: 'the clock: no Date from api.telnyx.com' });
      expect(d2.seen.fetched.filter((u) => u.startsWith('HEAD'))).toEqual(['HEAD https://api.telnyx.com/']);
    });

    it('is skipped with nothing to compare with, and offline', async () => {
      const dir = tempDir();
      const laptop = { ...goodEnv(dir), PUBLIC_HOST: 'localhost', JEV_CLIENT: 'heuristic' };
      const d = deps();
      expect(byId(await runDoctor({ env: laptop, cwd: dir }, d), 'clock')).toMatchObject({ status: 'skip', message: expect.stringContaining('no other server this setup uses') });
      expect(d.seen.fetched).toEqual([]);
      const off = deps();
      expect(byId(await runDoctor({ env: goodEnv(dir), cwd: dir, offline: true }, off), 'clock')).toMatchObject({ status: 'skip', message: 'the clock: not asked (--offline)' });
      expect(off.seen.fetched).toEqual([]);
    });
  });

  it('prints one line per check, with the fix, and exits 1 only when one fails', async () => {
    const dir = tempDir();
    const file = join(dir, 'line.env');
    writeFileSync(file, Object.entries({ ...goodEnv(dir), HANDOFF_NUMBER: '+15555550123' }).map(([k, v]) => `${k}=${v}`).join('\n'), { mode: 0o600 });
    const out: string[] = [];
    const code = await main(['--env-file', file], { out: (l) => out.push(l), env: {}, invokedFrom: dir }, deps());
    expect(code).toBe(0);
    expect(out).toContain('warn  HANDOFF_NUMBER +15555550123 is a 555 number: calls handed off will go nowhere  ->  set it to a phone a person answers');
    expect(out).toContain(`ok    ${file} is readable by its owner alone`);
    expect(out.at(-1)).toBe('11 checks: 10 ok, 1 warn, 0 fail');
    expect(out.join('\n')).not.toContain('test-key-not-real');
    const failing = await main(['--env-file', join(dir, 'missing.env')], { out: (l) => out.push(l), env: {}, invokedFrom: dir }, deps());
    expect(failing).toBe(1);
    expect(out).toContain(`fail  ENV_FILE does not exist: ${join(dir, 'missing.env')}  ->  run pnpm configure, or name the file: ENV_FILE=<path> pnpm diagnose`);
  });

  it('reads several settings files in ENV_FILE, comma-separated, a later one winning, and checks each is its owner\'s alone', async () => {
    const dir = tempDir();
    const first = join(dir, 'line.env');
    const second = join(dir, 'render.env');
    writeFileSync(first, Object.entries({ ...goodEnv(dir), HANDOFF_NUMBER: '+15555550123' }).map(([k, v]) => `${k}=${v}`).join('\n'), { mode: 0o600 });
    writeFileSync(second, 'HANDOFF_NUMBER=+15555550199\n', { mode: 0o644 });
    const out: string[] = [];
    await main([], { out: (l) => out.push(l), env: { ENV_FILE: 'line.env,render.env' }, invokedFrom: dir }, deps());
    expect(out[0]).toBe(`settings from ${first}, ${second}`);
    expect(out).toContain(`ok    ${first} is readable by its owner alone`);
    expect(out).toContain(`warn  ${second} can be read by others (mode 644), and it holds keys  ->  chmod 600 ${second}`);
    const none: string[] = [];
    expect(await main([], { out: (l) => none.push(l), env: { ENV_FILE: ',' }, invokedFrom: dir }, deps())).toBe(1);
    expect(none).toEqual(['fail  ENV_FILE names no file: ","  ->  name a settings file: ENV_FILE=<path> pnpm diagnose, or several separated by commas']);
    // The second file's HANDOFF_NUMBER, not the first's.
    expect(out.join('\n')).toContain('HANDOFF_NUMBER +15555550199 is a 555 number');
    expect(out.join('\n')).not.toContain('+15555550123');
  });

  it('warns when the settings file can be read by others, since it holds keys', async () => {
    const dir = tempDir();
    const file = join(dir, 'line.env');
    writeFileSync(file, Object.entries(goodEnv(dir)).map(([k, v]) => `${k}=${v}`).join('\n'));
    chmodSync(file, 0o644);
    const out: string[] = [];
    await main([], { out: (l) => out.push(l), env: { ENV_FILE: file }, invokedFrom: dir }, deps());
    expect(out).toContain(`warn  ${file} can be read by others (mode 644), and it holds keys  ->  chmod 600 ${file}`);
    expect(settingsFileCheck(file, 'win32').status).toBe('skip');
  });

  it('formats a skipped check plainly', () => {
    expect(formatResult({ id: 'clock', status: 'skip', message: 'the clock: no answer to read the time from' })).toBe('skip  the clock: no answer to read the time from');
  });

  it('is a script at the repository root', () => {
    const root = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as { scripts: Record<string, string> };
    expect(root.scripts.diagnose).toBe('tsx packages/dialogwright/src/define/cli.ts diagnose');
  });
});

describe('pnpm diagnose with a host file (host.yaml: several apps on one server)', () => {
  /** Two apps that both name MAIN_LINE, each with its own; the server's settings beside host.yaml. */
  function hosted(serverExtra: Record<string, string> = {}): string {
    const dir = tempDir();
    for (const id of ['one', 'two']) {
      mkdirSync(join(dir, 'apps', id), { recursive: true });
      writeFileSync(join(dir, 'apps', id, 'app.yaml'), `id: ${id}\ntransfer:\n  default: env.MAIN_LINE\n`);
    }
    writeFileSync(join(dir, 'apps', 'one', '.env'), 'MAIN_LINE=+15555550201\n', { mode: 0o600 });
    // An app's .env from before the host, with a server setting in it: not read under a host.
    writeFileSync(join(dir, 'apps', 'two', '.env'), 'MAIN_LINE=sip:desk@pbx.example.com\nTWILIO_AUTH_TOKEN=not-read\nVIP_NUMBERS=+15555550177\n', { mode: 0o600 });
    writeFileSync(join(dir, 'host.yaml'), 'apps: [apps/one, apps/two]\nnumbers:\n  - { number: env.ONE_LINE, app: one }\n');
    writeFileSync(join(dir, '.env'), Object.entries({ ...goodEnv(dir), ONE_LINE: '+15555550301', ...serverExtra }).map(([k, v]) => `${k}=${v}`).join('\n'), { mode: 0o600 });
    return dir;
  }

  it('checks the server, then the numbers, then each app with its own variables, never a value', async () => {
    const dir = hosted();
    const out: string[] = [];
    const code = await main(['--offline'], { out: (l) => out.push(l), env: {}, invokedFrom: dir, root: dir }, deps());
    expect(code).toBe(0);
    expect(out[0]).toBe(`the apps of ${join(dir, 'host.yaml')} (one, two): settings from ${join(dir, '.env')} (offline)`);
    expect(out).toContain("ok    host.yaml's numbers: ONE_LINE (one), each set and its own; any other number reaches one");
    expect(out).toContain("warn  app one: app.yaml's transfer.default reads MAIN_LINE: a 555 number, so calls handed off there will go nowhere  ->  set MAIN_LINE to a phone a person answers");
    expect(out).toContain("ok    app two: app.yaml's transfer.default reads MAIN_LINE: set, a SIP address");
    // A server setting left in an app's own file does nothing under a host: a warning, by name; any other name is the app's code's.
    expect(out.find((l) => l.includes('app two:') && l.includes('TWILIO_AUTH_TOKEN'))).toMatch(/^warn  app two: .*sets TWILIO_AUTH_TOKEN, the server's own setting: under a host the server reads it only from its own settings file, so here it does nothing  ->  move it to the server's settings file/);
    expect(out.find((l) => l.includes('app two:') && l.includes('VIP_NUMBERS'))).toMatch(/^ok    app two: .*also sets VIP_NUMBERS, not named by its YAML: available to its code through ctx.env$/);
    expect(out.join('\n')).not.toContain('+15555550201');
    expect(out.join('\n')).not.toContain('not-read');
    expect(out.join('\n')).not.toContain('5555550177');
  });

  it('fails an app variable that only another app sets, and a number unset', async () => {
    const dir = hosted();
    rmSync(join(dir, 'apps', 'one', '.env'));
    writeFileSync(join(dir, '.env'), Object.entries(goodEnv(dir)).map(([k, v]) => `${k}=${v}`).join('\n'), { mode: 0o600 });
    const out: string[] = [];
    expect(await main(['--host', 'host.yaml', '--offline'], { out: (l) => out.push(l), env: {}, invokedFrom: dir, root: dir }, deps())).toBe(1);
    expect(out).toContain("fail  app one: app.yaml's transfer.default reads MAIN_LINE, which is not set: the server will not start  ->  set MAIN_LINE in the settings file");
    expect(out.find((l) => l.startsWith('fail  host.yaml'))).toContain("host.yaml's numbers name ONE_LINE, which is not set");
  });

  it('warns of an app that hands off to the server\'s HANDOFF_NUMBER, a service with no URL, and two apps sharing a sign-in audience', async () => {
    const dir = hosted({ CHAT: 'on', CHAT_SIGNIN: 'jwt', CHAT_JWKS_URL: 'https://id.example.com/jwks', CHAT_ISSUER: 'https://id.example.com', CHAT_AUDIENCE: 'portal' });
    writeFileSync(join(dir, 'apps', 'two', 'app.yaml'), 'id: two\n');
    writeFileSync(join(dir, 'host.yaml'), 'apps: [apps/one, { folder: apps/two, services: { scheduler: env.SCHEDULER_URL } }]\n');
    const out: string[] = [];
    await main(['--offline'], { out: (l) => out.push(l), env: {}, invokedFrom: dir, root: dir }, deps());
    expect(out).toContain("warn  app two: no transfer targets and no HANDOFF_NUMBER of its own: its handoffs go to the server's HANDOFF_NUMBER  ->  set HANDOFF_NUMBER in the app's own settings file, or give it transfer targets (app.yaml)");
    expect(out).toContain("warn  app two: host.yaml's services.scheduler reads SCHEDULER_URL, which is not set: the service's requests are answered with no result  ->  set SCHEDULER_URL to the service's URL in the app's own settings file");
    expect(out.find((l) => l.includes('take tokens for one audience'))).toContain('one, two');
    writeFileSync(join(dir, 'apps', 'two', '.env'), 'HANDOFF_NUMBER=+15555550299\nSCHEDULER_URL=https://scheduler.example.com/agent\nCHAT_AUDIENCE=two-portal\n', { mode: 0o600 });
    const again: string[] = [];
    await main(['--offline'], { out: (l) => again.push(l), env: {}, invokedFrom: dir, root: dir }, deps());
    expect(again.filter((l) => l.includes('no transfer targets') || l.includes('take tokens for one audience'))).toEqual([]);
    expect(again).toContain("ok    app two: host.yaml's services.scheduler reads SCHEDULER_URL: set, scheduler.example.com");
  });

  it('checks an app\'s own identity provider for its chat\'s sign-in', async () => {
    const dir = hosted({ CHAT: 'on', CHAT_SIGNIN: 'jwt', CHAT_JWKS_URL: 'https://id.example.com/jwks', CHAT_ISSUER: 'https://id.example.com', CHAT_AUDIENCE: 'portal' });
    writeFileSync(join(dir, 'apps', 'one', '.env'), 'MAIN_LINE=+15555550201\nCHAT_JWKS_URL=https://id-one.example.com/jwks\nCHAT_ISSUER=https://id-one.example.com\nCHAT_AUDIENCE=one\n', { mode: 0o600 });
    writeFileSync(join(dir, 'apps', 'two', '.env'), 'MAIN_LINE=sip:desk@pbx.example.com\nCHAT_JWKS_URL=http://id-two.example.com/jwks\n', { mode: 0o600 });
    const out: string[] = [];
    expect(await main(['--offline'], { out: (l) => out.push(l), env: {}, invokedFrom: dir, root: dir }, deps())).toBe(1);
    expect(out).toContain('ok    app one: its own chat sign-in: keys at id-one.example.com, issuer https://id-one.example.com');
    expect(out).toContain("fail  app two: its own CHAT_JWKS_URL is not an https URL: the server will not start  ->  set CHAT_JWKS_URL in the app's own settings file to its identity provider's https JWKS URL");
    expect(out.find((l) => l.startsWith('warn  app two: its own CHAT_JWKS_URL with the server'))).toBeDefined();
  });

  it('a host file naming an app with a business.yaml fails check and diagnose with a fix', async () => {
    const dir = hosted();
    // An app of the old agent mode, as its folders were: app.yaml says mode: agent, beside a business.yaml.
    mkdirSync(join(dir, 'apps', 'old'), { recursive: true });
    writeFileSync(join(dir, 'apps', 'old', 'app.yaml'), 'id: old\nmode: agent\n');
    writeFileSync(join(dir, 'apps', 'old', 'business.yaml'), 'business:\n  name: Example Business\n');
    writeFileSync(join(dir, 'host.yaml'), 'apps: [apps/one, apps/old]\n');
    // Never read half-built: the folder does not load, and defineApp refuses it, so the server does not start.
    const loaded = loadAppFolder(join(dir, 'apps', 'old'));
    expect(loaded.config).toBeNull();
    expect(loaded.problems).toEqual([expect.objectContaining({ file: 'business.yaml', fix: OLD_AGENT_MODE_FIX })]);
    // pnpm check host.yaml: the app's problem, with the fix.
    const checked: string[] = [];
    expect(await cliMain(['check', 'host.yaml'], { out: (l) => checked.push(l), err: (l) => checked.push(l), cwd: dir })).toBe(1);
    expect(checked.find((l) => l.includes('business.yaml') && l.includes('the old agent mode'))).toContain(`->  ${OLD_AGENT_MODE_FIX}`);
    // pnpm diagnose: the app fails, with the same fix.
    const out: string[] = [];
    expect(await main(['--host', 'host.yaml', '--offline'], { out: (l) => out.push(l), env: {}, invokedFrom: dir, root: dir }, deps())).toBe(1);
    expect(out).toContain(`fail  app old: business.yaml is the old agent mode's file, and that mode is no longer read or run: the server will not start  ->  ${OLD_AGENT_MODE_FIX}`);
  });

  it('takes --app for one app as before, and says a host file\'s problems', async () => {
    const dir = hosted();
    writeFileSync(join(dir, 'host.yaml'), 'apps: [apps/one, apps/nowhere]\n');
    const out: string[] = [];
    expect(await main(['--offline'], { out: (l) => out.push(l), env: {}, invokedFrom: dir, root: dir }, deps())).toBe(1);
    expect(out[0]).toMatch(/^fail  .*host\.yaml:1:18  the app folder apps\/nowhere does not exist/);
    expect(await main(['--app', 'one', '--host', 'host.yaml'], { out: (l) => out.push(l), env: {}, invokedFrom: dir, root: dir }, deps())).toBe(2);
  });
});


describe('pnpm diagnose: generated wording', () => {
  const MESSAGE = fileURLToPath(new URL('../testing/message', import.meta.url));
  it('nothing for an app that generates no line', () => {
    expect(wordingChecks(fileURLToPath(new URL('../testing/callback', import.meta.url)), {})).toEqual([]);
  });
  it('who words the lines, the key by its variable only; every line fixed with RENDER_PROVIDER unset; a setting the server would refuse', () => {
    expect(wordingChecks(MESSAGE, {})[0]).toMatchObject({ id: 'wording', status: 'warn', message: '9 generated lines, but RENDER_PROVIDER is unset: every line is said fixed' });
    const ok = wordingChecks(MESSAGE, { RENDER_PROVIDER: 'anthropic', ANTHROPIC_API_KEY: 'sk-test-not-real', RENDER_SHARE: '50' })[0]!;
    expect(ok).toMatchObject({ status: 'ok', message: '9 generated lines, worded by claude-haiku-5-5 from anthropic (named by the environment; key in ANTHROPIC_API_KEY; thinking disabled), 50% of calls, within 900 ms on a call and 1500 ms in a chat, its checks 500 and 1000 ms, a knowledge answer\'s hold line after 3000 ms of silence on a call and 2500 ms in a chat' });
    expect(JSON.stringify(ok)).not.toContain('sk-test-not-real');
    // How the model thinks: its own least (Sonnet 5.5's between-tools), or the settings', each checked.
    expect(wordingChecks(MESSAGE, { RENDER_PROVIDER: 'anthropic', ANTHROPIC_API_KEY: 'sk-test-not-real', RENDER_MODEL: 'claude-sonnet-5-5' })[0]!.message).toContain('(named by the environment; key in ANTHROPIC_API_KEY; thinking between-tools)');
    expect(wordingChecks(MESSAGE, { RENDER_PROVIDER: 'anthropic', ANTHROPIC_API_KEY: 'sk-test-not-real', RENDER_THINKING: 'adaptive', RENDER_EFFORT: 'low' })[0]!.message).toContain('(named by the environment; key in ANTHROPIC_API_KEY; thinking adaptive, effort low)');
    expect(wordingChecks(MESSAGE, { RENDER_PROVIDER: 'anthropic', ANTHROPIC_API_KEY: 'sk-test-not-real', RENDER_THINKING: 'on' })[0]).toMatchObject({ status: 'fail', message: '9 generated lines: RENDER_THINKING must be disabled, between-tools, adaptive, omit, got "on": the server will not start' });
    expect(wordingChecks(MESSAGE, { RENDER_PROVIDER: 'openrouter' })[0]).toMatchObject({ status: 'fail', message: '9 generated lines: missing required environment variable OPENROUTER_API_KEY (RENDER_PROVIDER=openrouter): the server will not start' });
  });
  it('the model the app names in style.yaml: its key missing is a warning; with it, named as the app\'s; the environment over it (live findings item 27)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'wording-named-'));
    try {
      for (const f of ['app.yaml', 'intents.yaml', 'forms.yaml', 'prompts.yaml', 'policy.yaml', 'slots.yaml', 'style.yaml']) writeFileSync(join(dir, f), readFileSync(join(MESSAGE, f), 'utf8'));
      writeFileSync(join(dir, 'style.yaml'), `${readFileSync(join(MESSAGE, 'style.yaml'), 'utf8').trimEnd()}\nmodel:\n  provider: openrouter\n  id: google/gemini-3.1-flash-lite-preview\n`);
      expect(wordingChecks(dir, {})[0]).toEqual({ id: 'wording', status: 'warn', message: "9 generated lines, worded by style.yaml's model, openrouter google/gemini-3.1-flash-lite-preview, but OPENROUTER_API_KEY is unset: every line is said fixed", fix: 'set OPENROUTER_API_KEY in the settings file to have them generated' });
      const ok = wordingChecks(dir, { OPENROUTER_API_KEY: 'or-test-not-real' })[0]!;
      expect(ok).toMatchObject({ status: 'ok', message: "9 generated lines, worded by google/gemini-3.1-flash-lite-preview from openrouter (named in style.yaml; key in OPENROUTER_API_KEY), 100% of calls, within 900 ms on a call and 1500 ms in a chat, its checks 500 and 1000 ms, a knowledge answer's hold line after 3000 ms of silence on a call and 2500 ms in a chat" });
      expect(JSON.stringify(ok)).not.toContain('or-test-not-real');
      // The environment chose the provider and its key is missing: the server will not start, as before.
      expect(wordingChecks(dir, { RENDER_PROVIDER: 'openrouter' })[0]).toMatchObject({ status: 'fail', message: '9 generated lines: missing required environment variable OPENROUTER_API_KEY (RENDER_PROVIDER=openrouter): the server will not start' });
      // RENDER_MODEL with RENDER_PROVIDER names the model, and the line says the environment named it.
      expect(wordingChecks(dir, { RENDER_PROVIDER: 'openrouter', RENDER_MODEL: 'vendor/other', OPENROUTER_API_KEY: 'k' })[0]!.message).toContain('worded by vendor/other from openrouter (named by the environment; key in OPENROUTER_API_KEY)');
      expect(wordingChecks(dir, { RENDER_PROVIDER: 'anthropic', ANTHROPIC_API_KEY: 'sk-test-not-real' })[0]!.message).toContain('worded by claude-haiku-5-5 from anthropic (named by the environment; key in ANTHROPIC_API_KEY; thinking disabled)');
      // Inception: its key by its variable, what it sends; a temperature of another provider's held to Mercury's range, and said so.
      writeFileSync(join(dir, 'style.yaml'), `${readFileSync(join(MESSAGE, 'style.yaml'), 'utf8').trimEnd()}\nmodel:\n  provider: inception\n  id: mercury-3\n`);
      expect(wordingChecks(dir, {})[0]).toMatchObject({ status: 'warn', fix: 'set INCEPTION_API_KEY in the settings file to have them generated' });
      expect(wordingChecks(dir, { INCEPTION_API_KEY: 'in-test-not-real' })[0]).toMatchObject({ status: 'ok', message: '9 generated lines, worded by mercury-3 from inception (named in style.yaml; key in INCEPTION_API_KEY; reasoning_effort instant, realtime), 100% of calls, within 900 ms on a call and 1500 ms in a chat, its checks 500 and 1000 ms, a knowledge answer\'s hold line after 3000 ms of silence on a call and 2500 ms in a chat' });
      writeFileSync(join(dir, 'style.yaml'), `${readFileSync(join(MESSAGE, 'style.yaml'), 'utf8').trimEnd()}\nmodel:\n  provider: openrouter\n  temperature: 0.2\n`);
      expect(wordingChecks(dir, { RENDER_PROVIDER: 'inception', INCEPTION_API_KEY: 'in-test-not-real' })[0]).toMatchObject({ status: 'warn', message: expect.stringContaining("style.yaml's temperature 0.2 is sent as 0.5, as Inception takes 0.5 to 1") });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('pnpm diagnose: generated wording counts the lines as the app is built (review fixes)', () => {
  it('a form line that names a slot hidden whole in the records is not counted: it stays fixed', () => {
    const dir = mkdtempSync(join(tmpdir(), 'wording-doctor-'));
    try {
      const src = fileURLToPath(new URL('../testing/message', import.meta.url));
      for (const f of ['app.yaml', 'intents.yaml', 'forms.yaml', 'prompts.yaml', 'policy.yaml', 'slots.yaml', 'style.yaml']) writeFileSync(join(dir, f), readFileSync(join(src, f), 'utf8'));
      writeFileSync(join(dir, 'slots.yaml'), readFileSync(join(src, 'slots.yaml'), 'utf8').replace("  group: [3, 3, 4]\n", "  group: [3, 3, 4]\n  redact: length\n"));
      writeFileSync(join(dir, 'prompts.yaml'), readFileSync(join(src, 'prompts.yaml'), 'utf8').replace("text: Sorry, what's the ten-digit number to call you back on?", 'text: "Sorry, is it {phone}?"'));
      expect(wordingChecks(dir, {})[0]!.message).toBe('8 generated lines, but RENDER_PROVIDER is unset: every line is said fixed');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('pnpm diagnose: the languages a carrier is sent (live findings, 2026-10-13)', () => {
  const LIBRARY = fileURLToPath(new URL('../define/fixture', import.meta.url));
  const ROUTED = fileURLToPath(new URL('../testing/routed', import.meta.url));
  const server = (voiceProviders: string[], twilioSpeechModel: string | null = 'flux') => ({ voiceProviders, twilioTranscriptionProvider: 'Deepgram', twilioSpeechModel, telnyxTranscriptionProvider: null });
  const telnyxServer = (telnyxSpeechModel: string | null) => ({ ...server(['telnyx']), telnyxTranscriptionProvider: 'deepgram', telnyxSpeechModel });

  it('on Telnyx, warns of a language beside the server\'s English-only TELNYX_SPEECH_MODEL, and of a default locale heard with it', () => {
    expect(languageChecks(LIBRARY, telnyxServer(null))).toHaveLength(1); // the bare tag alone, as before
    const flux = languageChecks(LIBRARY, telnyxServer('flux'));
    expect(flux[1]).toMatchObject({ id: 'languages', status: 'warn', message: expect.stringMatching(/^the locale es \(heard as es\) names no recognizer of its own on Telnyx, while en-US is heard with deepgram flux \(the server's\), which hears English only/) });
    expect(languageChecks(LIBRARY, telnyxServer('flux-multi'))).toHaveLength(1);
    const dir = mkdtempSync(join(tmpdir(), 'languages-doctor-telnyx-'));
    try {
      for (const f of ['app.yaml', 'intents.yaml', 'forms.yaml', 'prompts.yaml', 'policy.yaml']) writeFileSync(join(dir, f), readFileSync(join(LIBRARY, f), 'utf8'));
      writeFileSync(join(dir, 'app.yaml'), readFileSync(join(LIBRARY, 'app.yaml'), 'utf8').replace('locale: en-US', 'locale: es-US'));
      expect(languageChecks(dir, telnyxServer('flux'))).toEqual([{
        id: 'languages', status: 'warn',
        message: 'the default locale es-US is heard as es-US on Telnyx with deepgram flux (the server\'s), which hears English only',
        fix: 'name a recognizer that hears es-US for the locale: voice.locales.es-US.recognition.telnyx: { provider: <one that hears it> }; or set the server\'s TELNYX_SPEECH_MODEL to a model that hears it',
      }]);
      expect(languageChecks(dir, telnyxServer(null))[0]).toMatchObject({ status: 'ok' });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('refuses a bare tag on a server that answers on Twilio, and warns of it on Telnyx alone, where it is not known', () => {
    const twilio = languageChecks(LIBRARY, server(['twilio']));
    expect(twilio[0]).toMatchObject({ id: 'languages', status: 'fail', fix: 'set voice.locales.es.tts and voice.locales.es.transcription to a tag with its region, such as es-US or es-MX' });
    expect(twilio[0]!.message).toMatch(/^the locale es is spoken and heard as "es" .*: Twilio, which this server answers on, will refuse it$/);
    const telnyx = languageChecks(LIBRARY, server(['telnyx']));
    expect(telnyx).toEqual([expect.objectContaining({ status: 'warn', message: expect.stringContaining('whether Telnyx takes one is not known') })]);
  });

  it('warns of a language with no recognizer of its own beside the server\'s English-only model, by the server\'s own setting', () => {
    const flux = languageChecks(LIBRARY, server(['twilio']));
    expect(flux[1]).toEqual({
      id: 'languages', status: 'warn',
      message: 'the locale es (heard as es) names no recognizer of its own on Twilio, while en-US is heard with Deepgram flux (the server\'s), which hears English only: on a live Twilio call such a language was heard with the start language\'s flux after a switch, and Twilio failed to connect it',
      fix: 'name a recognizer that hears es for the locale: voice.locales.es.recognition.twilio: { provider: Deepgram, model: nova-3-general }',
    });
    // TWILIO_SPEECH_MODEL names a model that hears more than English: the tag alone is left.
    expect(languageChecks(LIBRARY, server(['twilio'], 'nova-3-general'))).toHaveLength(1);
  });

  it('on Twilio, fails a bare tts and a certain English-only hearing (own, or the server\'s for the default locale), and warns of a bare transcription and of another language\'s model (the maintainer\'s decision)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'languages-doctor-'));
    try {
      for (const f of ['app.yaml', 'intents.yaml', 'forms.yaml', 'prompts.yaml', 'policy.yaml']) writeFileSync(join(dir, f), readFileSync(join(LIBRARY, f), 'utf8'));
      mkdirSync(join(dir, 'locale', 'es'), { recursive: true });
      for (const f of ['prompts.yaml', 'slots.yaml', 'intents.yaml']) writeFileSync(join(dir, 'locale', 'es', f), readFileSync(join(LIBRARY, 'locale', 'es', f), 'utf8'));
      const withEs = (es: string) => writeFileSync(join(dir, 'app.yaml'), readFileSync(join(LIBRARY, 'app.yaml'), 'utf8').replace('voice:\n', `voice:\n  locales:\n    es: ${es}\n`));
      // A bare transcription alone: a warning; its own flux: a fail.
      withEs('{ tts: es-US, transcription: es, recognition: { twilio: { provider: Deepgram, model: flux } } }');
      expect(languageChecks(dir, server(['twilio'])).map((r) => r.status)).toEqual(['warn', 'fail']);
      // On Telnyx alone, the Twilio recognizer is not looked at, and the bare transcription is a warning.
      expect(languageChecks(dir, server(['telnyx'])).map((r) => r.status)).toEqual(['warn']);
      // {} of its own beside the server's flux: another language's, a warning.
      withEs('{ tts: es-US, transcription: es-US, recognition: { twilio: {} } }');
      expect(languageChecks(dir, server(['twilio']))).toEqual([expect.objectContaining({ status: 'warn', message: expect.stringContaining('names an empty recognizer ({})') })]);
      // A default locale other than English heard with the server's flux: a fail.
      writeFileSync(join(dir, 'app.yaml'), readFileSync(join(LIBRARY, 'app.yaml'), 'utf8').replace('locale: en-US', 'locale: es-US'));
      rmSync(join(dir, 'locale'), { recursive: true, force: true });
      expect(languageChecks(dir, server(['twilio']))).toEqual([expect.objectContaining({ status: 'fail', message: expect.stringContaining('the default locale es-US is heard as es-US on Twilio with Deepgram flux (the server\'s)') })]);
      expect(languageChecks(dir, server(['twilio'], 'nova-3-general'))[0]).toMatchObject({ status: 'ok' });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('names each locale\'s languages when nothing is wrong, and says nothing of an app that names none', () => {
    expect(languageChecks(ROUTED, server(['twilio', 'telnyx']))).toEqual([
      { id: 'languages', status: 'ok', message: 'languages: en-US as en-US; es as es-US, each with its region, and none heard by a recognizer that hears English only' },
    ]);
    expect(languageChecks(fileURLToPath(new URL('../testing/callback', import.meta.url)), server(['twilio']))).toEqual([]);
  });
});

describe('an agent app (pnpm diagnose)', () => {
  const server = (env: Record<string, string>) => loadConfig({ PUBLIC_HOST: 'localhost', VOICE_PROVIDERS: 'none', CHAT: 'on', CHAT_ALLOWED_ORIGINS: 'https://www.example.com', ...env });

  it('names its model\'s key by its variable and fails without it; fails a decision model that reads no yes; warns of a chat that names its number', () => {
    expect(converseChecks(CONVERSE_FIXTURE_DIR, {}, server({ JEV_CLIENT: 'stub' }))).toEqual([
      { id: 'converse', status: 'fail', message: "an agent app: the conversation's model anthropic:claude-haiku-5-5 (agent.yaml's model.default), but ANTHROPIC_API_KEY is unset: the server will not start", fix: "set ANTHROPIC_API_KEY in the settings file (the model's key)" },
      { id: 'converse', status: 'fail', message: "an agent app's read-backs are read by the decision model, and JEV_CLIENT is stub: no caller's yes is read, so no change is ever made", fix: 'set JEV_CLIENT=jev and its key, TYPESAFE_API_KEY (pnpm configure asks)' },
      { id: 'converse', status: 'warn', message: 'a chat may name the number it calls from in its context (app.yaml chat.callerNumberFromContext: true): a site could claim an account', fix: 'turn it off (delete chat.callerNumberFromContext) outside tests and the simulated callers' },
    ]);
  });

  it('is ok with both keys; where a carrier is listed, checks a voice for it and the transfer number', () => {
    const keys = { ANTHROPIC_API_KEY: 'x', TYPESAFE_API_KEY: 'y' };
    const found = converseChecks(CONVERSE_FIXTURE_DIR, keys, server({ ...keys, JEV_CLIENT: 'jev', VOICE_PROVIDERS: 'twilio', TWILIO_AUTH_TOKEN: 't', HANDOFF_NUMBER: '+15555550199' }));
    expect(found.map((r) => r.status)).toEqual(['ok', 'ok', 'warn', 'ok', 'warn']);
    expect(found[0]!.message).toBe("an agent app: the conversation's model anthropic:claude-haiku-5-5 (agent.yaml's model.default), key in ANTHROPIC_API_KEY, within 6000 ms a reply");
    expect(found[1]!.message).toMatch(/^an agent app's read-backs are read by .+, key in TYPESAFE_API_KEY$/);
    expect(found.slice(2, 4)).toEqual([
      { id: 'converse', status: 'warn', message: "an agent app's calls on twilio have no voice of the business's own (agent.yaml persona.voices.twilio) nor the deployment's (TTS_PROVIDER and TTS_VOICE): they are spoken in the carrier's default voice", fix: 'name the voice in agent.yaml persona.voices.twilio' },
      { id: 'converse', status: 'ok', message: 'agent.yaml names no transfer number (transfer.number): a call the line hands to a person ends after the handoff line, the caller offered a call back; a call the server cannot keep goes to HANDOFF_NUMBER' },
    ]);
    expect(JSON.stringify(found)).not.toMatch(/"x"|"y"/);
    // No carrier: no call, so no voice and no transfer number to check.
    expect(converseChecks(CONVERSE_FIXTURE_DIR, keys, server({ ...keys, JEV_CLIENT: 'jev' })).map((r) => r.status)).toEqual(['ok', 'ok', 'warn']);
  });

  it('a google calendar: the key file setting unset, a file that cannot be read or is no key, the calendar\'s setting unset; never the path', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dw-diag-gcal-'));
    try {
      const pem = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
      const good = join(dir, 'secret-key.json');
      writeFileSync(good, JSON.stringify({ client_email: 'line@example-project.iam.gserviceaccount.com', private_key: pem, token_uri: 'https://oauth2.googleapis.com/token' }));
      const bad = join(dir, 'secret-bad.json');
      writeFileSync(bad, '{"client_email": "x"}');
      const statuses = (calendarId: string, env: Record<string, string>) => googleCalendarChecks(calendarId, env).map((r) => `${r.status}: ${r.message}`);
      expect(statuses('visits@group.calendar.example.com', {})).toEqual([expect.stringMatching(/^fail: .*GOOGLE_CALENDAR_KEY_FILE is unset/)]);
      expect(statuses('visits@group.calendar.example.com', { GOOGLE_CALENDAR_KEY_FILE: join(dir, 'secret-missing.json') })).toEqual([expect.stringMatching(/^fail: .*cannot be read/)]);
      expect(statuses('visits@group.calendar.example.com', { GOOGLE_CALENDAR_KEY_FILE: bad })).toEqual([expect.stringMatching(/^fail: .*is not a service account's key/)]);
      expect(statuses('env.VISIT_CALENDAR', { GOOGLE_CALENDAR_KEY_FILE: good })).toEqual([expect.stringMatching(/^fail: .*VISIT_CALENDAR, which is unset: the server will not start/), expect.stringMatching(/^ok: /)]);
      expect(statuses('env.VISIT_CALENDAR', { GOOGLE_CALENDAR_KEY_FILE: good, VISIT_CALENDAR: 'visits@group.calendar.example.com' })).toEqual([expect.stringMatching(/^ok: .*shared with the service account's address/)]);
      // The settings are right, and the line still reaches Google only where the app's code makes its calendar
      // with businessCalendar(...): said plainly, since a calendar of the app's own never asks Google.
      expect(statuses('visits@group.calendar.example.com', { GOOGLE_CALENDAR_KEY_FILE: good })).toEqual([expect.stringMatching(/^ok: .*only where the app's code makes its calendar with businessCalendar\(\.\.\.\).*a calendar the app's code keeps itself is not Google's/)]);
      const all = JSON.stringify([good, bad, join(dir, 'secret-missing.json')].flatMap((f) => googleCalendarChecks('env.VISIT_CALENDAR', { GOOGLE_CALENDAR_KEY_FILE: f })));
      expect(all).not.toContain(dir);
      expect(all).not.toContain('secret');
      expect(all).not.toContain('PRIVATE');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('diagnose warns of an agent app on a number with no voice for its carrier', () => {
    const dir = mkdtempSync(join(tmpdir(), 'converse-voices-'));
    try {
      writeFileSync(join(dir, 'app.yaml'), readFileSync(join(CONVERSE_FIXTURE_DIR, 'app.yaml'), 'utf8'));
      writeFileSync(join(dir, 'agent.yaml'), readFileSync(join(CONVERSE_FIXTURE_DIR, 'agent.yaml'), 'utf8')
        .replace('persona:\n  style: Plain, warm and brief.\n', 'persona:\n  style: Plain, warm and brief.\n  voices: { telnyx: Telnyx.NaturalHD.astra }\n')
        .replace('model:\n', 'transfer: { number: "+15555550177" }\nmodel:\n'));
      const carriers = server({ JEV_CLIENT: 'stub', VOICE_PROVIDERS: 'twilio,telnyx', TWILIO_AUTH_TOKEN: 't', TELNYX_PUBLIC_KEY, HANDOFF_NUMBER: '+15555550199' });
      const calls = converseChecks(dir, {}, carriers).filter((r) => /voice|transfer/.test(r.message));
      expect(calls).toEqual([
        { id: 'converse', status: 'warn', message: "an agent app's calls on twilio have no voice of the business's own (agent.yaml persona.voices.twilio) nor the deployment's (TTS_PROVIDER and TTS_VOICE): they are spoken in the carrier's default voice", fix: 'name the voice in agent.yaml persona.voices.twilio' },
        { id: 'converse', status: 'ok', message: "an agent app's calls on telnyx are spoken in Telnyx.NaturalHD.astra (agent.yaml persona.voices.telnyx)" },
        { id: 'converse', status: 'warn', message: 'an agent app hands its calls to a person at +15555550177 (agent.yaml transfer.number), a 555 number: calls handed off will go nowhere', fix: 'set it to a phone a person answers' },
      ]);
      // The deployment's voice, where the business names none: spoken in it.
      const deployed = converseChecks(dir, {}, server({ JEV_CLIENT: 'stub', VOICE_PROVIDERS: 'twilio', TWILIO_AUTH_TOKEN: 't', HANDOFF_NUMBER: '+15555550199', TTS_PROVIDER: 'Google', TTS_VOICE: 'en-US-Neural2-F' }));
      expect(deployed.find((r) => r.message.includes('on twilio'))).toEqual({ id: 'converse', status: 'ok', message: "an agent app's calls on twilio are spoken in the deployment's voice, en-US-Neural2-F (TTS_VOICE): agent.yaml names none (persona.voices.twilio)" });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('diagnose warns of a Twilio voice name with no provider where TTS_PROVIDER is unset, and not of one that names its provider', () => {
    const dir = mkdtempSync(join(tmpdir(), 'converse-tts-'));
    try {
      writeFileSync(join(dir, 'app.yaml'), readFileSync(join(CONVERSE_FIXTURE_DIR, 'app.yaml'), 'utf8'));
      const write = (twilio: string) => writeFileSync(join(dir, 'agent.yaml'), readFileSync(join(CONVERSE_FIXTURE_DIR, 'agent.yaml'), 'utf8')
        .replace('persona:\n  style: Plain, warm and brief.\n', `persona:\n  style: Plain, warm and brief.\n  voices: { twilio: ${twilio} }\n`));
      const on = server({ JEV_CLIENT: 'stub', VOICE_PROVIDERS: 'twilio', TWILIO_AUTH_TOKEN: 't', HANDOFF_NUMBER: '+15555550199' });
      const twilio = (r: CheckResult[]) => r.find((x) => x.message.includes('on twilio'))!;
      write('en-US-Neural2-F');
      expect(twilio(converseChecks(dir, {}, on))).toMatchObject({ id: 'converse', status: 'warn', message: expect.stringContaining('no TTS provider') });
      expect(twilio(converseChecks(dir, {}, server({ JEV_CLIENT: 'stub', VOICE_PROVIDERS: 'twilio', TWILIO_AUTH_TOKEN: 't', HANDOFF_NUMBER: '+15555550199', TTS_PROVIDER: 'Google', TTS_VOICE: 'x' }))).status).toBe('ok');
      write('{ voice: en-US-Neural2-F, provider: Google }');
      expect(twilio(converseChecks(dir, {}, on))).toMatchObject({ status: 'ok', message: expect.stringContaining('Google') });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('runs with the app\'s other checks when diagnose is given an agent app\'s folder', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'converse-run-'));
    try {
      const results = (await runDoctor({ env: { ...goodEnv(dir), ANTHROPIC_API_KEY: 'x' }, cwd: dir, appDir: CONVERSE_FIXTURE_DIR, offline: true }, deps())).filter((r) => r.id === 'converse');
      // On Telnyx with no voice of the business's own or the deployment's: warned; no transfer number, by choice.
      expect(results.map((r) => r.status)).toEqual(['ok', 'ok', 'warn', 'ok', 'warn']);
      expect(results[1]!.message).toMatch(/key in OPENROUTER_API_KEY$/);
      expect(results[2]!.message).toMatch(/^an agent app's calls on telnyx have no voice/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('fails a converse folder with problems, and says nothing of a scripted app', () => {
    const dir = mkdtempSync(join(tmpdir(), 'converse-diagnose-'));
    writeFileSync(join(dir, 'app.yaml'), readFileSync(join(CONVERSE_FIXTURE_DIR, 'app.yaml'), 'utf8'));
    writeFileSync(join(dir, 'agent.yaml'), readFileSync(join(CONVERSE_FIXTURE_DIR, 'agent.yaml'), 'utf8').replace('model:\n  default: anthropic:claude-haiku-5-5\n', ''));
    expect(converseChecks(dir, {}, null)).toEqual([{ id: 'converse', status: 'fail', message: 'an agent app whose app.yaml and agent.yaml have 1 problem: the server will not start', fix: 'run pnpm check on the app folder, and fix each line it prints' }]);
    rmSync(dir, { recursive: true, force: true });
    expect(converseChecks(fileURLToPath(new URL('../testing/message', import.meta.url)), {}, null)).toEqual([]);
  });

  it('on a host with a phone line, checks the voices of an agent app a number or the default puts calls through to, and refuses none', () => {
    const app = (dir: string, id: string) => ({ label: dir, dir, id, envFile: join(dir, 'no-such.env'), envNamed: false, services: {} });
    const host = (numbers: { variable: string; app: string }[], defaultApp: string) => ({ file: join(CALLBACK_DIR, 'host.yaml'), dir: CALLBACK_DIR, apps: [app(CALLBACK_DIR, 'callback'), app(CONVERSE_FIXTURE_DIR, 'converse')], numbers, defaultApp });
    const env = { PUBLIC_HOST: 'ivr.example.com', VOICE_PROVIDERS: 'twilio', TWILIO_AUTH_TOKEN: 't', HANDOFF_NUMBER: '+15555550199', CHAT: 'on', CHAT_ALLOWED_ORIGINS: 'https://www.example.com', VISIT_LINE: '+15555550105' };
    const voices = (h: ReturnType<typeof host>, e: Record<string, string> = env) => hostChecks(h, e).filter((r) => r.message.startsWith('app converse: an agent app\'s calls on')).map((r) => r.status);
    const refused = (h: ReturnType<typeof host>) => hostChecks(h, env).filter((r) => r.id === 'host' && r.status === 'fail');
    // On a number, or the default: its voice on each carrier is checked, and nothing is refused.
    expect(voices(host([{ variable: 'VISIT_LINE', app: 'converse' }], 'callback'))).toEqual(['warn']);
    expect(voices(host([], 'converse'))).toEqual(['warn']);
    expect(refused(host([{ variable: 'VISIT_LINE', app: 'converse' }], 'callback'))).toEqual([]);
    expect(refused(host([], 'converse'))).toEqual([]);
    // No carrier, or no number and not the default: no call reaches it, and nothing is said of its voices.
    expect(voices(host([{ variable: 'VISIT_LINE', app: 'converse' }], 'callback'), { ...env, VOICE_PROVIDERS: 'none' })).toEqual([]);
    expect(voices(host([{ variable: 'VISIT_LINE', app: 'callback' }], 'callback'))).toEqual([]);
  });
});

describe('Telnyx noise suppression in pnpm diagnose', () => {
  const krisp = { engine: 'Krisp' as const, settings: [['suppressionLevel', '75']] as const };
  it('says nothing unset', () => {
    expect(noiseSuppressionChecks({ voiceProviders: ['telnyx'], telnyxNoiseSuppression: null })).toEqual([]);
  });
  it('names what each Telnyx call starts with', () => {
    expect(noiseSuppressionChecks({ voiceProviders: ['twilio', 'telnyx'], telnyxNoiseSuppression: krisp })).toEqual([
      { id: 'carrier', status: 'ok', message: 'Telnyx calls start with noise suppression: Krisp (suppressionLevel 75) on the caller\'s audio (billed by Telnyx)' },
    ]);
  });
  it('warns that it is a Telnyx setting on a server with no Telnyx line', () => {
    expect(noiseSuppressionChecks({ voiceProviders: ['twilio'], telnyxNoiseSuppression: krisp })).toEqual([{
      id: 'carrier', status: 'warn',
      message: 'TELNYX_NOISE_SUPPRESSION is Krisp, a Telnyx setting, but VOICE_PROVIDERS lists no Telnyx line: no call is sent it',
      fix: 'list telnyx in VOICE_PROVIDERS, or unset TELNYX_NOISE_SUPPRESSION (Twilio\'s start document has no such setting)',
    }]);
  });
});

describe('texts in pnpm diagnose', () => {
  const SID = `AC${'0'.repeat(32)}`;
  const KEY = `KEY${'0'.repeat(20)}_${'a'.repeat(22)}`;
  const PUBLIC = generateKeyPairSync('ed25519').publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
  const base = { PUBLIC_HOST: 'voice.example.com', TEXT_FROM: '+15555550100' };

  it('says nothing with TEXT_FROM unset, and Twilio\'s as before', () => {
    expect(textChecks({})).toEqual([]);
    expect(textChecks({ ...base, TWILIO_ACCOUNT_SID: SID, TWILIO_AUTH_TOKEN: 't' })).toEqual([{ id: 'texts', status: 'ok', message: 'texts sent from ...0100 through Twilio\'s Messages API (TWILIO_ACCOUNT_SID set); texts that come in: POST /messages/twilio' }]);
  });

  it('Telnyx: the key by its prefix and length, never its value, and the webhook URL to paste on the messaging profile', () => {
    const out = textChecks({ ...base, TELNYX_API_KEY: KEY, TELNYX_PUBLIC_KEY: PUBLIC });
    expect(out).toEqual([{ id: 'texts', status: 'ok', message: `texts sent from ...0100 through Telnyx's Messaging API (TELNYX_API_KEY set: ${KEY.length} characters, starting KEY as a Telnyx API key does); texts that come in: POST https://voice.example.com/messages/telnyx, set as the inbound webhook URL of the messaging profile ...0100 is on (Mission Control, Messaging); a US local number's texts are delivered only once its 10DLC brand and campaign are registered with Telnyx` }]);
    expect(JSON.stringify(out)).not.toContain(KEY);
  });

  it('warns of a key that is not shaped as a Telnyx API key, the public key in its place, and no public key to check texts with', () => {
    const odd = textChecks({ ...base, TELNYX_API_KEY: 'abc123', TELNYX_PUBLIC_KEY: PUBLIC });
    expect(odd).toContainEqual(expect.objectContaining({ id: 'texts', status: 'warn', message: 'TELNYX_API_KEY does not start with KEY, as a Telnyx API key does (6 characters)' }));
    expect(odd[0]!.message).toContain('TELNYX_API_KEY set: 6 characters)');
    // Never a character of the key, whatever its shape.
    for (const c of odd) expect(`${c.message} ${c.fix ?? ''}`).not.toMatch(/abc/);
    expect(textChecks({ ...base, TELNYX_API_KEY: PUBLIC, TELNYX_PUBLIC_KEY: PUBLIC })).toContainEqual(expect.objectContaining({ status: 'warn', message: expect.stringMatching(/^TELNYX_API_KEY is the account's public key/) }));
    const unchecked = textChecks({ ...base, TELNYX_API_KEY: KEY });
    expect(unchecked).toContainEqual({ id: 'texts', status: 'warn', message: 'TELNYX_PUBLIC_KEY is unset: every text that comes in through Telnyx is refused, its signature unchecked', fix: 'set TELNYX_PUBLIC_KEY to the account\'s public key (Mission Control, Account settings, Keys & Credentials, Public Key)' });
    expect(textChecks({ ...base, TELNYX_API_KEY: KEY, SIGNATURE_CHECK: 'off' }).filter((c) => c.status === 'warn')).toEqual([]);
  });

  it('with no sender, Telnyx\'s texts set up and no TELNYX_PUBLIC_KEY: the texts that come in are refused, said with the fix', () => {
    const fix = 'set TELNYX_PUBLIC_KEY to the account\'s public key (Mission Control, Account settings, Keys & Credentials, Public Key)';
    expect(textChecks({ PUBLIC_HOST: 'voice.example.com', TELNYX_API_KEY: KEY })).toEqual([{ id: 'texts', status: 'warn', message: 'TELNYX_PUBLIC_KEY is unset: every text that comes in through Telnyx is refused, its signature unchecked', fix }]);
    expect(textChecks({ PUBLIC_HOST: 'voice.example.com', TEXT_PROVIDER: 'telnyx' })).toEqual([{ id: 'texts', status: 'warn', message: 'TELNYX_PUBLIC_KEY is unset: every text that comes in through Telnyx is refused, its signature unchecked', fix }]);
    expect(textChecks({ PUBLIC_HOST: 'voice.example.com', TELNYX_API_KEY: KEY, TELNYX_PUBLIC_KEY: PUBLIC })).toEqual([]);
  });

  it('says which carrier sends where both are set up and TEXT_PROVIDER names none', () => {
    expect(textChecks({ ...base, TWILIO_ACCOUNT_SID: SID, TWILIO_AUTH_TOKEN: 't', TELNYX_API_KEY: KEY })).toContainEqual(expect.objectContaining({ id: 'texts', status: 'warn', message: 'TWILIO_ACCOUNT_SID and TELNYX_API_KEY are both set and TEXT_PROVIDER is unset: texts are sent through Twilio', fix: 'set TEXT_PROVIDER=telnyx to send through Telnyx, or TEXT_PROVIDER=twilio to say so' }));
    expect(textChecks({ ...base, TWILIO_ACCOUNT_SID: SID, TWILIO_AUTH_TOKEN: 't', TELNYX_API_KEY: KEY, TEXT_PROVIDER: 'twilio' }).filter((c) => c.status === 'warn')).toEqual([]);
  });

  it('a setting the server would refuse fails, with the fix', () => {
    expect(textChecks({ ...base, TEXT_PROVIDER: 'telnyx' })).toEqual([{ id: 'texts', status: 'fail', message: expect.stringMatching(/^TEXT_PROVIDER is telnyx, but TELNYX_API_KEY is unset/), fix: 'fix the setting in the settings file, or unset TEXT_FROM to send no texts' }]);
  });
});

describe('consent to texts in pnpm diagnose (TEXT_CONSENT, final review 2026-12-07)', () => {
  it('says nothing with TEXT_CONSENT off', () => {
    expect(textChecks({ TEXT_CONSENT: 'off' })).toEqual([]);
  });

  it('fails where the server would refuse to start: TEXT_CONSENT_DIR unset, not absolute, or TEXT_CONSENT unknown, with the settings\' own message', () => {
    for (const env of [{ TEXT_CONSENT: 'required' }, { TEXT_CONSENT: 'record', TEXT_CONSENT_DIR: 'consent' }, { TEXT_CONSENT: 'yes' }]) {
      const out = textChecks(env);
      expect(out).toEqual([{ id: 'texts', status: 'fail', message: expect.stringMatching(/^TEXT_CONSENT.*: the server will not start$/), fix: expect.stringContaining('TEXT_CONSENT') }]);
    }
    expect(textChecks({ TEXT_CONSENT: 'required' })[0]!.message).toContain('TEXT_CONSENT_DIR is unset');
    expect(textChecks({ TEXT_CONSENT: 'record', TEXT_CONSENT_DIR: 'consent' })[0]!.message).toContain('not an absolute path');
  });

  it('fails a folder that cannot be written, and is ok with one that can', () => {
    const dir = tempDir();
    expect(textChecks({ TEXT_CONSENT: 'required', TEXT_CONSENT_DIR: join(dir, 'consent') })).toEqual([{ id: 'texts', status: 'ok', message: `consent to texts: TEXT_CONSENT required, its records in ${join(dir, 'consent')}` }]);
    chmodSync(dir, 0o500);
    try {
      expect(textChecks({ TEXT_CONSENT: 'required', TEXT_CONSENT_DIR: join(dir, 'consent') })).toEqual([{ id: 'texts', status: 'fail', message: `TEXT_CONSENT_DIR ${join(dir, 'consent')} cannot be written: no consent can be kept, and a STOP is held in memory only`, fix: 'make it writable by the user the server runs as, or point TEXT_CONSENT_DIR elsewhere' }]);
    } finally {
      chmodSync(dir, 0o700);
    }
  });

  it('warns that the consent store is one server\'s where SESSION_STORE is a database several servers share', () => {
    const dir = tempDir();
    const out = textChecks({ TEXT_CONSENT: 'record', TEXT_CONSENT_DIR: dir, SESSION_STORE: 'postgres://line:secret@db.example.com/line' });
    expect(out.map((r) => r.status)).toEqual(['ok', 'warn']);
    expect(out[1]).toMatchObject({ message: expect.stringContaining('one server'), fix: expect.stringContaining('14.14') });
    expect(JSON.stringify(out)).not.toContain('secret');
    expect(textChecks({ TEXT_CONSENT: 'record', TEXT_CONSENT_DIR: dir, SESSION_STORE: `file:${dir}` }).map((r) => r.status)).toEqual(['ok']);
  });
});

describe('consentRecordChecks (an agent app\'s record_text_consent, texts.consent.record)', () => {
  const agent = (texts: unknown): string => {
    const dir = tempDir();
    writeFileSync(join(dir, 'app.yaml'), JSON.stringify({ id: 'visits', mode: 'agent' }));
    writeFileSync(join(dir, 'agent.yaml'), JSON.stringify(texts === null ? {} : { texts }));
    return dir;
  };
  it('says nothing where agent.yaml does not turn it on, or for a scripted app', () => {
    expect(consentRecordChecks(agent(null), {})).toEqual([]);
    expect(consentRecordChecks(agent({ consent: { record: 'off' } }), {})).toEqual([]);
    const scripted = tempDir();
    writeFileSync(join(scripted, 'app.yaml'), JSON.stringify({ id: 'requests' }));
    expect(consentRecordChecks(scripted, {})).toEqual([]);
  });
  it('warns for a scripted app under TEXT_CONSENT=required: its yes on a call is not yet recorded in the store (final review, 2026-12-07)', () => {
    const scripted = tempDir();
    writeFileSync(join(scripted, 'app.yaml'), JSON.stringify({ id: 'requests' }));
    expect(consentRecordChecks(scripted, { TEXT_CONSENT: 'required', TEXT_CONSENT_DIR: '/tmp/consent' })).toEqual([{ id: 'texts', status: 'warn', message: expect.stringContaining('a scripted app\'s yes to texts on a call is not yet recorded in the consent store'), fix: expect.stringContaining('TEXT_CONSENT=record') }]);
    expect(consentRecordChecks(scripted, { TEXT_CONSENT: 'record', TEXT_CONSENT_DIR: '/tmp/consent' })).toEqual([]);
  });
  it('warns where TEXT_CONSENT is off, as the action is then not offered; ok with a store', () => {
    expect(consentRecordChecks(agent({ consent: { record: 'on' } }), {})).toEqual([{ id: 'texts', status: 'warn', message: expect.stringContaining('record_text_consent is not offered'), fix: 'set TEXT_CONSENT=record (or required) and TEXT_CONSENT_DIR' }]);
    expect(consentRecordChecks(agent({ consent: { record: 'on' } }), { TEXT_CONSENT: 'required', TEXT_CONSENT_DIR: '/tmp/consent' }).map((r) => r.status)).toEqual(['ok']);
  });
});

describe('optInChecks (the opt-in page, texts.optIn)', () => {
  const OPT_IN = {
    business: 'Example Requests', purpose: 'Texts about your requests.',
    wording: 'I agree to receive texts from Example Requests. Msg & data rates may apply. Reply HELP for help, STOP to opt out.',
    confirmation: 'Example Requests: you are signed up. Msg & data rates may apply. Reply HELP for help, STOP to opt out.',
    terms: 'https://www.example.com/terms', privacy: 'https://www.example.com/privacy', help: 'Msg & data rates may apply. Reply HELP for help, STOP to opt out. Consent is not a condition of purchase.', version: '1',
  };
  const scripted = (texts: unknown = { optIn: OPT_IN }): string => {
    const dir = tempDir();
    writeFileSync(join(dir, 'app.yaml'), JSON.stringify({ id: 'requests', ...(texts === null ? {} : { texts }) }));
    return dir;
  };
  const ready = { PUBLIC_HOST: 'line.example.com', TEXT_FROM: '+15555550100', TWILIO_ACCOUNT_SID: `AC${'0'.repeat(32)}`, TWILIO_AUTH_TOKEN: 'x', TEXT_CONSENT: 'record', TEXT_CONSENT_DIR: '/tmp/consent', TURNSTILE_SITE_KEY: 's', TURNSTILE_SECRET_KEY: 'k' };

  it('says nothing for an app with no page', () => {
    expect(optInChecks(scripted(null), ready)).toEqual([]);
  });

  it('a page that can take sign-ups is ok, read from app.yaml or an agent app\'s agent.yaml', () => {
    expect(optInChecks(scripted(), ready)).toEqual([{ id: 'texts', status: 'ok', message: expect.stringMatching(/^the opt-in page \/requests\/texts takes sign-ups/) }]);
    const agent = tempDir();
    writeFileSync(join(agent, 'app.yaml'), JSON.stringify({ id: 'visits', mode: 'agent' }));
    writeFileSync(join(agent, 'agent.yaml'), JSON.stringify({ texts: { optIn: OPT_IN } }));
    expect(optInChecks(agent, ready).map((r) => r.status)).toEqual(['ok']);
  });

  it('fails where it takes no sign-up: no consent store, no sender, no Turnstile keys', () => {
    expect(optInChecks(scripted(), { ...ready, TEXT_CONSENT: 'off' })[0]).toMatchObject({ status: 'fail', message: expect.stringContaining('TEXT_CONSENT is off'), fix: expect.stringContaining('TEXT_CONSENT=record') });
    expect(optInChecks(scripted(), { ...ready, TEXT_FROM: '' })[0]).toMatchObject({ status: 'fail', message: expect.stringContaining('TEXT_FROM is unset') });
    expect(optInChecks(scripted(), { ...ready, TURNSTILE_SECRET_KEY: '' })[0]).toMatchObject({ status: 'fail', message: expect.stringContaining('TURNSTILE_SITE_KEY and TURNSTILE_SECRET_KEY') });
  });

  it('where TEXT_CONSENT\'s settings are refused, says so, never that TEXT_CONSENT is off (final review, 2026-12-07)', () => {
    const out = optInChecks(scripted(), { ...ready, TEXT_CONSENT_DIR: 'consent' });
    expect(out[0]).toMatchObject({ status: 'fail', message: expect.stringContaining('TEXT_CONSENT\'s settings are refused') });
    expect(JSON.stringify(out)).not.toContain('TEXT_CONSENT is off');
  });

  it('warns of Turnstile off and of an address that is not the business\'s own, and fails a setting it refuses', () => {
    expect(optInChecks(scripted(), { ...ready, TEXT_OPTIN_TURNSTILE: 'off', TURNSTILE_SITE_KEY: '', TURNSTILE_SECRET_KEY: '' }).map((r) => r.status)).toEqual(['ok', 'warn']);
    expect(optInChecks(scripted(), { ...ready, PUBLIC_HOST: 'quick' }).map((r) => r.status)).toEqual(['ok', 'warn']);
    expect(optInChecks(scripted(), { ...ready, TEXT_OPTIN_LIMIT_PER_DAY: '0' })).toEqual([{ id: 'texts', status: 'fail', message: expect.stringContaining('TEXT_OPTIN_LIMIT_PER_DAY'), fix: 'fix the setting in the settings file' }]);
  });

  it('TEXT_OPTIN_ALERT_TO: a number in E.164 is said by its last four; anything else fails, as the server refuses it (decided 2026-12-07)', () => {
    expect(optInChecks(scripted(), { ...ready, TEXT_OPTIN_ALERT_TO: '+15555550190' })[0]).toMatchObject({ status: 'ok', message: expect.stringContaining('the day\'s limit reached is texted to ...0190') });
    expect(optInChecks(scripted(), { ...ready, TEXT_OPTIN_ALERT_TO: '555-0190' })).toEqual([{ id: 'texts', status: 'fail', message: expect.stringContaining('TEXT_OPTIN_ALERT_TO is not a phone number in E.164 form'), fix: 'fix the setting in the settings file' }]);
    expect(optInChecks(scripted(), ready)[0]!.message).not.toContain('day\'s limit reached');
  });
});
