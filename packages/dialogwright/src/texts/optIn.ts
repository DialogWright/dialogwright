import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { isIP } from 'node:net';
import { E164 } from '../core/numberLocales';
import { formFromOwnPage } from '../server/localOnly';
import type { AppRoute } from '../server/appRoutes';
import { consentNumber, type ConsentRecord, type ConsentStore } from './consent';
import { optInTakes, type TextsOptIn } from './optInSchema';
import { TURNSTILE_ACTION, TURNSTILE_SCRIPT_URL, type TurnstileVerify } from './turnstile';
import type { Texts } from './types';

/**
 * The opt-in page (decided 2026-12-07; docs/designs/2026-12-07-text-consent.md, "The opt-in page"): a public
 * page, `/<app id>/texts`, on any app whose app.yaml (a scripted app) or agent.yaml (an agent app) gives
 * `texts.optIn`, where a person gives a number and ticks a box to be texted. It is what a carrier's 10DLC
 * review asks to see: the number field, the consent wording with STOP and the rates notice, and links to the
 * business's terms and privacy pages, all the app's own words, said word for word.
 *
 * A submit is taken only once each check passes, in this order: the form's own token (a signed hidden
 * field, the page's only state: no cookie) and its Origin (formFromOwnPage, the check every form of the
 * engine's makes); the box ticked and a phone number the app takes (texts.optIn.numbers: US and Canadian by
 * default); Cloudflare Turnstile's token (TEXT_OPTIN_TURNSTILE, on by default), shown on the server's own
 * hostname with this page's action; the limits (TEXT_OPTIN_LIMIT_PER_HOUR from one address, TEXT_OPTIN_LIMIT_PER_DAY in
 * all); a number whose latest record is not a STOP (a refusal for a STOP counted toward the limits, as a sign-up is). Then the consent is kept in the app's consent store (TEXT_CONSENT's) and the confirmation is texted
 * through the app's own sender, in that order, so under TEXT_CONSENT=required the sender finds the consent
 * it holds the text to. A form sent twice is taken once.
 *
 * The page asks for a number and consent only: it books, sends and opens nothing else.
 */

/** Where the page is, below the app's base (`/<app id>`). */
export const OPT_IN_PATH = '/texts';

export { textsOptInSchema, type TextsOptIn } from './optInSchema';

/** The page's settings (each per app, and under a host may be an app's own). */
export interface OptInSettings {
  /** TEXT_OPTIN_TURNSTILE: whether a submit needs Cloudflare Turnstile's token (default on). */
  readonly turnstile: boolean;
  /** TURNSTILE_SITE_KEY: the widget's site key, shown in the page; null where unset. */
  readonly siteKey: string | null;
  /** TURNSTILE_SECRET_KEY: the key a token is checked with; null where unset. */
  readonly secretKey: string | null;
  /** TEXT_OPTIN_LIMIT_PER_HOUR: consents taken from one address in an hour (default 5). */
  readonly perHour: number;
  /** TEXT_OPTIN_LIMIT_PER_DAY: consents taken in all in 24 hours (default 50). */
  readonly perDay: number;
  /**
   * TEXT_OPTIN_ALERT_TO (decided 2026-12-07): the number (E.164) texted once in a 24-hour window, through the app's own
   * sender, when the page first refuses a sign-up for TEXT_OPTIN_LIMIT_PER_DAY; absent where unset (no alert, as before).
   */
  readonly alertTo?: string;
}

/** The limits' defaults. */
export const OPT_IN_LIMITS = { perHour: 5, perDay: 50 } as const;

type Env = Readonly<Record<string, string | undefined>>;

function count(env: Env, name: string, fallback: number, max: number): number {
  const raw = env[name]?.trim() ?? '';
  if (raw === '') return fallback;
  if (!/^\d+$/.test(raw) || Number(raw) < 1 || Number(raw) > max) throw new Error(`${name} is not a whole number from 1 to ${max}: write how many consents the opt-in page takes (default ${fallback})`);
  return Number(raw);
}

/** The page's settings from `env`; throws, naming the setting, on one the server would refuse. */
export function optInSettings(env: Env): OptInSettings {
  const raw = (env.TEXT_OPTIN_TURNSTILE?.trim() ?? '').toLowerCase();
  if (raw !== '' && raw !== 'on' && raw !== 'off') throw new Error('TEXT_OPTIN_TURNSTILE is on or off: write whether the opt-in page needs Cloudflare Turnstile\'s check (on, the default; off only for a test or a page with no public address)');
  const key = (name: string): string | null => {
    const v = env[name]?.trim() ?? '';
    return v === '' ? null : v;
  };
  const alertTo = key('TEXT_OPTIN_ALERT_TO');
  if (alertTo !== null && !E164.test(alertTo)) throw new Error('TEXT_OPTIN_ALERT_TO is not a phone number in E.164 form ("+15555550190"): write the business\'s own phone, texted when the opt-in page reaches its day\'s limit, as + and its country code and digits, or unset it for no alert');
  return {
    turnstile: raw !== 'off',
    siteKey: key('TURNSTILE_SITE_KEY'),
    secretKey: key('TURNSTILE_SECRET_KEY'),
    perHour: count(env, 'TEXT_OPTIN_LIMIT_PER_HOUR', OPT_IN_LIMITS.perHour, 1000),
    perDay: count(env, 'TEXT_OPTIN_LIMIT_PER_DAY', OPT_IN_LIMITS.perDay, 100000),
    ...(alertTo !== null ? { alertTo } : {}),
  };
}

/**
 * Why the page takes no consent, or null where it can: no consent store (TEXT_CONSENT off), no sender
 * (TEXT_FROM unset), or Turnstile on with its keys unset. `page` is said on the page, in plain words;
 * `setting` names the setting and its fix, for the server's start and `pnpm diagnose`.
 */
export function optInClosed(o: { store: boolean; texts: boolean; settings: OptInSettings }): { page: string; setting: string; fix: string } | null {
  if (!o.store) return { page: 'this line does not keep a record of consent yet', setting: 'TEXT_CONSENT is off, so there is no consent store to keep a sign-up in', fix: 'set TEXT_CONSENT=record (or required) and TEXT_CONSENT_DIR' };
  if (!o.texts) return { page: 'this line cannot send texts yet', setting: 'TEXT_FROM is unset, so there is no sender for the confirmation text', fix: 'set TEXT_FROM and its carrier\'s credentials (13.17)' };
  if (o.settings.turnstile && (o.settings.siteKey === null || o.settings.secretKey === null)) {
    return { page: 'its check that a person is signing up is not set up yet', setting: 'TURNSTILE_SITE_KEY and TURNSTILE_SECRET_KEY are not both set, and the page needs Cloudflare Turnstile to take a sign-up', fix: 'set both (Cloudflare dashboard, Turnstile, the widget for this page\'s hostname), or TEXT_OPTIN_TURNSTILE=off for a test' };
  }
  return null;
}

const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

/** A header's one value (a repeated header's first). */
function oneHeader(req: IncomingMessage, name: string): string | undefined {
  const v = req.headers[name];
  return Array.isArray(v) ? v[0] : v;
}

/**
 * The address a request came from, for the limits and Turnstile: the socket's, unless the socket is this
 * machine's own (the tunnel's agent, cloudflared or ngrok, connects from 127.0.0.1), when it is the address
 * the tunnel names: Cloudflare's CF-Connecting-IP (its edge sets it and overwrites one a client sent), else
 * the last address of X-Forwarded-For (the one the tunnel itself added: the first is whatever the client
 * wrote). A header from anywhere else is never read, as anyone can write one. A value that is not an
 * address is passed over. Behind a tunnel that passes a client's own CF-Connecting-IP through (not
 * Cloudflare's), a client can name another address each time: the day's limit and Turnstile still hold.
 */
export function clientAddress(req: IncomingMessage): string | null {
  const socket = req.socket.remoteAddress ?? null;
  if (socket === null || !LOOPBACK.has(socket)) return socket;
  const cf = oneHeader(req, 'cf-connecting-ip')?.trim() ?? '';
  if (isIP(cf) !== 0) return cf;
  const forwarded = (oneHeader(req, 'x-forwarded-for') ?? '').split(',').map((a) => a.trim()).filter((a) => a !== '');
  const last = forwarded.at(-1) ?? '';
  return isIP(last) !== 0 ? last : socket;
}

/** How long a page's form token is good for. */
const TOKEN_TTL_MS = 2 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
/** The most a form's body may be (a Turnstile token is up to 2048 characters). */
const FORM_MAX = 8192;
/** The most of a browser's name kept in a consent's evidence. */
const USER_AGENT_KEPT = 120;

const HTML_ESCAPES: Readonly<Record<string, string>> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = (s: string): string => s.replace(/[&<>"']/g, (ch) => HTML_ESCAPES[ch]!);
const HEX = /^#[0-9a-fA-F]{6}$/;

/** What the page is built with. */
export interface OptInRouteDeps {
  appId: string;
  /** Where the app's pages are mounted (`/<app id>`), for the form's action. */
  base: string;
  optIn: TextsOptIn;
  settings: OptInSettings;
  /** The app's consent store; null where TEXT_CONSENT is off (the page then takes no consent). */
  store: ConsentStore | null;
  /** The app's sender, each text recorded in its audit; null where TEXT_FROM is unset (the page then takes no consent). */
  texts: Texts | null;
  /** Told each consent kept, before its confirmation is sent: the server writes its `consent` audit row. */
  recorded?: (r: ConsentRecord) => Promise<void> | void;
  now: () => number;
  log: (line: string) => void;
  /** The server's public name (PUBLIC_HOST), for the Origin check. */
  publicHost: string;
  /** Turnstile's check of a token (verifyTurnstile, with the server's fetch); a test gives its own. */
  verify: TurnstileVerify;
  /** The page's language (the app's default locale). */
  lang?: string;
  /** The brand's accent colour (app.yaml's brand.colors.accent), a hex code. */
  accent?: string;
  /** The form tokens' key; a new one each start by default (a page drawn before a restart is refreshed to send). */
  key?: Buffer;
  /** The salt the address is hashed with; a new one each start by default, held in memory only. */
  salt?: Buffer;
}

/** An answer to a request: its status and its page. */
interface Answer {
  readonly status: number;
  readonly html: string;
}

/**
 * The page's route, `/texts` below the app's base (GET and HEAD draw the page, POST takes a submit; anything
 * below it is not the route's), and the warnings the server says as it starts: why it takes no consent, and
 * Turnstile off.
 */
export function optInRoute(deps: OptInRouteDeps): { route: AppRoute; warnings: string[] } {
  const { optIn, settings } = deps;
  const key = deps.key ?? randomBytes(32);
  const salt = deps.salt ?? randomBytes(32);
  const closed = optInClosed({ store: deps.store !== null, texts: deps.texts !== null, settings });
  const turnstile = settings.turnstile && settings.siteKey !== null && settings.secretKey !== null;
  const where = `${deps.base}${OPT_IN_PATH}`;
  // The server's own hostname (PUBLIC_HOST, any port taken off), which Turnstile's answer must name.
  const ownHost = deps.publicHost.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/:\d+$/, '');
  const warnings: string[] = [];
  if (closed !== null) warnings.push(`texts opt-in page ${where}: takes no sign-up: ${closed.setting}; ${closed.fix}`);
  if (!settings.turnstile) warnings.push(`texts opt-in page ${where}: TEXT_OPTIN_TURNSTILE=off: a sign-up is taken with no check that a person sent it; only for a test or a page with no public address`);

  // The consents taken, by when and the address's hash, for the limits (in memory: a restart counts again).
  const taken: { at: number; ipHash: string }[] = [];
  // When TEXT_OPTIN_ALERT_TO was last texted that the day's limit was reached: once in a 24-hour window (decided 2026-12-07).
  let alertedAt: number | null = null;
  /**
   * The day's limit reached: TEXT_OPTIN_ALERT_TO texted once in the window through the app's own sender (so it is recorded),
   * in fixed words. Not awaited: the page's refusal never waits on it, and one that fails is logged, never tried again in the window.
   */
  const alertDayLimit = (now: number): void => {
    const to = settings.alertTo;
    if (to === undefined || deps.texts === null || (alertedAt !== null && now - alertedAt < DAY_MS)) return;
    alertedAt = now;
    const body = `${optIn.business}: the opt-in page reached its limit of ${settings.perDay} sign-up${settings.perDay === 1 ? '' : 's'} in 24 hours and is refusing further sign-ups for now. If this was not expected, look at the server's log.`;
    const said = (outcome: string): void => deps.log(`texts opt-in page: the day's limit alert to ...${to.slice(-4)} (TEXT_OPTIN_ALERT_TO) ${outcome}`);
    void Promise.resolve()
      .then(() => deps.texts!.send({ to, body, key: `optin-alert-${deps.appId}-${now}` }))
      .then((r) => said(['failed', 'limited', 'no-consent', 'refused'].includes(r.status) ? `not sent (${r.status})` : 'sent'))
      .catch((err: unknown) => said(`not sent (${err instanceof Error ? err.message : String(err)})`));
  };
  // Each form token taken, with its answer: a form sent again (twice in a row, or from the back button) is answered as the first was.
  const used = new Map<string, { at: number; answer: Promise<Answer> }>();
  const forget = (now: number): void => {
    while (taken.length > 0 && taken[0]!.at <= now - DAY_MS) taken.shift();
    for (const [t, u] of used) if (u.at <= now - TOKEN_TTL_MS) used.delete(t);
  };

  // A form token: when its page was drawn, a nonce of its own (so two pages drawn in one millisecond are two forms) and an HMAC of both under the server's key.
  const mac = (issued: string, nonce: string): string => createHmac('sha256', key).update(`optin ${deps.appId} ${issued} ${nonce}`).digest('base64url');
  const tokenFor = (issued: number): string => {
    const t = issued.toString(36);
    const nonce = randomBytes(9).toString('base64url');
    return `${t}.${nonce}.${mac(t, nonce)}`;
  };
  const tokenGood = (token: string, now: number): boolean => {
    const [t = '', nonce = '', got = '', ...rest] = token.split('.');
    if (rest.length > 0 || !/^[0-9a-z]{1,12}$/.test(t) || !/^[A-Za-z0-9_-]{12}$/.test(nonce)) return false;
    const issued = Number.parseInt(t, 36);
    if (now - issued > TOKEN_TTL_MS || issued > now + 60_000) return false;
    const want = Buffer.from(mac(t, nonce));
    const given = Buffer.from(got);
    return given.length === want.length && timingSafeEqual(given, want);
  };

  const page = (o: { error?: string; number?: string } = {}): string => formHtml({
    optIn, action: where, token: tokenFor(deps.now()), siteKey: turnstile ? settings.siteKey : null, lang: deps.lang ?? 'en', accent: deps.accent,
    notice: closed === null ? null : `Sign-ups are not open on this page yet: ${closed.page}.`, ...o,
  });

  const refuse = (status: number, error: string, number = ''): Answer => ({ status, html: page({ error, number }) });

  /** A submit past its token and Origin: the box, the number, Turnstile, the limits; then the consent kept and the confirmation sent. */
  async function take(req: IncomingMessage, form: URLSearchParams): Promise<Answer> {
    const typed = typedNumber(form);
    if (form.get('consent') !== 'yes') return refuse(400, 'Tick the box to agree to receive texts.', typed);
    const number = consentNumber(typed);
    if (number === null) return refuse(400, 'Enter a mobile number, with its area code.', typed);
    // Only the numbers the app takes (texts.optIn.numbers, US and Canadian by default): another country's, or a
    // +1 code of the Caribbean, Bermuda or a non-geographic service, invites SMS pumping.
    if (!optInTakes(number, optIn.numbers)) return refuse(400, 'This page takes US and Canadian mobile numbers only.', typed);
    const address = clientAddress(req);
    if (settings.turnstile) {
      const response = form.get('cf-turnstile-response') ?? '';
      if (response === '') return refuse(403, 'The check that a person is signing up did not finish. Wait for it, then send the form again.', typed);
      const verdict = await deps.verify(settings.secretKey!, response, address);
      // Passed, on this page: the widget shown on the server's own hostname, naming this page's action (a token a widget elsewhere made is not this page's).
      const why = !verdict.ok ? verdict.codes.join(', ') || 'no code' : verdict.hostname?.toLowerCase() !== ownHost ? `hostname ${verdict.hostname ?? 'none'}, not ${ownHost}` : verdict.action !== TURNSTILE_ACTION ? `action ${verdict.action ?? 'none'}, not ${TURNSTILE_ACTION}` : null;
      if (why !== null) {
        deps.log(`texts opt-in page: Turnstile refused a sign-up (${why})`);
        return refuse(403, 'The check that a person is signing up did not pass. Send the form again.', typed);
      }
    }
    const now = deps.now();
    forget(now);
    const ipHash = createHash('sha256').update(salt).update(address ?? 'unknown').digest('hex');
    if (taken.filter((t) => t.ipHash === ipHash && t.at > now - HOUR_MS).length >= settings.perHour) {
      deps.log(`texts opt-in page: a sign-up refused: ${settings.perHour} from one address in an hour (TEXT_OPTIN_LIMIT_PER_HOUR)`);
      return refuse(429, 'Too many sign-ups have come from here in the last hour. Try again later.', typed);
    }
    if (taken.length >= settings.perDay) {
      deps.log(`texts opt-in page: a sign-up refused: ${settings.perDay} in 24 hours (TEXT_OPTIN_LIMIT_PER_DAY)`);
      alertDayLimit(now);
      return refuse(429, 'This page is taking no more sign-ups today. Try again tomorrow.', typed);
    }
    // A number whose latest record is a STOP is signed up again only by its own START, texted from the phone: never by this page.
    // Asked after the limits, and the refusal counted as a sign-up is, so the page tells no one for free which numbers texted STOP (final review, 2026-12-07).
    let latest: ConsentRecord | null;
    try {
      latest = deps.store!.latest(deps.appId, number);
    } catch (err) {
      deps.log(`texts opt-in page: the consent store could not be read for ...${number.slice(-4)} (${err instanceof Error ? err.message : 'error'}): nothing kept, nothing texted`);
      return refuse(500, 'Your sign-up could not be recorded just now. Try again later.', typed);
    }
    if (latest?.status === 'revoked') {
      taken.push({ at: now, ipHash });
      deps.log(`texts opt-in page: a sign-up for ...${number.slice(-4)} refused: its latest record is a STOP (${latest.id})`);
      return refuse(409, `Texts to this phone were stopped. To receive them again, reply START to a text from ${optIn.business}.`, typed);
    }
    let record: ConsentRecord;
    try {
      record = deps.store!.append({
        app: deps.appId, number, status: 'granted', source: 'web', asked: optIn.wording, answered: `box ticked (page version ${optIn.version})`,
        evidence: { version: optIn.version, ipHash, userAgent: (oneHeader(req, 'user-agent') ?? '').slice(0, USER_AGENT_KEPT), turnstile: settings.turnstile },
      }, now);
    } catch (err) {
      deps.log(`texts opt-in page: a sign-up for ...${number.slice(-4)} could not be kept (${err instanceof Error ? err.message : 'error'}): nothing texted`);
      return refuse(500, 'Your sign-up could not be recorded just now. Try again later.', typed);
    }
    taken.push({ at: now, ipHash });
    try {
      await deps.recorded?.(record);
    } catch (err) {
      deps.log(`texts opt-in page: the audit row of consent ${record.id} failed: ${err instanceof Error ? err.message : String(err)}`);
    }
    // Sent only once the consent is kept, so the rule at the sender (TEXT_CONSENT=required) finds it; its key is the record's id, so it is sent once.
    // A send that throws (its audit row not written, say) leaves the consent kept: the page says the text did not go.
    let status: string;
    try {
      status = (await deps.texts!.send({ to: number, body: optIn.confirmation, key: record.id })).status;
    } catch (err) {
      status = `error: ${err instanceof Error ? err.message : String(err)}`;
    }
    const sent = !['failed', 'limited', 'no-consent', 'refused'].includes(status) && !status.startsWith('error');
    deps.log(`texts opt-in page: consent ${record.id} kept for ...${number.slice(-4)}; the confirmation ${sent ? 'sent' : `not sent (${status})`}`);
    return { status: 200, html: doneHtml({ optIn, last4: number.slice(-4), sent, lang: deps.lang ?? 'en', accent: deps.accent }) };
  }

  const route: AppRoute = {
    label: 'texts opt-in page',
    path: OPT_IN_PATH,
    localOnly: false,
    async handle(req: IncomingMessage, res: ServerResponse, path: string): Promise<boolean> {
      if (path !== OPT_IN_PATH && path !== `${OPT_IN_PATH}/`) return false;
      const send = (a: Answer, head = false): true => {
        const nonce = randomBytes(16).toString('base64');
        const html = a.html.replaceAll(NONCE, nonce);
        res.writeHead(a.status, { 'content-type': 'text/html; charset=utf-8', 'content-length': Buffer.byteLength(html), ...pageHeaders(nonce, turnstile) });
        res.end(head ? undefined : html);
        return true;
      };
      if (req.method === 'GET' || req.method === 'HEAD') return send({ status: 200, html: page() }, req.method === 'HEAD');
      if (req.method !== 'POST') {
        res.writeHead(405, { allow: 'GET, HEAD, POST', 'content-type': 'text/plain; charset=utf-8' }).end('method not allowed\n');
        return true;
      }
      if (!(oneHeader(req, 'content-type') ?? '').toLowerCase().startsWith('application/x-www-form-urlencoded')) {
        res.writeHead(415, { 'content-type': 'text/plain; charset=utf-8' }).end('a form is sent as application/x-www-form-urlencoded\n');
        return true;
      }
      if (closed !== null) return send({ status: 503, html: page() });
      // A second layer behind the token: the browser's own word that the form came from this server's page.
      if (!formFromOwnPage(req, deps.publicHost)) return send(refuse(403, 'This form did not come from this page. Open the page again and send it from there.'));
      const form = await readForm(req);
      if (form === null) return send(refuse(413, 'The form was too long.'));
      const token = form.get('token') ?? '';
      const now = deps.now();
      forget(now);
      if (!tokenGood(token, now)) return send(refuse(403, 'This form is out of date. It has been drawn again: send it once more.', typedNumber(form)));
      const before = used.get(token);
      if (before !== undefined) return send(await before.answer);
      const answer = take(req, form);
      used.set(token, { at: now, answer });
      let a: Answer;
      try {
        a = await answer;
      } catch (err) {
        // Nothing should throw here; were it to, the token is let go (never left to answer every repeat with the throw) and the person told.
        used.delete(token);
        deps.log(`texts opt-in page: a sign-up failed: ${err instanceof Error ? err.message : String(err)}`);
        return send(refuse(500, 'Your sign-up could not be recorded just now. Try again later.', typedNumber(form)));
      }
      // A form refused may be sent again with its token (corrected, after the back button); one taken is answered as it was.
      if (a.status !== 200) used.delete(token);
      return send(a);
    },
    sweep: () => forget(deps.now()),
  };
  return { route, warnings };
}

/** The number as typed, to draw again in a form refused: its first 40 characters, no control character. */
const typedNumber = (form: URLSearchParams): string => (form.get('number') ?? '').replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 40);

/** A form's body, at most FORM_MAX bytes; null where it is longer. */
async function readForm(req: IncomingMessage): Promise<URLSearchParams | null> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > FORM_MAX) return null;
    chunks.push(chunk as Buffer);
  }
  return new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
}

/** The place in a page its style's nonce goes, filled as it is sent. */
const NONCE = '\u0000nonce\u0000';

/**
 * The page's headers: no caching, no framing (a box ticked in a frame another site draws is no consent), its
 * style by the nonce, a form posted to this server alone, and Turnstile's script and frame from Cloudflare
 * where the page uses it (on this page only).
 */
function pageHeaders(nonce: string, turnstile: boolean): Record<string, string> {
  const cloudflare = 'https://challenges.cloudflare.com';
  const csp = [
    "default-src 'none'",
    ...(turnstile ? [`script-src ${cloudflare}`, `frame-src ${cloudflare}`] : []),
    `style-src 'nonce-${nonce}'`,
    "img-src 'self'",
    "form-action 'self'",
    "base-uri 'none'",
    "frame-ancestors 'none'",
  ].join('; ');
  return { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'same-origin', 'x-frame-options': 'DENY', 'content-security-policy': csp };
}

/** The page's look: plain, readable at a phone's width, the visitor's light or dark scheme, the brand's accent where it gives one. */
function style(accent: string | undefined): string {
  const own = accent !== undefined && HEX.test(accent) ? `:root { --accent: ${accent}; }` : '';
  return `<style nonce="${NONCE}">
  :root { --accent: #2f5bd3; --page-bg: #f5f6f8; --page-fg: #1d1d1f; color-scheme: light dark; }
  @media (prefers-color-scheme: dark) { :root { --page-bg: #111317; --page-fg: #eef0f3; } }
  ${own}
  * { box-sizing: border-box; }
  body { margin: 0; background: var(--page-bg); color: var(--page-fg); font: 17px/1.5 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; }
  main { max-width: 560px; margin: 0 auto; padding: clamp(24px, 6vw, 48px) 16px 40px; }
  h1 { margin: 0 0 8px; font-size: clamp(1.6rem, 6vw, 2.2rem); }
  .purpose { margin: 0 0 24px; }
  .field { display: block; font-weight: 600; margin-bottom: 6px; }
  input[type="tel"] { width: 100%; font: inherit; padding: 10px 12px; border-radius: 8px; border: 1px solid color-mix(in srgb, var(--page-fg) 35%, transparent); background: transparent; color: var(--page-fg); }
  .agree { display: flex; gap: 10px; align-items: flex-start; margin: 20px 0; }
  .agree input { width: 22px; height: 22px; margin: 2px 0 0; flex: none; accent-color: var(--accent); }
  .cf-turnstile { margin: 0 0 16px; }
  button { font: inherit; font-weight: 600; padding: 11px 20px; border-radius: 999px; border: none; background: var(--accent); color: #fff; cursor: pointer; }
  button:focus-visible, input:focus-visible, a:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  .help { margin: 20px 0 8px; font-size: .92rem; color: color-mix(in srgb, var(--page-fg) 75%, var(--page-bg)); }
  .links { font-size: .92rem; }
  .links a { color: var(--page-fg); margin-right: 16px; }
  .notice, .error { padding: 10px 12px; border-radius: 8px; margin: 0 0 20px; border: 1px solid color-mix(in srgb, var(--page-fg) 30%, transparent); }
  .error { border-color: #c0392b; }
</style>`;
}

/** The parts every page of the opt-in shares: its head, and the links to the business's terms and privacy pages. */
function frame(o: { optIn: TextsOptIn; lang: string; accent: string | undefined; body: string }): string {
  return `<!doctype html>
<html lang="${esc(o.lang)}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(o.optIn.business)}</title>
${style(o.accent)}
</head>
<body>
<main>
<h1>${esc(o.optIn.business)}</h1>
${o.body}
<p class="links"><a href="${esc(o.optIn.terms)}">Terms</a><a href="${esc(o.optIn.privacy)}">Privacy policy</a></p>
</main>
</body>
</html>
`;
}

/** The form: the number, the unticked box with the consent wording, Turnstile's widget where it is on, the button, the disclosures under it. */
function formHtml(o: { optIn: TextsOptIn; action: string; token: string; siteKey: string | null; lang: string; accent: string | undefined; notice: string | null; error?: string; number?: string }): string {
  const notice = o.notice === null ? '' : `<p class="notice" role="status">${esc(o.notice)}</p>`;
  const error = o.error === undefined ? '' : `<p class="error" role="alert">${esc(o.error)}</p>`;
  const widget = o.siteKey === null ? '' : `<div class="cf-turnstile" data-sitekey="${esc(o.siteKey)}" data-action="${TURNSTILE_ACTION}"></div>\n<script src="${TURNSTILE_SCRIPT_URL}" async defer></script>`;
  const body = `<p class="purpose">${esc(o.optIn.purpose)}</p>
${notice}${error}
<form method="post" action="${esc(o.action)}">
<input type="hidden" name="token" value="${esc(o.token)}">
<label class="field" for="number">Mobile number</label>
<input type="tel" id="number" name="number" autocomplete="tel" inputmode="tel" required value="${esc(o.number ?? '')}">
<div class="agree"><input type="checkbox" id="consent" name="consent" value="yes" required><label for="consent">${esc(o.optIn.wording)}</label></div>
${widget}
<button type="submit">Sign up for texts</button>
</form>
<p class="help">${esc(o.optIn.help)}</p>`;
  return frame({ optIn: o.optIn, lang: o.lang, accent: o.accent, body });
}

/** What happens next, once a consent is kept: the number by its last four, and whether the confirmation went. */
function doneHtml(o: { optIn: TextsOptIn; last4: string; sent: boolean; lang: string; accent: string | undefined }): string {
  const said = o.sent
    ? `We have recorded your consent to texts at ...${esc(o.last4)}, and sent it a text to confirm.`
    : `We have recorded your consent to texts at ...${esc(o.last4)}, but the text to confirm it could not be sent just now.`;
  const body = `<p class="purpose" role="status"><strong>You are signed up.</strong> ${said}</p>
<p class="help">${esc(o.optIn.help)}</p>`;
  return frame({ optIn: o.optIn, lang: o.lang, accent: o.accent, body });
}
