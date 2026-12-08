import { z } from 'zod';
import { ENV_REFERENCE } from '../../core/app/envReference';
import { hoursProblems } from '../../core/hours';
import { E164 } from '../../core/numberLocales';
import { checkAlways, identifier, matching, text } from '../../define/schema/common';
import { policyRuleEntry } from '../../define/schema/policy';
import { TWILIO_TTS_PROVIDERS } from '../../channel/voiceProviders';
import { EFFORT_OFF_PROVIDERS, MODEL_EFFORTS } from '../model/types';
import { textsOptInSchema } from '../../texts/optInSchema';
import { RECALL_PLACEHOLDER } from '../recall';

/**
 * agent.yaml: everything about a business the converse runtime (docs/designs/2026-11-11-agent-runtime.md)
 * may use: who it is and how it sounds, what it does and does not do, what it may say about prices, the
 * lines said in fixed words, the model and its limits, where its calendar and accounts come from, and the
 * actions the agent may call (each a lookup or a change, with its parameters, its read-back, its policy
 * rules and how it is recorded). The file is the business's own word. Every action goes through the gate;
 * every change is read back and confirmed first.
 *
 *   business: { name: Example Co, about: Books visits., hours: "Weekdays, 9 to 5." }
 *   actions:
 *     book:
 *       about: Book a visit into a window.
 *       kind: change
 *       params:
 *         day: { type: date, about: The day of the visit. }
 *       readBack: { en: "A visit on {day}. Is that right?" }
 */

/** The languages a business words its lines in. */
export const LANGS = ['en'] as const;
export type Lang = (typeof LANGS)[number];

const worded = (what: string) =>
  z.strictObject({ en: text().describe(`${what}, in English.`) }).describe(`${what}, per language.`);

/**
 * A line the runtime says word for word: per language, with an optional wording of its own for the web chat
 * (`chat`), where the call's words would not fit ("Thanks for messaging" for "Thanks for calling").
 */
const said = (what: string) =>
  z
    .strictObject({
      en: text().describe(`${what}, in English.`),
      chat: z
        .strictObject({ en: text().describe(`${what} in the web chat, in English.`) })
        .optional()
        .describe(`${what} in the web chat, per language, where it is worded differently from the call (for example "Thanks for messaging" for "Thanks for calling"). Absent: the chat says the same words as the call.`),
    })
    .describe(`${what}, per language.`);

/** A line's words on a channel: its chat wording in the web chat where it has one, and otherwise its own. */
export function lineOn(line: { en: string; chat?: { en: string } | undefined }, channel: 'chat' | 'voice'): string {
  return channel === 'chat' && line.chat !== undefined ? line.chat.en : line.en;
}

/** The openers a persona may ask for (persona.opener). */
export const OPENERS = ['acknowledge'] as const;
export type Opener = (typeof OPENERS)[number];

/**
 * What the check after speaking (docs/designs/2026-11-11-claims-check.md) does with a reply it reads:
 * correct (read every reply, have the model put right what is wrong, record gaps), record (read and record
 * only) or off.
 */
export const CLAIM_MODES = ['correct', 'record', 'off'] as const;
export type ClaimMode = (typeof CLAIM_MODES)[number];
/**
 * The check's defaults: off (the maintainer's decision, 2026-11-12: measured on 695 labelled replies, no
 * question set told the real wrong replies from the right ones better than chance; the design's "Measured on
 * its own"), with both bars at 0.7 for an app that turns it on.
 */
export const CLAIM_CHECK_DEFAULTS = { mode: 'off', correctAt: 0.7, gapAt: 0.7 } as const satisfies { mode: ClaimMode; correctAt: number; gapAt: number };

/** A probability a reading is held to: over 0, at most 1. */
const bar = (what: string, d: number) => z.number().gt(0).max(1).default(d).describe(`${what} A number over 0 and at most 1. Default: ${d}.`);

/** The runtime's own action, offered to every model: it ends the call, on the model's own goodbye or the closing line. No business action takes its name. */
export const END_CALL = 'end_call';

/**
 * The runtime's own action that puts a call through to a person at agent.yaml's transfer.number: offered on a call only,
 * where the business names a transfer number, and while it is open by default (transfer.whenClosed). No business action
 * takes its name.
 */
export const TRANSFER_CALL = 'transfer_call';

/**
 * The runtime's own lookup in the app's knowledge base (its kb/ folder beside agent.yaml): offered where the folder has a
 * passage a person approved, its one param the caller's question in their words (converse/knowledge.ts). No business
 * action takes its name.
 */
export const LOOK_UP = 'look_up';

/** How the lookup's question is recorded in the trace and the audit, where agent.yaml's `knowledge.audit` does not say: by its length. */
export const LOOK_UP_AUDIT_DEFAULT = 'length';

/**
 * The runtime's own note of a question the business could not answer (decided 2026-11-27): offered on every turn but an
 * unclear one, unless
 * agent.yaml's `gaps.note` is off, its one param the question in general terms (converse/gaps.ts). It records the
 * question for the business to review (kb:gaps), and does nothing else. No business action takes its name.
 */
export const UNANSWERED_QUESTION = 'unanswered_question';

/** How a gap note's question is recorded in the trace and the audit, where agent.yaml's `gaps.audit` does not say: by its length. */
export const UNANSWERED_QUESTION_AUDIT_DEFAULT = 'length';

/**
 * The runtime's own record of the caller's answer about texts (decided 2026-12-07): offered where agent.yaml's
 * `texts.consent.record` is on and the app has a consent store (TEXT_CONSENT), on a turn with the caller's words. It keeps
 * the answer in the consent store with the line's last reply as the caller heard it and their own words (converse/consent.ts).
 * No business action takes its name.
 */
export const RECORD_TEXT_CONSENT = 'record_text_consent';

/** What the line does with a caller who asks for a person while the business is closed (agent.yaml transfer.whenClosed). */
export const TRANSFER_WHEN_CLOSED = ['callback', 'transfer'] as const;

/** The line said before a call is put through where the model writes no words of its own and the business gives no lines.transfer. */
export const TRANSFER_LINE = "One moment, I'll put you through.";

/** The silence wait on a call by default (agent.yaml `silence`): nine seconds, then one re-prompt (the maintainer's decision, 2026-11-26). */
export const SILENCE_DEFAULTS = { afterMs: 9000, reprompts: 1 } as const;

/** How read-backs are said on a call by default (agent.yaml `readBacks`): one the caller spoke over is said again held (the maintainer's decision, 2026-11-26). */
export const READ_BACK_DEFAULTS = { holdAfterCut: true } as const;

/** The one placeholder of a short read-back's frame (readBackChange): where the changed details are said. */
export const CHANGES = 'changes';

/** Param types the runtime checks a value by. */
export const PARAM_TYPES = ['date', 'slot', 'choice', 'number', 'text', 'phone'] as const;
/** The most characters a text param may have where it sets no `max` of its own. */
export const TEXT_MAX = 120;
/** How a param may be recorded (the same words as policy.yaml's audit). */
export const AUDIT_MASKS = ['last4', 'mask', 'length', 'secret', 'keep'] as const;
/** The providers a model is named through. */
export const MODEL_PROVIDERS = ['anthropic', 'inception', 'openrouter', 'meta'] as const;

/** A number written out (E.164) or `env.<NAME>`, a setting that holds it. */
const numberOrEnv = () =>
  matching(
    new RegExp(`(?:${E164.source})|(?:${ENV_REFERENCE.source})`),
    'must be an E.164 number like +15555550142, or env.<NAME>',
    'write env.<NAME> (capitals, digits and underscores) and set the variable to the number in the app\'s settings (.env), or write the number with + and the country code, in quotes ("+15555550142")',
  );

const param = z
  .strictObject({
    type: z.enum(PARAM_TYPES).describe('How the value is checked: date (a real date), slot (one the named lookup returned on this call), choice (one of the options), number, text, phone (a phone number).'),
    about: text().describe('What the value is, in plain words, for the model.'),
    options: z.array(text()).optional().describe('For a choice: the values it may take.'),
    from: identifier().optional().describe('For a slot: the lookup action whose results the value must come from.'),
    optional: z.boolean().optional().describe('The model may leave the value out. Default: the value is required.'),
    max: z.number().int().positive().optional().describe(`For a text: the most characters it may have (it is said in the read-back as it was given). Default: ${TEXT_MAX}.`),
  })
  .describe('One parameter of an action.');

const action = z
  .strictObject({
    about: text().describe('What the action does and when to use it, for the model.'),
    kind: z.enum(['lookup', 'change']).describe('lookup: reads and returns a result. change: does something, and so is read back and confirmed by the caller first.'),
    params: z.record(identifier(), param).default({}).describe('The parameters the call carries, by name.'),
    readBack: worded('The read-back said before a change runs, with each parameter as a {placeholder} named as the parameter, an optional one in a part in square brackets said only when it has a value ("[, {details}]"); required for a change').optional(),
    readBackChange: z
      .strictObject({
        en: z
          .strictObject({
            say: text().describe(`The frame, with {${CHANGES}} once where the changed details are said and no other placeholder (for example "Got it, {${CHANGES}}. Is everything else right?").`),
            and: text().optional().describe('The word that joins the last two phrases ("and"). Absent: every phrase is joined by a comma.'),
            params: z.record(identifier(), text()).describe('A phrase per param the short read-back may say, each with its own param as its one {placeholder} ("your {vehicle}"). A param with no phrase changed is read back in full.'),
          })
          .describe('The short read-back, in English.'),
      })
      .optional()
      .describe('Only on a change: the read-back said after the caller heard the full read-back and turned it down with a correction, saying only the changed details, each in its phrase, joined by commas and the last two by `and`. A call again with the same values, or a change to a param with no phrase or to no value, is read back in full. The yes confirms every value, as on the full read-back.'),
    readBackBrief: worded('Only on a change: the read-back said, on a call, where it is said again held (readBacks.holdAfterCut) after the caller spoke over it before hearing it: a compact version of readBack, with every param readBack says as a {placeholder} (an optional one in a part in square brackets, as there), since the yes to it confirms them all. Absent: the full read-back is said held').optional(),
    then: z.array(identifier()).optional().describe('Actions that run after the confirmed yes with no read-back of their own, each still through the gate. Only on a change.'),
    rules: z.array(policyRuleEntry).optional().describe('The gate\'s rules for this action, in the same shape as policy.yaml\'s.'),
    audit: z.record(identifier(), z.enum(AUDIT_MASKS)).optional().describe('How each param that needs it is recorded: last4, mask, length, secret or keep. Default: mask.'),
  })
  .describe('One action the agent may call.');

const price = z.strictObject({ from: z.number().nonnegative().describe('The low end.'), to: z.number().nonnegative().describe('The high end.'), per: text().describe('What the price is for (a visit, a unit).') }).describe('A price as a range.');

const calendar = z
  .strictObject({
    kind: z.enum(['fake', 'google']).describe('fake: the days and windows below, the bookings kept in memory, for a demo and tests. google: Google Calendar through a service account: the same days and windows, the bookings events in the calendar `calendarId` names, and any other event in it (one shown as busy) taking a place in each window it overlaps; the service account\'s key file is the app\'s setting GOOGLE_CALENDAR_KEY_FILE, never in this file.'),
    calendarId: matching(new RegExp(`(?:${ENV_REFERENCE.source})|(?:^[^\\s]+$)`), 'must be the calendar\'s id (no spaces), or env.<NAME>', 'write the calendar\'s id from its settings in Google Calendar ("Integrate calendar", an address such as ...@group.calendar.google.com), or env.<NAME> and set the variable to it in the app\'s settings (.env)').optional().describe('google only: the calendar\'s id (its settings in Google Calendar, "Integrate calendar"), or env.<NAME> to read it from the app\'s settings.'),
    days: z.array(text()).default([]).describe('The days of the week a visit may be booked on (monday to sunday), for either kind: a google calendar offers its windows on these days alone.'),
    windows: z.array(z.strictObject({ name: identifier().describe('The window\'s id.'), label: text().describe('How it is said to a caller (for example "9 to 12").'), capacity: z.number().int().positive().describe('How many visits it holds.'), until: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'a 24-hour time such as "08:00"').optional().describe('The last time a car may be dropped off in it, as 24-hour "HH:MM" in the business\'s time zone. Today\'s window is not offered or bookable after it; a later day\'s is unchanged. Absent, the window is offered all day.') })).default([]).describe('The windows of a day a visit may be booked into, each with its capacity.'),
  })
  .describe('Where availability comes from.');

const account = z.strictObject({ name: text().describe('The account\'s name.'), numbers: z.array(numberOrEnv()).default([]).describe('The numbers it calls from: E.164, or env.<NAME>. A variable that is not set is left out.') }).describe('A caller account, recognised by the numbers it calls from.');

const question = z.strictObject({ q: text().describe('A question callers ask, in their words.'), a: text().describe('The business\'s answer, as the agent may say it.') }).describe('One question and its answer.');

/** What a journey may ask of the caller's account, a fact of the call the runtime already has (a recognised account is not an identity). */
export const ACCOUNT_FACTS = ['recognised', 'none'] as const;
export type AccountFact = (typeof ACCOUNT_FACTS)[number];
/** Routing's defaults: the bar a switch to another journey must reach, the stricter bar a start from the root must reach, and how long the decision model may take. */
/** agent.yaml model.timeoutMs's default. */
const MODEL_TIMEOUT_MS = 6000;

export const ROUTING_DEFAULTS = { switchAt: 0.6, startAt: 0.7, timeoutMs: 400 } as const;

const journey = z
  .strictObject({
    when: text().describe('The trigger, in plain words: what the caller wants. It is what the decision model reads, and what the root model is told the line can help with. Say what the caller wants, never who they are.'),
    goal: text().describe('What the journey achieves, in one sentence.'),
    instructions: text().optional().describe('What to collect, what to check first, what not to mention. Goals and limits, never wording.'),
    facts: z.array(text()).default([]).describe('This journey\'s own facts, added to the base\'s for this journey only. A journey cannot remove or override a base fact.'),
    questions: z.array(question).default([]).describe('This journey\'s own questions callers ask, with the business\'s answers, added to the base\'s for this journey only.'),
    actions: z.array(identifier()).default([]).describe('The actions it may use, named from the top-level actions. Each action is defined once and may be named by several journeys.'),
    for: z.strictObject({ account: z.enum(ACCOUNT_FACTS).describe('recognised: open only where the number calling is on an account. none: open only where it is on none.') }).optional().describe('Which callers the journey is open to, by a fact of the call. A journey closed to the caller is never one of the decision model\'s options. Absent: open to every caller.'),
    greeting: said('What the line says first where this journey starts the call (it has `start`), instead of lines.greeting').optional(),
    start: z.strictObject({ account: z.literal('recognised').describe('Start where the number calling is on an account.') }).optional().describe('A fact of the call that starts the journey before the caller speaks. At most one journey says it.'),
    completes: z.array(identifier()).optional().describe('The change actions whose confirmed run ends the journey. Default: all the change actions it names that are not follow-ons.'),
    after: text().optional().describe('What the line helps with once the journey is done, in one sentence. Default: "<goal>: done on this call. Answer the caller\'s questions about it."'),
  })
  .describe('One journey: a task the line can take on, with its own instructions, facts and actions.');
export type JourneySpec = z.output<typeof journey>;

const issue = (ctx: z.core.$RefinementCtx, path: (string | number)[], message: string, fix: string): void => ctx.addIssue({ code: 'custom', path, message, params: { fix } });
const isMap = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The placeholders of a line, in order, each as often as it is written. */
const placeholders = (line: string): string[] => [...line.matchAll(/\{([^{}]*)\}/g)].map((m) => m[1]!);

/**
 * A short read-back's checks (readBackChange): only on a change; its frame holds {changes} once and no other
 * placeholder; each phrase is for a param of the action, and holds that param's placeholder once and no other.
 */
function shortReadBackChecks(ctx: z.core.$RefinementCtx, name: string, a: Record<string, unknown>, params: Record<string, unknown>): void {
  if (a.kind !== 'change') {
    issue(ctx, ['actions', name, 'readBackChange'], `the ${typeof a.kind === 'string' ? a.kind : 'action'} "${name}" has a short read-back`, 'delete readBackChange: only a change is read back');
    return;
  }
  const short = isMap(a.readBackChange) && isMap(a.readBackChange.en) ? a.readBackChange.en : undefined;
  if (short === undefined) return;
  if (typeof short.say === 'string') {
    const named = placeholders(short.say);
    if (named.length !== 1 || named[0] !== CHANGES) {
      issue(ctx, ['actions', name, 'readBackChange', 'en', 'say'], `the short read-back of "${name}" must say {${CHANGES}} once and nothing else in braces`, `write {${CHANGES}} once in the frame, where the changed details are said, and no other placeholder: each param is said in its own phrase under params`);
    }
  }
  if (!isMap(short.params)) return;
  for (const [pname, phrase] of Object.entries(short.params)) {
    if (!Object.hasOwn(params, pname)) {
      issue(ctx, ['actions', name, 'readBackChange', 'en', 'params', pname], `"${pname}" is no param of "${name}"`, `write a phrase only for a param of "${name}" (${Object.keys(params).join(', ') || 'it has none'}), or add the param`);
      continue;
    }
    if (typeof phrase !== 'string') continue;
    const named = placeholders(phrase);
    if (named.length !== 1 || named[0] !== pname) {
      issue(ctx, ['actions', name, 'readBackChange', 'en', 'params', pname], `the phrase for {${pname}} must say {${pname}} once and nothing else in braces`, `write {${pname}} once in its phrase, and no other placeholder: the phrase says that param alone`);
    }
  }
}

/**
 * A brief read-back's checks (readBackBrief): only on a change; each placeholder a param of the action; and every
 * param its full read-back says said in it too, a required one outside square brackets and an optional one in a
 * part in them, as the full read-back's own check holds: the caller's yes to it confirms every value.
 */
function briefReadBackChecks(ctx: z.core.$RefinementCtx, name: string, a: Record<string, unknown>, params: Record<string, unknown>): void {
  if (a.kind !== 'change') {
    issue(ctx, ['actions', name, 'readBackBrief'], `the ${typeof a.kind === 'string' ? a.kind : 'action'} "${name}" has a brief read-back`, 'delete readBackBrief: only a change is read back');
    return;
  }
  const brief = isMap(a.readBackBrief) && typeof a.readBackBrief.en === 'string' ? a.readBackBrief.en : undefined;
  if (brief === undefined) return;
  const path = ['actions', name, 'readBackBrief', 'en'];
  const named = new Set(placeholders(brief));
  for (const key of named) {
    if (!Object.hasOwn(params, key)) issue(ctx, path, `the placeholder {${key}} is no param of "${name}"`, `write one of its params (${Object.keys(params).join(', ') || 'it has none'}) in the braces, or add the param`);
  }
  const full = isMap(a.readBack) && typeof a.readBack.en === 'string' ? new Set(placeholders(a.readBack.en)) : new Set<string>();
  const inParts = new Set([...brief.matchAll(/\[([^[\]]*)\]/g)].flatMap((m) => placeholders(m[1]!)));
  for (const [pname, p] of Object.entries(params)) {
    if (!isMap(p) || !full.has(pname)) continue;
    if (p.optional !== true && inParts.has(pname)) issue(ctx, path, `the brief read-back of "${name}" says the required {${pname}} in a part in square brackets, said only when it has a value`, `write {${pname}} outside the square brackets`);
    else if (!named.has(pname)) issue(ctx, path, `the brief read-back of "${name}" does not say {${pname}}, which its full read-back says, so the caller's yes would confirm it unheard`, p.optional === true ? `write {${pname}} in a part in square brackets, said only when it has a value ("[, {${pname}}]")` : `write {${pname}} in the brief read-back, as the full read-back says it`);
  }
}

/** A returning greeting's checks: each placeholder, on a call and in the chat alike, a lowercase name ({first}), as the recall's values are named. */
function returningChecks(ctx: z.core.$RefinementCtx, key: string, line: unknown): void {
  if (!isMap(line)) return;
  const worded: [string[], unknown][] = [[['en'], line.en], [['chat', 'en'], isMap(line.chat) ? line.chat.en : undefined]];
  for (const [at, words] of worded) {
    if (typeof words !== 'string') continue;
    for (const name of placeholders(words)) {
      if (!RECALL_PLACEHOLDER.test(name)) issue(ctx, ['lines', key, ...at], `the placeholder {${name}} is not a lowercase name`, 'write a name that starts with a lowercase letter, then letters and digits only, such as {first} or {lastRequest}: the name of a value the app\'s recall returns');
    }
  }
}

/** Cross-field checks of the whole file; they run even when other parts have problems, so one pass says everything. */
function crossChecks(value: unknown, ctx: z.core.$RefinementCtx): void {
  if (!isMap(value)) return;
  const root = value;
  const business = isMap(root.business) ? root.business : undefined;
  const open = isMap(business?.open) ? business.open : undefined;
  if (open !== undefined) {
    const timezone = typeof business?.timezone === 'string' ? business.timezone : 'UTC';
    for (const p of hoursProblems({ timezone, weekly: open.weekly as Record<string, string[]>, ...(open.closed !== undefined ? { closed: open.closed as string[] } : {}) })) {
      if (p.path[0] === 'timezone') continue;
      issue(ctx, ['business', 'open', ...p.path], p.message, p.fix);
    }
  }
  if (open === undefined && isMap(root.lines) && root.lines.greetingAfterHours !== undefined) {
    issue(ctx, ['lines', 'greetingAfterHours'], 'there is an after-hours greeting and no opening hours to tell when it applies', 'add business.open: { weekly: { mon-fri: ["09:00-17:00"] } }, or delete lines.greetingAfterHours');
  }
  if (open === undefined && isMap(root.lines) && root.lines.greetingReturningAfterHours !== undefined) {
    issue(ctx, ['lines', 'greetingReturningAfterHours'], 'there is a returning after-hours greeting and no opening hours to tell when it applies', 'add business.open: { weekly: { mon-fri: ["09:00-17:00"] } }, or delete lines.greetingReturningAfterHours');
  }
  if (isMap(root.lines)) for (const key of ['greetingReturning', 'greetingReturningAfterHours'] as const) returningChecks(ctx, key, root.lines[key]);
  const model = isMap(root.model) ? root.model : undefined;
  const spec = model?.default;
  if (typeof spec === 'string') {
    const at = spec.indexOf(':');
    const provider = at < 0 ? '' : spec.slice(0, at);
    const name = at < 0 ? '' : spec.slice(at + 1);
    if (!(MODEL_PROVIDERS as readonly string[]).includes(provider) || name === '') {
      issue(ctx, ['model', 'default'], `"${spec}" does not name a provider and a model`, `write <provider>:<model> with the provider ${MODEL_PROVIDERS.join(', ')}, for example anthropic:claude-haiku-5-5`);
    } else if (provider === 'openrouter' && /anthropic\/|claude/i.test(name)) {
      issue(ctx, ['model', 'default'], `"${spec}" asks a Claude model through OpenRouter`, `write anthropic:<model>: Claude models go through the Anthropic API only`);
    } else if (provider !== 'openrouter' && name.includes('@')) {
      issue(ctx, ['model', 'default'], `"${spec}" names hosts after @, which only an OpenRouter model does`, `write ${provider}:<model> with no @`);
    } else if (provider === 'openrouter' && name.includes('@') && name.slice(name.indexOf('@') + 1).split(',').some((h) => h.trim() === '')) {
      issue(ctx, ['model', 'default'], `"${spec}" names no OpenRouter host after @`, 'write openrouter:<vendor>/<model>@<host>, for example openrouter:openai/gpt-oss-120b@groq');
    } else if (model?.effort === 'off' && !(EFFORT_OFF_PROVIDERS as readonly string[]).includes(provider)) {
      issue(ctx, ['model', 'effort'], `effort off is for an OpenRouter model, and "${spec}" is ${provider}'s`, 'write minimal, the least this provider takes');
    }
  }
  const calendar = isMap(root.sources) && isMap(root.sources.calendar) ? root.sources.calendar : undefined;
  if (calendar?.kind === 'google' && calendar.calendarId === undefined) issue(ctx, ['sources', 'calendar'], 'a google calendar names no calendar', 'add calendarId: the calendar\'s id from its settings in Google Calendar ("Integrate calendar"), or env.<NAME> to read it from the app\'s settings');
  if (calendar?.kind === 'fake' && calendar.calendarId !== undefined) issue(ctx, ['sources', 'calendar', 'calendarId'], 'a fake calendar has no calendarId', 'delete calendarId, or write kind: google');
  if (Array.isArray(root.services)) {
    root.services.forEach((s, i) => {
      const p = isMap(s) && isMap(s.price) ? s.price : undefined;
      if (p && typeof p.from === 'number' && typeof p.to === 'number' && p.from > p.to) issue(ctx, ['services', i, 'price'], `the price runs from ${p.from} to ${p.to}`, '"from" must not be more than "to"');
    });
  }
  const actions = isMap(root.actions) ? root.actions : {};
  const kindOf = (name: string): unknown => (isMap(actions[name]) ? (actions[name] as Record<string, unknown>).kind : undefined);
  /** The actions another names in its `then`: follow-ons, never offered to the model and never read back themselves. */
  const followed = new Set<string>();
  for (const [name, a] of Object.entries(actions)) if (isMap(a) && Array.isArray(a.then)) for (const t of a.then) if (typeof t === 'string' && t !== name) followed.add(t);
  for (const [name, a] of Object.entries(actions)) {
    if (name === END_CALL) issue(ctx, ['actions', name], `"${END_CALL}" is the runtime's own action`, `name the action something else: the runtime always offers "${END_CALL}", which ends the call`);
    if (name === TRANSFER_CALL) issue(ctx, ['actions', name], `"${TRANSFER_CALL}" is the runtime's own action`, `name the action something else: the runtime offers "${TRANSFER_CALL}", which puts a call through to transfer.number`);
    if (name === LOOK_UP) issue(ctx, ['actions', name], `"${LOOK_UP}" is the runtime's own action`, `name the action something else: the runtime offers "${LOOK_UP}", which looks the caller's question up in the knowledge base (kb/)`);
    if (name === UNANSWERED_QUESTION) issue(ctx, ['actions', name], `"${UNANSWERED_QUESTION}" is the runtime's own action`, `name the action something else: the runtime offers "${UNANSWERED_QUESTION}", which records a question the business could not answer for the business to review`);
    if (name === RECORD_TEXT_CONSENT) issue(ctx, ['actions', name], `"${RECORD_TEXT_CONSENT}" is the runtime's own action`, `name the action something else: the runtime offers "${RECORD_TEXT_CONSENT}" (texts.consent), which keeps the caller's answer about texts in the consent store`);
    if (!isMap(a)) continue;
    const params = isMap(a.params) ? a.params : {};
    if (a.kind === 'change' && a.readBack === undefined) {
      issue(ctx, ['actions', name], `the change "${name}" has no read-back`, 'add readBack: { en: "..." } with each parameter as a {placeholder}: a change is read back and confirmed before it runs');
    }
    if (a.kind === 'lookup' && a.readBack !== undefined) {
      issue(ctx, ['actions', name, 'readBack'], `the lookup "${name}" has a read-back`, 'delete readBack: only a change is read back');
    }
    if (isMap(a.readBack) && typeof a.readBack.en === 'string') {
      const named = new Set<string>();
      for (const m of a.readBack.en.matchAll(/\{([^{}]*)\}/g)) {
        const key = m[1]!;
        named.add(key);
        if (!Object.hasOwn(params, key)) issue(ctx, ['actions', name, 'readBack', 'en'], `the placeholder {${key}} is no param of "${name}"`, `write one of its params (${Object.keys(params).join(', ') || 'it has none'}) in the braces, or add the param`);
      }
      // The caller's yes confirms every value the change runs with, so its read-back says each one: a required param
      // as it is, an optional one in a part in square brackets, said only when it has a value ("[, {details}]").
      // A follow-on's read-back is never said (it runs on its parent's yes, with values its parent read back), so it is not held to this.
      if (a.kind === 'change' && !followed.has(name)) {
        const inParts = new Set([...a.readBack.en.matchAll(/\[([^[\]]*)\]/g)].flatMap((m) => [...m[1]!.matchAll(/\{([^{}]*)\}/g)].map((x) => x[1]!)));
        for (const [pname, p] of Object.entries(params)) {
          if (!isMap(p)) continue;
          if (p.optional !== true && inParts.has(pname)) issue(ctx, ['actions', name, 'readBack', 'en'], `the read-back of "${name}" says the required {${pname}} in a part in square brackets, said only when it has a value`, `write {${pname}} outside the square brackets`);
          else if (!named.has(pname)) issue(ctx, ['actions', name, 'readBack', 'en'], `the read-back of "${name}" does not say {${pname}}, so the caller's yes would confirm it unheard`, p.optional === true ? `write {${pname}} in a part in square brackets, said only when it has a value ("[, {${pname}}]")` : `write {${pname}} in the read-back, or mark it optional and write it in a part in square brackets`);
        }
      }
    }
    if (a.readBackChange !== undefined) shortReadBackChecks(ctx, name, a, params);
    if (a.readBackBrief !== undefined) briefReadBackChecks(ctx, name, a, params);
    if (Array.isArray(a.then)) {
      if (a.kind === 'lookup') issue(ctx, ['actions', name, 'then'], `the lookup "${name}" has follow-on actions`, 'delete "then": only a change has follow-on actions');
      a.then.forEach((t, i) => {
        if (typeof t !== 'string') return;
        if (t === name) issue(ctx, ['actions', name, 'then', i], `"${name}" follows itself`, 'delete it from "then"');
        else if (!Object.hasOwn(actions, t)) issue(ctx, ['actions', name, 'then', i], `"${t}" is no action`, `name one of the actions (${Object.keys(actions).join(', ')}), or add "${t}" under actions`);
        else {
          // A follow-on runs with the params of its parent's yes, by name: one it takes that the parent has not would run with a value the caller never heard read back.
          const follow = actions[t];
          const takes = isMap(follow) && isMap(follow.params) ? Object.keys(follow.params) : [];
          const missing = takes.filter((p) => !Object.hasOwn(params, p));
          if (missing.length > 0) issue(ctx, ['actions', name, 'then', i], `the follow-on "${t}" takes ${missing.join(', ')}, which "${name}" has not`, `give "${t}" only params of "${name}" (${Object.keys(params).join(', ') || 'it has none'}): a follow-on runs with the values the caller said yes to, by name`);
          const typeOf = (m: unknown): unknown => (isMap(m) ? m.type : undefined);
          for (const p of takes.filter((k) => Object.hasOwn(params, k))) {
            const theirs = typeOf((follow as Record<string, Record<string, unknown>>).params![p]);
            const ours = typeOf(params[p]);
            if (theirs !== ours) issue(ctx, ['actions', t, 'params', p], `"${p}" is a ${String(theirs)} in the follow-on "${t}" and a ${String(ours)} in "${name}", whose value it takes`, `make "${p}" a ${String(ours)} in "${t}", as in "${name}"`);
            else if (ours === 'text') {
              // The follow-on is checked again with the parent's value: a shorter bound would refuse what the caller said yes to.
              const maxOf = (m: unknown): number => (isMap(m) && typeof m.max === 'number' ? m.max : TEXT_MAX);
              const theirMax = maxOf((follow as Record<string, Record<string, unknown>>).params![p]);
              const ourMax = maxOf(params[p]);
              if (theirMax < ourMax) issue(ctx, ['actions', t, 'params', p], `"${p}" may have ${ourMax} characters in "${name}" and only ${theirMax} in the follow-on "${t}", which takes its value`, `give "${p}" max: ${ourMax} in "${t}", as in "${name}"`);
            }
          }
        }
      });
    }
    for (const [pname, p] of Object.entries(params)) {
      if (!isMap(p)) continue;
      if (p.type === 'slot') {
        if (typeof p.from !== 'string') issue(ctx, ['actions', name, 'params', pname], `the slot param "${pname}" has no "from"`, 'add from: <lookup action>, the lookup whose results the value must come from');
        else if (!Object.hasOwn(actions, p.from)) issue(ctx, ['actions', name, 'params', pname, 'from'], `"${p.from}" is no action`, `name a lookup action (${Object.keys(actions).filter((k) => kindOf(k) === 'lookup').join(', ') || 'none is defined yet'})`);
        else if (kindOf(p.from) !== 'lookup') issue(ctx, ['actions', name, 'params', pname, 'from'], `"${p.from}" is not a lookup`, 'a slot must come from a lookup: set that action\'s kind to lookup, or name another');
      } else if (p.from !== undefined) {
        issue(ctx, ['actions', name, 'params', pname, 'from'], `"from" belongs to a slot param, and "${pname}" is a ${String(p.type)}`, 'delete "from", or make the param a slot');
      }
      if (p.max !== undefined && p.type !== 'text') {
        issue(ctx, ['actions', name, 'params', pname, 'max'], `"max" belongs to a text param, and "${pname}" is a ${String(p.type)}`, 'delete "max", or make the param a text');
      }
      if (p.type === 'choice' && !(Array.isArray(p.options) && p.options.length > 0)) {
        issue(ctx, ['actions', name, 'params', pname], `the choice param "${pname}" has no options`, 'add options: [..], the values it may take');
      }
    }
    if (isMap(a.audit)) {
      for (const key of Object.keys(a.audit)) if (!Object.hasOwn(params, key)) issue(ctx, ['actions', name, 'audit', key], `"${key}" is no param of "${name}"`, `name one of its params (${Object.keys(params).join(', ') || 'it has none'}), or delete the entry`);
    }
  }

  const routing = isMap(root.routing) ? root.routing : {};
  const switchAt = typeof routing.switchAt === 'number' ? routing.switchAt : ROUTING_DEFAULTS.switchAt;
  const startAt = typeof routing.startAt === 'number' ? routing.startAt : ROUTING_DEFAULTS.startAt;
  if (isMap(root.journeys) && startAt < switchAt) issue(ctx, ['routing', 'startAt'], `startAt (${startAt}) is below switchAt (${switchAt})`, 'a start from the root is the stricter bar: raise startAt, or lower switchAt');

  const timeoutMs = typeof model?.timeoutMs === 'number' ? model.timeoutMs : MODEL_TIMEOUT_MS;
  if (typeof model?.hedgeAfterMs === 'number' && model.hedgeAfterMs >= timeoutMs / 2) issue(ctx, ['model', 'hedgeAfterMs'], `hedgeAfterMs (${model.hedgeAfterMs}) is not below half of timeoutMs (${timeoutMs})`, `a request that has not begun by ${timeoutMs / 2} ms is asked again anyway: lower hedgeAfterMs, or delete it`);

  if (isMap(root.root) && Array.isArray(root.root.actions)) {
    root.root.actions.forEach((n, i) => {
      if (typeof n !== 'string') return;
      if (!Object.hasOwn(actions, n)) issue(ctx, ['root', 'actions', i], `"${n}" is no action`, `name one of the actions (${Object.keys(actions).join(', ')}), or add "${n}" under actions`);
      else if (kindOf(n) !== 'lookup') issue(ctx, ['root', 'actions', i], `the root names the change "${n}"`, 'the root offers lookups only: move the change into a journey');
      else if (followed.has(n)) issue(ctx, ['root', 'actions', i], `the root names "${n}", which is a follow-on`, 'a follow-on is never offered to the model: delete it');
    });
  }
  if (isMap(root.journeys)) {
    const named = new Set<string>();
    const starters: string[] = [];
    for (const [id, j] of Object.entries(root.journeys)) {
      if (!isMap(j)) continue;
      const listed = Array.isArray(j.actions) ? j.actions.filter((n): n is string => typeof n === 'string') : [];
      listed.forEach((n, i) => {
        named.add(n);
        if (!Object.hasOwn(actions, n)) issue(ctx, ['journeys', id, 'actions', i], `"${n}" is no action`, `name one of the actions (${Object.keys(actions).join(', ')}), or add "${n}" under actions`);
        else if (followed.has(n)) issue(ctx, ['journeys', id, 'actions', i], `the journey "${id}" names "${n}", which is a follow-on`, 'a follow-on runs on its parent\'s yes and is never offered to the model: delete it from the journey');
      });
      if (Array.isArray(j.completes)) {
        j.completes.forEach((n, i) => {
          if (typeof n !== 'string') return;
          if (!listed.includes(n)) issue(ctx, ['journeys', id, 'completes', i], `"${n}" is not among the actions of "${id}"`, `name one of its actions (${listed.join(', ') || 'it has none'}), or add "${n}" to its actions`);
          else if (kindOf(n) !== 'change') issue(ctx, ['journeys', id, 'completes', i], `"${n}" is not a change`, 'only a confirmed change ends a journey: name a change action, or delete the entry');
        });
      }
      if (isMap(j.greeting) && !isMap(j.start)) issue(ctx, ['journeys', id, 'greeting'], `the journey "${id}" has a greeting and no start`, 'a journey greets only where it starts the call: add start, or delete the greeting');
      if (isMap(j.start)) {
        starters.push(id);
        if (isMap(j.for) && j.for.account === 'none') issue(ctx, ['journeys', id, 'start'], `the journey "${id}" starts where the number is on an account and is open only where it is on none`, 'delete "start", or make "for" account: recognised');
      }
    }
    const lines = isMap(root.lines) ? root.lines : {};
    if (!isMap(lines.unclear)) issue(ctx, ['lines', 'unclear'], 'the business has journeys and no line for a call it cannot follow', 'add lines.unclear: { en: "..." }, said word for word when a third turn in a row is unclear, before the call ends');
    if (starters.length > 1) issue(ctx, ['journeys', starters[1]!, 'start'], `${starters.join(' and ')} both say start, and two would race at the call's start`, `keep "start" on one journey and delete it from ${starters.slice(1).join(', ')}`);
    for (const [name, a] of Object.entries(actions)) {
      if (isMap(a) && a.kind === 'change' && !followed.has(name) && !named.has(name)) issue(ctx, ['actions', name], `the change "${name}" is named by no journey, so it could never be offered`, `add "${name}" to a journey's actions, or delete it`);
    }
  }
  // The journeys the knowledge base's lookup is offered in: journeys there are.
  const knowledge = isMap(root.knowledge) ? root.knowledge : undefined;
  if (knowledge !== undefined && Array.isArray(knowledge.journeys)) {
    const ids = isMap(root.journeys) ? Object.keys(root.journeys) : [];
    knowledge.journeys.forEach((id, i) => {
      if (typeof id !== 'string') return;
      if (ids.length === 0) issue(ctx, ['knowledge', 'journeys'], 'knowledge.journeys names journeys, and the business has none', `delete knowledge.journeys: without journeys, "${LOOK_UP}" is offered on every turn`);
      else if (!ids.includes(id)) issue(ctx, ['knowledge', 'journeys', i], `"${id}" is no journey`, `name one of the journeys (${ids.join(', ')}), or delete it`);
    });
  }
}

export const agentBusinessSchema = z
  .strictObject({
    business: z
      .strictObject({
        name: text().describe('The business\'s name.'),
        about: text().describe('What it does, in a sentence or two.'),
        where: text().optional().describe('Where it is.'),
        hours: text().describe('Its days and hours, as the agent may say them.'),
        timezone: text()
          .refine((z) => { try { new Intl.DateTimeFormat('en-CA', { timeZone: z }); return true; } catch { return false; } }, 'not an IANA time zone name')
          .optional()
          .describe('The business\'s IANA time zone (for example America/New_York): what "today" means for its calendar. Default: UTC.'),
        open: z
          .strictObject({
            weekly: z.record(text(), z.array(text())).describe('Day names (mon ... sun) or ranges of them (mon-fri) to lists of HH:MM-HH:MM ranges in 24-hour time; a range whose end is before its start runs overnight, and 24:00 ends one at midnight.'),
            closed: z.array(text()).optional().describe('Dates (YYYY-MM-DD) the business is closed all day.'),
          })
          .optional()
          .describe('The business\'s opening hours, as the line can read them (in the business\'s time zone). With them the line tells the model whether the business is open now, and until when or when it next opens, and lines.greetingAfterHours is said when a call starts while it is closed. `hours` stays the text the agent may say; this is what the line itself works from.'),
        line: text().optional().describe('The business\'s reason for the line, said on the second unclear turn in a row, with what the line can do (for example "This line is how we price repairs and set up drop-offs while we are busy in the shop"). Used only with journeys.'),
      })
      .describe('Who the business is.'),
    services: z
      .array(z.strictObject({ name: text().describe('The service\'s name.'), about: text().describe('What it is.'), price: price.optional() }).describe('One service.'))
      .default([])
      .describe('What the business does, with a price range where it has one.'),
    priceCaveat: worded('What the agent says alongside any price (for example that the final price is confirmed once the work is seen)'),
    notOffered: z.array(text()).default([]).describe('What the business does not do.'),
    facts: z.array(text()).default([]).describe('Anything else the agent may say, one fact each.'),
    questions: z
      .array(question)
      .default([])
      .describe('The questions callers ask and the business\'s answers: what to bring, how long things take, when someone calls back, what it costs to cancel. Where the business has not answered a question, the agent has nothing to go on; the simulated callers\' judge lists such answers as gaps for the owner to fill in here.'),
    persona: z
      .strictObject({
        style: text().describe('How the agent speaks.'),
        opener: z
          .enum(OPENERS)
          .optional()
          .describe('acknowledge: each reply begins with a brief, natural acknowledgement that commits the business to nothing ("Got it."), varied, and left out where it would sound odd, so the caller hears a whole first sentence almost at once. Absent: no opener is asked for.'),
        voices: z.strictObject({ twilio: z.union([text(), z.strictObject({ voice: text().describe('The voice, as Twilio names it for that provider (Google: en-US-Neural2-F; Amazon: Joanna-Neural).'), provider: z.enum(TWILIO_TTS_PROVIDERS).describe('Twilio\'s TTS provider for the voice (its ttsProvider): Google, Amazon or ElevenLabs.') })]).optional().describe('The voice on Twilio: a name alone (spoken with the deployment\'s TTS_PROVIDER, or Twilio\'s default provider when that is unset), or { voice, provider } to name the provider, which wins over the deployment\'s.'), telnyx: text().optional().describe('The voice on Telnyx.') }).optional().describe('The voice to use per carrier.'),
      })
      .describe('How the agent sounds.'),
    lines: z
      .strictObject({
        greeting: said('The greeting'),
        closing: said('The closing line').describe('The closing line, per language: said when the model ends the call without a goodbye of its own.'),
        recovery: said('The short line said when the agent did not catch something'),
        handoff: said('The line said when the call goes to a person'),
        notConfirmed: said('The line said when the caller did not confirm a read-back').optional(),
        done: said('The line said when an action the caller confirmed has run but the reply after it failed, so the caller still hears it was done').default({ en: "That's done." }),
        unclear: said('The line said, and the call ended, on the third turn in a row the line could not follow (required when there are journeys)').optional(),
        greetingAfterHours: said('The greeting said instead of the greeting (and of a journey\'s) when a call starts while the business is closed by business.open (required to have business.open)').optional(),
        greetingReturning: said('The greeting said instead of the greeting, to a caller the app\'s own records know (its code\'s recall, asked as the call starts, where the call has a number), with each {placeholder} (a lowercase name, such as {first}) filled from what the recall returned. Said where the recall came back with a value of one line for every placeholder, and the business is open (or gives no business.open); a journey that starts the call keeps its own greeting. Otherwise the greeting as it would have been').optional(),
        greetingReturningAfterHours: said('The greeting said instead of greetingAfterHours, to a caller the app\'s own records know, when a call starts while the business is closed by business.open, filled as greetingReturning is (required to have business.open). Absent: a returning caller after hours hears greetingAfterHours, never greetingReturning').optional(),
        stuck: said('The line said when the model is still looking things up after its last round of a turn (where nothing the caller confirmed has just run)').default({ en: 'Let me have someone follow up on that.' }),
        bridge: said('The short line said on a call when the model is slow to begin').default({ en: 'One sec.' }),
        silence: said('The line said on a call when the caller has said nothing for silence.afterMs and the model fails to answer the silence (it asks whether they are still there)').optional(),
        silenceEnd: said('The line said, and the call ended, after silence.reprompts re-prompts in a row and one more silence (the closing line where it is not given)').optional(),
        transfer: said(`The line said on a call before it is put through to transfer.number (the runtime's own transfer_call), where the model writes no words of its own with it. Absent: "${TRANSFER_LINE}"`).optional(),
      })
      .describe('The lines said word for word.'),
    model: z
      .strictObject({
        default: text().describe('The model, as <provider>:<model> (anthropic, inception, openrouter or meta). Claude models go through anthropic only. An OpenRouter model may name the hosts it is asked on after @ (openrouter:openai/gpt-oss-120b@groq), with no fallback to others; OpenRouter is always asked for hosts that collect no data.'),
        timeoutMs: z.number().int().positive().default(MODEL_TIMEOUT_MS).describe('How long a model reply may take before the turn falls back.'),
        hedgeAfterMs: z.number().int().positive().optional().describe('A backup request: where a reply has begun no answer within this many milliseconds, a second identical request is sent beside it and whichever begins first is said, the other stopped (a request whose first word is an error does not win while the other may still answer). Below half of timeoutMs, the wait after which a request that has not begun is asked again. It costs an extra request only on a slow turn (the stopped one\'s tokens are not counted). Absent: off, one request at a time.'),
        maxTokens: z.number().int().positive().default(400).describe('The most tokens a reply may use (a model\'s reasoning counts toward it). A reply cut off at it is a failed turn, never spoken as it was cut.'),
        effort: z.enum(MODEL_EFFORTS).optional().describe('How hard the model reasons: off, minimal, low, medium or high, sent in each provider\'s own form (Inception\'s reasoning_effort, where minimal is its instant; Meta\'s reasoning_effort; OpenRouter\'s reasoning.effort, where off is none; Anthropic\'s output_config.effort, where minimal is low). off (no reasoning) is for an OpenRouter model only. Default: the provider\'s own.'),
      })
      .describe('The model that leads the conversation.'),
    limits: z
      .strictObject({
        failuresPerCall: z.number().int().positive().default(4).describe('Failed turns in a call before it goes to a person.'),
        refusalsPerAction: z.number().int().positive().default(3).describe('Refusals of the same action before the agent offers a person.'),
      })
      .default({ failuresPerCall: 4, refusalsPerAction: 3 })
      .describe('When to stop trying and offer a person.'),
    silence: z
      .union([
        z.literal('off').describe('No silence wait: the line waits for the caller as long as the call lasts, as before.'),
        z.strictObject({
          afterMs: z.number().int().min(3000).max(30000).default(SILENCE_DEFAULTS.afterMs).describe(`How long the caller may say nothing, once the line's last reply has played, before the line answers the silence: from 3000 to 30000 ms. Default: ${SILENCE_DEFAULTS.afterMs} (time to think, short of wondering whether the line has hung up).`),
          reprompts: z.number().int().min(0).max(3).default(SILENCE_DEFAULTS.reprompts).describe(`How many silences in a row the model answers (helping the caller go on) before one more ends the call with lines.silenceEnd: from 0 to 3. Default: ${SILENCE_DEFAULTS.reprompts}.`),
        }),
      ])
      .default({ ...SILENCE_DEFAULTS })
      .describe('On a call: what the line does when the caller says nothing (the maintainer\'s decision, 2026-11-26). Each silence of afterMs, counted once the line\'s last reply has played, is answered by the model, told the caller has said nothing (lines.silence where it fails); after reprompts of them in a row, one more ends the call with lines.silenceEnd (the closing line where it has none), as end_call ends it. Any speech of the caller\'s resets the count. A chat has no silence wait.'),
    readBacks: z
      .strictObject({
        holdAfterCut: z.boolean().default(READ_BACK_DEFAULTS.holdAfterCut).describe('On a call: once the caller has spoken over a read-back of a change before hearing it (cut in before 85% of it, or spoke as it began), every later read-back of that change is said held, until the change is confirmed, withdrawn or its journey no longer offers it: whole and not interruptible, any speech that began while it played ignored (recorded by its length only), its brief version (an action\'s readBackBrief) said where the action gives one, and a correction\'s short read-back held too. Its first read-back can always be talked over. A chat is unchanged. Default: true (the maintainer\'s decision, 2026-11-26); false: every read-back can be talked over, as before.'),
      })
      .default({ ...READ_BACK_DEFAULTS })
      .describe('How a change\'s read-back is said on a call.'),
    checks: z
      .strictObject({
        claims: z
          .strictObject({
            mode: z.enum(CLAIM_MODES).default(CLAIM_CHECK_DEFAULTS.mode).describe('correct: the decision model reads each reply of the agent model once it has been said; a reply read as contradicted by the business information or the call\'s actions, or as saying something was done that was not, goes back to the model with a note, and its correction is said after it; a gap (a commitment the business information does not address) is recorded. record: each reply is read and its readings recorded, nothing said. off: no reply is read. Default: off (measured, it did not tell wrong replies from right ones; docs/designs/2026-11-11-claims-check.md).'),
            correctAt: bar('The bar a reading of contradicted or of not done must reach for the reply to be corrected (with mode correct) and recorded as such.', CLAIM_CHECK_DEFAULTS.correctAt),
            gapAt: bar('The bar a reading of a gap must reach for it to be recorded as one.', CLAIM_CHECK_DEFAULTS.gapAt),
          })
          .default({ ...CLAIM_CHECK_DEFAULTS })
          .describe('The check after speaking (docs/designs/2026-11-11-claims-check.md): each reply of the agent model read by the decision model once it is said.'),
      })
      .default({ claims: { ...CLAIM_CHECK_DEFAULTS } })
      .describe('Checks the runtime makes of what the agent model says.'),
    sources: z
      .strictObject({
        calendar: calendar.optional(),
        accounts: z.array(account).optional().describe('Caller accounts, recognised by the number they call from.'),
      })
      .default({})
      .describe('Where the calendar and the caller accounts come from.'),
    actions: z.record(identifier(), action).default({}).describe('Every action the agent may call, by name.'),
    root: z
      .strictObject({
        instructions: text().optional().describe('How the line answers when no journey is active: the business\'s own guidance, never a script.'),
        actions: z.array(identifier()).default([]).describe('The actions offered at the root: lookups only. Default: none.'),
      })
      .optional()
      .describe('The line when no journey is active.'),
    routing: z
      .strictObject({
        switchAt: bar('The bar the decision model\'s reading must reach for the line to move to another journey.', ROUTING_DEFAULTS.switchAt),
        startAt: bar('The bar the decision model\'s reading must reach for a journey to start from the root; below it the turn is unclear. At least switchAt. The default, 0.7, is the value measured on labelled caller turns (docs/designs/eval/2026-11-journeys.md).', ROUTING_DEFAULTS.startAt),
        timeoutMs: z.number().int().positive().default(ROUTING_DEFAULTS.timeoutMs).describe(`How long the decision model may take to read a turn before the turn goes on with the active journey (or the root). Default: ${ROUTING_DEFAULTS.timeoutMs}.`),
      })
      .default({ ...ROUTING_DEFAULTS })
      .describe('How each caller turn is routed to a journey.'),
    journeys: z.record(identifier(), journey).optional().describe('The tasks the line can take on, by id. Absent: one conversation with every action, as before.'),
    knowledge: z
      .strictObject({
        journeys: z.array(identifier()).optional().describe(`The journeys "${LOOK_UP}" is offered in, beside the root (where no journey is active), which always offers it. Absent: every journey, on every turn, as a question can come at any point.`),
        audit: z.strictObject({ question: z.enum(AUDIT_MASKS).describe('How the caller\'s question is recorded: last4, mask, length, secret or keep.') }).optional().describe(`How "${LOOK_UP}"'s one param, the caller's question in their words, is recorded in the trace and the audit. Default: by its length (${LOOK_UP_AUDIT_DEFAULT}).`),
      })
      .optional()
      .describe(`The knowledge base, where the app has a kb/ folder beside agent.yaml (chapter 18 of the guide): the runtime's own lookup "${LOOK_UP}" is offered to the agent model wherever a passage a person approved is there to be found, and it returns the passage that answers the caller's question, or that the business has no approved answer to it. Absent: offered on every turn.`),
    gaps: z
      .strictObject({
        note: z.enum(['on', 'off']).default('on').describe(`on: the runtime's own "${UNANSWERED_QUESTION}" is offered to the agent model on every turn (never on an unclear one), to record a question the caller asked that neither the business information nor a lookup on the call answered, for the business to review (kb:gaps); it is said to no one and passed on to no one. off: it is not offered. Default: on (decided 2026-11-27).`),
        audit: z.strictObject({ question: z.enum(AUDIT_MASKS).describe('How the question is recorded: last4, mask, length, secret or keep.') }).optional().describe(`How "${UNANSWERED_QUESTION}"'s one param, the question in general terms, is recorded in the trace and the audit. Default: by its length (${UNANSWERED_QUESTION_AUDIT_DEFAULT}).`),
        askAgainAt: z
          .union([z.number().min(0).max(1), z.literal('off')])
          .optional()
          .describe(`After a round whose only calls are "${UNANSWERED_QUESTION}" written beside the agent's words, the decision model reads whether those words only say the line is going to check, leaving the caller waiting; at this probability or above, the agent model is asked once more (an empty answer ends the turn), and below it, or with no reading in time, the turn ends on the words as said. off: never asked once more, and the decision model not asked. Default: 0.85 (decided 2026-11-29).`),
      })
      .default({ note: 'on' })
      .describe(`The questions the business could not answer, noted by the agent model with the runtime's own "${UNANSWERED_QUESTION}" for the business to review (chapter 18 of the guide). Absent: offered on every turn, the question recorded by its length.`),
    transfer: z
      .strictObject({
        number: numberOrEnv().describe('The number to hand a call to: E.164, or env.<NAME>.'),
        whenClosed: z
          .enum(TRANSFER_WHEN_CLOSED)
          .default('callback')
          .describe('Where business.open is given, what a caller who asks for a person gets while the business is closed. callback: the runtime\'s transfer_call is not offered then, so the agent offers what the business information says (such as a callback note); transfer: it is offered whatever the hours. Default: callback (decided 2026-11-26).'),
      })
      .optional()
      .describe('Where a call goes when it is handed to a person: on a call, the runtime\'s own transfer_call puts the caller through on their request (while the business is open, by default), and a call the model has failed past limits.failuresPerCall is handed there after the handoff line. Nothing of the call is passed to the person.'),
    texts: z
      .strictObject({
        optIn: textsOptInSchema.optional(),
        consent: z
          .strictObject({
            record: z.enum(['on', 'off']).default('off').describe(`on: the runtime's own "${RECORD_TEXT_CONSENT}" is offered to the agent model, on a call and in a chat, on every turn with the caller's words, where the app has a consent store (TEXT_CONSENT record or required, with TEXT_CONSENT_DIR); the model calls it when the caller has just answered whether the business may text them, and the runtime keeps the answer in the consent store with the line's last reply as the caller heard it and the caller's own words, the decision model's reading of them beside the model's. off: it is not offered. Default: off.`),
            say: worded('A disclosure said word for word right after a consent recorded granted, in the same reply, and kept in the record (for example the rates notice and how to stop)').optional(),
          })
          .optional()
          .describe(`The caller's answer about texts, kept as proof (decided 2026-12-07): the runtime's own "${RECORD_TEXT_CONSENT}". Absent: not offered.`),
      })
      .optional()
      .describe('Texts beyond a call: the opt-in page (optIn), a public page at /<app id>/texts where a person signs up to be texted, and the record of a caller\'s answer about texts on a call or a chat (consent) (decided 2026-12-07). Default: none.'),
  })
  .check(checkAlways(crossChecks))
  .describe('agent.yaml: the business the converse runtime speaks for.');

export type AgentBusinessInput = z.input<typeof agentBusinessSchema>;
export type AgentBusiness = z.output<typeof agentBusinessSchema>;
export type Worded = Record<Lang, string>;
export type ParamSpec = z.output<typeof param>;
export type ActionSpec = z.output<typeof action>;
