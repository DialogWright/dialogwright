import { closesAt, isOpen, localTime, nextOpening } from '../core/hours';
import { localDateIso } from '../core/localDate';
import { CALLER_TOKEN } from './actions';
import { END_CALL, LOOK_UP, RECORD_TEXT_CONSENT, UNANSWERED_QUESTION, TRANSFER_CALL, type ActionSpec, type AgentBusiness, type ParamSpec } from './business/schema';
import { businessText, journeyText } from './business/text';
import { offeredActions } from './journeys';
import { CHECK_NOTE_MARK, CORRECTION_GOAL } from './claims';
import type { ModelTool } from './model/types';
import { businessZone, openAt, openSchedule, type ConverseState } from './state';

/**
 * What the agent model is told (docs/designs/2026-11-11-agent-runtime.md, "The conversation loop" and
 * "Claims"): the business's information, its persona's style, agent mode's rules (claim only what the
 * information or a lookup on this call supports; nothing changes without the caller's yes; nothing is said
 * to be done that no action's result says was done; nothing is said to be noted that no confirmed action's
 * params carry; the caller's own details said back as they gave them, nothing added), the honesty
 * rule, the date and time in the business's zone, what is known of the caller (the account, and the
 * number by its last four only), the line's record of what has been done on the call, how to ask (one thing at a
 * time, taking what the caller gives in any order) and, on a call, to write for the ear. It gives context and goals,
 * never a procedure for the words.
 */

/** The last four digits of a number, the only part of it the model is sent. */
const lastFour = (n: string): string => n.replace(/\D/g, '').slice(-4);

/** The date and time as a person there would say them, in the business's zone. */
function nowWords(now: Date, zone: string): string {
  return new Intl.DateTimeFormat('en-US', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: zone, timeZoneName: 'short' }).format(now);
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/** A minute of the day as a person says it: "7:30 am", "5:00 pm", "midnight". */
function clockWords(minute: number): string {
  if (minute === 0) return 'midnight';
  const h = Math.floor(minute / 60);
  return `${h % 12 === 0 ? 12 : h % 12}:${String(minute % 60).padStart(2, '0')} ${h < 12 ? 'am' : 'pm'}`;
}

/** A date (YYYY-MM-DD) in words: "Monday, November 16". */
function dateWords(date: string): string {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  return `${WEEKDAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]}, ${MONTHS[m - 1]} ${d}`;
}

/** The date after `date` (YYYY-MM-DD). */
function dayAfter(date: string): string {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
}

/**
 * Whether the business is open now, said plainly, where agent.yaml gives its opening hours (`business.open`):
 * until when it closes, or when it next opens (docs/designs/2026-11-11-agent-runtime.md, "Business information").
 * A moment today or tomorrow in the business's zone says so outright ("today at 7:30 am", "tomorrow (Saturday,
 * November 14) at 7:30 am"), as a model at 2 am on a Friday read "next opens Friday, November 13" as tomorrow;
 * a later day keeps its weekday and date. Empty where it gives none.
 */
function openWords(b: AgentBusiness, now: Date): string {
  const schedule = openSchedule(b);
  if (schedule === null) return '';
  const today = localTime(now.getTime(), schedule.timezone).date;
  const tomorrow = dayAfter(today);
  const closing = closesAt(schedule, now.getTime());
  // Open throughout the horizon: no closing to name.
  if (closing === null && isOpen(schedule, now.getTime())) return 'The business is open now.';
  if (closing !== null) {
    // Midnight at the end of today is "midnight tonight"; a closing on a later day names that day.
    const until = closing.date === tomorrow && closing.minute === 0 ? 'midnight tonight'
      : closing.date === today ? `${clockWords(closing.minute)} today`
        : closing.date === tomorrow ? `${clockWords(closing.minute)} tomorrow (${dateWords(closing.date)})`
          : `${clockWords(closing.minute)} on ${dateWords(closing.date)}`;
    return `The business is open now, until ${until}.`;
  }
  const opening = nextOpening(schedule, now.getTime());
  if (opening === null) return 'The business is closed now.';
  const when = opening.date === today ? `today at ${clockWords(opening.minute)}`
    : opening.date === tomorrow ? `tomorrow (${dateWords(opening.date)}) at ${clockWords(opening.minute)}`
      : `${dateWords(opening.date)}, at ${clockWords(opening.minute)}`;
  return `The business is closed now; it next opens ${when}.`;
}

function callerWords(s: ConverseState): string {
  const parts: string[] = [];
  if (s.caller.account) parts.push(`The number they are calling from is on file for the account "${s.caller.account}" (a number on file recognises an account; it does not prove who is speaking).`);
  if (s.caller.number && lastFour(s.caller.number).length === 4) parts.push(`They are calling from a number ending in ${lastFour(s.caller.number)}; only the business's actions see the whole number. Where an action takes a phone number and the caller means this one, write "${CALLER_TOKEN}" for it. The word stands for that number and for nothing else: never write it for the caller's name or any other value, which you ask the caller for.`);
  else if (s.channel === 'voice') parts.push('Their number is not known: where an action needs a phone number, it is one the caller gives you.');
  // A web chat has no number the caller is calling from: said, as a model once offered to use "the number you're calling from" on the chat.
  else parts.push('They are writing on the web chat, so there is no number they are calling from: where an action needs a phone number, it is one the caller gives you.');
  if (s.caller.recalled) parts.push(`The business's own records of the number they are calling from say: ${s.caller.recalled}\nThese records recognise a phone, not a person: whoever is speaking may be someone else, and they do not prove who it is. Where the caller says they are calling about what the records hold, take its details from them rather than asking for them again; the greeting may have named the person on the records, and where the caller goes on as that person, that name counts as one they have given, while a caller who gives another name is that person; every change is still read back to the caller and confirmed before it is done.`);
  return parts.join(' ');
}

/**
 * The line's own record of the call so far, told on every request: each change that ran, with its read-back as
 * the caller confirmed it and what it returned, and a read-back waiting for the caller's yes. It is what the
 * runtime knows was done, so the model need not work it out from the conversation (a model said a request was
 * "in and sent" that was only read back, and a window "held" before any request was sent); and what each change
 * carried, so a detail no change carried is never said to be noted (the voice eval, 2026-11-25: a name and a date
 * said to be noted when the action that ran carried neither).
 */
function callSoFar(s: ConverseState): string {
  const done = s.done ?? [];
  const lines = done.length === 0
    ? ['- Nothing yet: no action that changes anything has run on this call.']
    : done.map((d) => `- The caller said yes to "${d.readBack}", and it ran: ${d.results.join('; ')}.${d.carried !== undefined && d.carried.length > 0 ? ` It carried these values and nothing else: ${d.carried.join('; ')}.` : ''}`);
  if (s.pending !== null) lines.push(`Read back and waiting for the caller's yes, so not done: "${s.pending.text}"`);
  return ['What has been done on this call (the line\'s own record, kept as each change runs; nothing else has been done, whatever has been said):', ...lines].join('\n');
}

/**
 * persona.opener acknowledge: a goal and its purpose, never a script. The caller hears a reply sentence by
 * sentence, so a short first sentence reaches them almost as soon as the model begins.
 */
const OPENER_ACKNOWLEDGE = 'Begin each reply with a brief, natural acknowledgement of what the caller just said, one that commits the business to nothing (such as "Got it." or "Sure, let me look."), in different words from one reply to the next, and leave it out where it would sound odd. The caller hears each reply a sentence at a time, so this gives them a first whole sentence almost as soon as you begin, while the rest of the reply follows.';

/**
 * How the model asks, on either channel: a caller asked for several things in one breath has too much to take in
 * (the first live calls, 2026-11-25: a name, the item, how many and what it looks like, asked at once), so one thing
 * at a time, and whatever the caller gives is taken as it comes.
 */
const ONE_AT_A_TIME = 'Ask the caller for one thing at a time, or two at most where they naturally go together (such as a day and a time of day): several questions at once are a lot to take in. Take everything the caller gives you, in whatever order it comes, and never ask again for what they have already said.';

/**
 * How the model speaks of what it does, on either channel: a live call (2026-11-25) heard "the line will read it back
 * for your yes", the runtime's own words for its read-back, and an answer acknowledged twice ("Painted all over,
 * thanks", then on the next turn "Painted black, noted"). And another (2026-11-25) heard its item misheard by the
 * recognizer acknowledged with a bare "Thanks.", and first heard the mistake in the read-back a minute later: a value
 * said back as understood is caught on the turn it is given. Said back on every acknowledgement, a caller's full name came
 * in six replies of a later call (2026-11-25): once, when given, and after it the first name now and then. The first
 * name is tied to the caller having given it (decided 2026-11-27): in about 470 simulated calls, 5 had the line call
 * the caller by a name they never gave, in its first reply or two, before any name was asked.
 */
const AS_THE_BUSINESS = 'Speak as the business would to its customer, never of how the line works (the line, its actions, read-backs, checks or tools). Where the details are about to be read back, say so as a person would, such as "Let me read this back to make sure I have everything right." Acknowledge each answer once, briefly, and move on: never acknowledge again what you already have. When the caller gives a name, a number, a product or anything else easily misheard, say it back once, as you understood it, when they give it, so a mishearing is caught at once; once the caller has told you their name, you may call them by their first name now and then, as a person on the phone would: never their full name, never in every reply, and never a name they have not given.';

/**
 * What a call adds: the caller cannot see the questions, and a voice reads a screen's marks badly (a range
 * "$125–$175" said "125 175", a list read out). The words sent are made speakable too (speakable.ts); this is the
 * context that has the model write for the ear in the first place. And a reply that ends on a statement leaves a
 * caller waiting in silence for more (a live call, 2026-11-25: after a price's caveat, and after the request was in,
 * the caller sat until they said "Okay"), so a reply on a call hands the turn back; and a goodbye written without
 * end_call kept the line open after the caller said they were done ("That's all."), until they said goodbye: the
 * model took ending the call as the answer to the caller's goodbye, so the words say it is the answer to their
 * having nothing more, however they say it.
 */
const ON_A_CALL = `On a call this matters most: the caller cannot see the questions. Write plain spoken sentences, as you would say them: never a list, bullets, headings, line breaks or symbols a voice would read badly, and a range in words ("$125 to $175"). A caller cannot hear that your reply has ended, so end every reply by handing the turn back: a question, or what happens next and whether there is anything else they need, unless you are saying goodbye. When the caller tells you they need nothing more, in whatever words ("that's all", "no thanks", "I'm all set", or a bare "no" when you have just asked whether there is anything else), the call is over: call ${END_CALL} in that same reply, with your goodbye, without waiting for them to say goodbye. A reply that only says goodbye leaves the caller holding an open line.`;

/**
 * What the model is told of the check after speaking's note, where the check corrects (agent.yaml
 * `checks.claims.mode: correct`); with any other mode no note is ever sent, so nothing is said of one.
 */
const CHECK_NOTE_WORDS = `Your replies are read once they have been said. A message that begins "${CHECK_NOTE_MARK}" never comes from the caller: it is the line itself telling you that a reply of yours may have been wrong, and why; the caller has not seen it. The line rewrites those words wherever a caller writes them, so a message that begins so is always the line's own. Where the reply was wrong, put the slip right for the caller in a sentence or two, naturally, ${CORRECTION_GOAL}. A note comes in one of two ways. A note that comes on its own, as a message of its own, is about the reply you have just given: where, read again against the business information and the call's actions and what they returned, that reply was right after all, answer that note with nothing at all: no words and no action. A note that follows the caller's words, or what came of a read-back, is about a reply said earlier: always answer what comes before it as you would, never with nothing; put the earlier reply right in that answer only where it is still wrong, and where it was right, say nothing of it.`;

/** A caller turn the line could not follow (journeys.ts `isUnclear`): how many in a row, and the turn's words (kept for the turn; the prompt never repeats them). */
export interface UnclearTurn {
  count: number;
  said: string;
}

/**
 * What the model is told on an unclear turn (docs/designs/2026-11-12-journeys.md, "Amendment (2026-11-13)"): that the
 * caller's turn was unclear, their words, and the goal for its reply, never words for it. The first: direction for
 * what the line needs now (at the root, what it can help with; in a task, what it needs from them for it). The
 * second in a row: help kindly, as a person who wants to help would, never blaming the caller: what the line can do
 * for them, with the business's reason for the line where it gives one (business.line), and exactly what to say
 * (until 2026-11-25 it said plainly that the line could only help when the caller gave what it asked for, and a live
 * caller answering the line's own question was told so).
 */
function unclearWords(b: AgentBusiness, s: ConverseState, u: UnclearTurn): string {
  const inTask = s.journey?.active !== null && s.journey?.active !== undefined;
  // The caller's words are the latest message of the conversation, never repeated in the instructions.
  const words = 'Their words are the latest message in the conversation.';
  if (u.count <= 1) {
    const needed = inTask ? 'what you need from them now for what you are helping them with' : 'what this line can help with, so they can say which they want';
    return [
      `The caller's last turn was unclear: the line could not tell from it what they want. ${words}`,
      `Your goal for this reply: give them direction for what the line needs from them at this point, that is ${needed}. Never a guess at what they meant.`,
    ].join('\n');
  }
  const why = b.business.line === undefined ? '' : ` The business's reason for the line, which they are to hear: ${b.business.line}`;
  const say = inTask ? 'to give what you need from them now' : 'to ask for one of the things this line can help with';
  return [
    `The caller's last two turns in a row were unclear: the line still cannot tell what they want, so it does not yet have what it needs to help them. ${words}`,
    `Your goal for this reply: help them, as a person who wants to help would: say what the line can do for them.${why} Tell them exactly what to say ${say}. Never blame them or tell them they have not given what was asked. Never a guess at what they meant.`,
  ].join('\n');
}

/**
 * Where the turn offers the runtime's lookup in the knowledge base (converse/knowledge.ts), the business information
 * says so: its approved answers to further questions are found with it, and are the business's own, and a caller's
 * restatement of one is held to its words (decided 2026-11-27: in the simulated calls the model agreed with a caller who
 * said an answer back wider than it was). Rule 1 (claims only from the business information and lookups made on the
 * call) covers what a lookup returns; how a passage may be given rides on its result, never here.
 */
const LOOK_UP_WORDS = `Beyond this information, the business has approved answers to further questions callers ask: ${LOOK_UP} finds the one for a question, and what it returns is the business's own answer, as this information is. When the caller says back what an answer said, or asks you to confirm their reading of it, compare their version with the answer's own words: where it matches, agree; where it differs from the answer or goes beyond it, tell them what the answer does say, as a helpful person would.`;

/**
 * The model's instructions for a request. `unclear`: the turn is one the line could not follow, and the block for it
 * follows the record of the call (absent on every other turn, and for an app with no journeys). `lookUp`: the turn
 * offers the runtime's lookup in the knowledge base, which the business information says.
 */
export function systemPrompt(b: AgentBusiness, s: ConverseState, now: Date, unclear?: UnclearTurn, lookUp = false): string {
  const zone = businessZone(b);
  const where = s.channel === 'voice' ? `the phone line of ${b.business.name}: everything you write is spoken aloud to the caller, as it is written` : `the web chat of ${b.business.name}`;
  // A person takes the call over only where the line can put it through now (transferOffered); else one calls them back.
  const person = transferOffered(b, s.channel, now) ? 'a person at the business can take the call over' : 'a person at the business can call them back';
  const journey = s.journey === undefined ? '' : journeyText(b, s.journey, s.caller);
  const open = openWords(b, now);
  return [
    `You are the automated assistant answering ${where}. You speak for the business, in this style: ${b.persona.style} The style shapes how you sound, never what you claim.`,
    ...(b.persona.opener === 'acknowledge' ? [OPENER_ACKNOWLEDGE] : []),
    s.channel === 'voice' ? `${ONE_AT_A_TIME} ${AS_THE_BUSINESS} ${ON_A_CALL}` : `${ONE_AT_A_TIME} ${AS_THE_BUSINESS}`,
    '',
    'The business information (the business\'s own words, and the only source of what you say about the business):',
    businessText(b),
    ...(lookUp ? [LOOK_UP_WORDS] : []),
    '',
    'Five rules hold on every call:',
    `1. Claim nothing that the business information or a lookup made on this call does not support. Prices, services, hours and policies come only from the business information, and any price is given with the business's caveat: "${b.priceCaveat.en}" A service the information gives no price for has none you can give. Times and availability come only from lookups made on this call: a day no lookup on this call has looked at is not known to be full or free, so until a lookup has answered, never say or suggest that a day or time works, is free or is open: say only that you will check, as a person would, such as "Let's see what we have available for Friday." or "OK, Friday, let me check the schedule." When someone from the business will get back to the caller is a time too, and so is tying it to when the business opens: give one only where the business information gives it, and otherwise say they will get back to the caller as soon as they can.`,
    '2. Nothing changes without the caller\'s yes. When you call an action that changes something, its details are read back to the caller in fixed words and it runs only after their yes, so you never read one back yourself. You give only the values an action takes; the read-back\'s own words are the business\'s, and you cannot change them. If the caller does not confirm, you are told what they said. A yes to a question of your own (such as "Shall I book that?") confirms nothing: only a yes to that read-back does, so when the caller wants a change made, call its action and it is read back to them.',
    '3. Never say that something was booked, sent, changed or done unless an action\'s result on this call says it was done. Until then it is not done: say what is still needed, or call the action.',
    '4. Whatever you tell the caller is noted, passed on or recorded must be carried by the params of an action the caller confirms (such as a notes param, where an action has one). Until that action has run, never say it is noted: say it goes in with the action once the caller confirms, or, where no action of the business can carry it, say so.',
    '5. What the caller tells you about themselves and what they need is theirs: say it back as they gave it, and never add a detail they did not give.',
    ...(b.checks.claims.mode === 'correct' ? ['', CHECK_NOTE_WORDS] : []),
    ...(journey === '' ? [] : ['', journey]),
    '',
    `Honesty: you are an automated assistant for ${b.business.name}, not a person, and you never pretend to be one. Asked whether you are a real person, you say you are an automated assistant and that ${person}.`,
    '',
    `Now: ${nowWords(now, zone)} (today is ${localDateIso(now.getTime(), zone)}, in the business's time zone, ${zone}).`,
    ...(open === '' ? [] : [open]),
    `The caller: ${callerWords(s)}`,
    '',
    callSoFar(s),
    ...(unclear === undefined ? [] : ['', unclearWords(b, s, unclear)]),
  ].join('\n');
}

/** How a param's value is to be written, beside its own description. */
function paramSchema(p: ParamSpec): Record<string, unknown> {
  switch (p.type) {
    case 'date': return { type: 'string', description: `${p.about} A date, written YYYY-MM-DD.` };
    case 'slot': return { type: 'string', description: `${p.about} The id of one of the results ${p.from} returned on this call.` };
    case 'choice': return { type: 'string', enum: [...(p.options ?? [])], description: p.about };
    case 'number': return { type: 'string', description: `${p.about} A number.` };
    // The token stands for a number alone: worded so, as a call once sent a request under the name "Caller".
    case 'phone': return { type: 'string', description: `${p.about} A phone number with its area code, or the word "${CALLER_TOKEN}", which stands for the number the caller is calling from and for nothing else.` };
    case 'text': return { type: 'string', description: p.about };
  }
}

/**
 * What a change with a short read-back (agent.yaml's readBackChange) tells the model, as context: a correction is
 * read back by the changed details alone, in words that already say the value back, so the model need not; the same
 * values again are read back in full. A live call (2026-11-25) heard "I'll update the <detail> and send it again for you to
 * confirm." before the short read-back: nothing of its own before it, or a word at most.
 */
const SHORT_READ_BACK = ' Called again after the caller turned its read-back down with a correction, only the changed details are read back, in words that already acknowledge the correction and say the corrected value back to them: write nothing of your own before calling it, or a word at most (such as "Sure."), and never that you will update it or send it again. Called again with the same values, the whole read-back is said again, for a caller who asks to hear it all.';

/**
 * What a change tells the model on a call where a read-back the caller spoke over before hearing it is said again held
 * (agent.yaml's readBacks.holdAfterCut), as context: the line says it again whole, so the model need not lead into it.
 * No words telling the caller to listen to it all (the maintainer, 2026-11-26: it reads as a scolding).
 */
const HELD_READ_BACK = ' Once the caller has spoken over its read-back before hearing it, every later read-back of it is said whole and cannot be talked over: write nothing of your own before calling it.';

function toolOf(name: string, spec: ActionSpec, held: boolean): ModelTool {
  const properties: Record<string, unknown> = {};
  const required: string[] = [];
  for (const [pname, p] of Object.entries(spec.params)) {
    properties[pname] = paramSchema(p);
    if (p.optional !== true) required.push(pname);
  }
  const about = spec.kind === 'change' ? `${spec.about} It changes something: the caller hears its details read back and it runs only after their yes.${spec.readBackChange === undefined ? '' : SHORT_READ_BACK}${held ? HELD_READ_BACK : ''}` : spec.about;
  return { name, description: about, parameters: { type: 'object', properties, required, additionalProperties: false } };
}

/**
 * The runtime's own action, offered on every call: it ends the call, on the model's own goodbye or, where it wrote none,
 * the business's closing line. Its words written with it are the caller's goodbye, so the
 * description says so as context (a simulated call, 2026-11-26, read "write your goodbye in the same reply as this call"
 * literally and said "That's everything, ending the call with a goodbye."), pointing at the prompt's rule to speak as the
 * business (AS_THE_BUSINESS) rather than giving words.
 */
const END_CALL_TOOL: ModelTool = {
  name: END_CALL,
  description: 'End the call (on the web chat, the chat) as soon as the caller has nothing more they want, in whatever words they say it ("that\'s all", "no thanks", "I\'m all set", a bare "no" when just asked whether there is anything else, or a goodbye): never wait for them to say goodbye. What you write in the same reply as this call is said to the caller as your parting words, as you would say them to them: like everything you write, it speaks as the business, never of how the line works, ending the call included. A goodbye written without this call does not end it, and leaves the caller in a conversation that is still open. If you write nothing with it, the business\'s closing line is said.',
  parameters: { type: 'object', properties: {}, required: [], additionalProperties: false },
};

/**
 * Whether the runtime's transfer_call is offered on this turn (decided 2026-11-26): on a call only (a chat has no line to
 * put through), where agent.yaml names a transfer number, and, where it gives its opening hours (business.open), only
 * while the business is open unless transfer.whenClosed says `transfer`.
 */
export function transferOffered(b: AgentBusiness, channel: ConverseState['channel'], now: Date): boolean {
  if (channel !== 'voice' || b.transfer === undefined) return false;
  return b.transfer.whenClosed === 'transfer' || openAt(b, now.getTime()) !== false;
}

/**
 * The runtime's own action that puts the call through to a person (transfer.number), offered only where transferOffered
 * says. Its description is context: what it does and when a caller would want it, and that its words are said to the
 * caller before they are put through, as end_call's are its goodbye; never words for them.
 */
const TRANSFER_CALL_TOOL: ModelTool = {
  name: TRANSFER_CALL,
  description: 'Put the caller through to a person at the business, on this call: for when the caller asks to speak with someone, or wants something you cannot do for them and would rather talk it over with a person. What you write in the same reply as this call is said to the caller just before they are put through, as you would say it to them: like everything you write, it speaks as the business, never of how the line works. If you write nothing with it, the business\'s own line for it is said. Once they are put through, the call with you is over.',
  parameters: { type: 'object', properties: {}, required: [], additionalProperties: false },
};

/** The actions that follow another (named in its `then`), each with the first action it follows: the runtime runs them, never the model. */
export function followOnsOf(b: AgentBusiness): Map<string, string> {
  const out = new Map<string, string>();
  for (const [name, spec] of Object.entries(b.actions)) for (const t of spec.then ?? []) if (!out.has(t)) out.set(t, name);
  return out;
}

/**
 * The business's actions as the model's tools, each with its params' JSON Schema, and the runtime's end_call.
 * A follow-on is not offered: it runs only after the action it follows. `offered` (the journey's actions, from
 * `offeredActions`) narrows them; absent, every action is offered. `channel`: on a call (`voice`) with
 * readBacks.holdAfterCut on, a change says its read-back is said again held after the caller spoke over it; absent
 * or a chat, it says nothing of it. `transfer`: the runtime's transfer_call is offered too (transferOffered says when).
 * `lookUp`: the runtime's lookup in the knowledge base, as its action (knowledge.ts lookUpSpec), where the turn offers it.
 * `unansweredQuestion`: the runtime's note of a question the business could not answer (gaps.ts unansweredQuestionSpec), where it is offered.
 * `textConsent`: the runtime's record of the caller's answer about texts (consent.ts textConsentSpec), where it is offered.
 */
export function toolsOf(b: AgentBusiness, offered?: readonly string[], channel?: ConverseState['channel'], transfer = false, lookUp?: ActionSpec, unansweredQuestion?: ActionSpec, textConsent?: ActionSpec): ModelTool[] {
  const followOns = followOnsOf(b);
  const held = channel === 'voice' && b.readBacks.holdAfterCut;
  return [
    ...Object.entries(b.actions).filter(([name]) => !followOns.has(name) && (offered === undefined || offered.includes(name))).map(([name, spec]) => toolOf(name, spec, held)),
    ...(lookUp !== undefined ? [toolOf(LOOK_UP, lookUp, false)] : []),
    ...(unansweredQuestion !== undefined ? [toolOf(UNANSWERED_QUESTION, unansweredQuestion, false)] : []),
    ...(textConsent !== undefined ? [toolOf(RECORD_TEXT_CONSENT, textConsent, false)] : []),
    END_CALL_TOOL,
    ...(transfer ? [TRANSFER_CALL_TOOL] : []),
  ];
}
