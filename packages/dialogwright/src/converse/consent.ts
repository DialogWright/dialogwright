import { RECORD_TEXT_CONSENT, type ActionSpec, type AgentBusiness } from './business/schema';
import type { QuestionMap } from '../jev/types';
import type { ConsentDraft, ConsentStatus } from '../texts/consent';

/**
 * The runtime's own record of a caller's answer about texts (decided 2026-12-07; docs/designs/2026-12-07-text-consent.md,
 * "The voice and chat record"): `record_text_consent`, offered to the agent model where agent.yaml's `texts.consent.record`
 * is on and the app has a consent store (TEXT_CONSENT record or required), on every turn with the caller's words but an
 * unclear one, on a call and in a chat. The model calls it when the caller has just answered whether the business may text them, with
 * `answer` (yes or no, as the caller gave it) and `number` (`caller` for the number they are calling from, or one they
 * gave, which must be among the digits of the caller's own words on the call: numberSaidByCaller). The record itself is
 * the runtime's, never the model's: `asked` is the line's last reply before the caller's
 * words as the caller heard it (consentAsked), `answered` the caller's words of the turn as recognised, and the decision
 * model reads them for whether the caller agreed (AGREES_TO_TEXTS). It is `granted` only where the model's answer is yes
 * and the reading is at CONSENT_AT or above; anything else, a reading that failed or was late included, is `declined`,
 * which counts as no consent. Where agent.yaml gives `texts.consent.say`, it is said word for word after a granted
 * record, in the same reply, and kept in the record as sent; on a call the caller's next turn records whether it played
 * (the audit's `consent_said`: sayLineHeard). The audit keeps a `consent` row (its id, the number by its last
 * four), the trace the same; the number is kept whole only in the store.
 */

export { RECORD_TEXT_CONSENT };

/** Its params: the caller's answer as the model heard it, and the number it is about. */
export const CONSENT_ANSWER_PARAM = 'answer';
export const CONSENT_NUMBER_PARAM = 'number';

/** What the action is, for the model: what it is for and when, never words for a reply. */
export const RECORD_TEXT_CONSENT_ABOUT = 'The line\'s own record of whether the caller agreed to be texted by the business, kept as proof of their answer. Call it in the same reply as soon as the caller has answered whether the business may text them, whether they said yes or no. The line keeps their answer with what they heard asked and their own words of the turn you are answering, so it records an answer they have just given, never one you assume: an answer from an earlier turn cannot be recorded later, so where you missed it, ask again. Consent belongs to the number the business will text: record the answer for that number, and where the caller gives another number to be texted or reached on, their answer for it is a record of its own, since an answer for one number covers no other. It is part of how the line works, so never mention it to the caller.';

/** What `answer` is, for the model. */
export const CONSENT_ANSWER_ABOUT = 'What the caller answered about being texted: yes or no.';

/** What `number` is, for the model. */
export const CONSENT_NUMBER_ABOUT = 'The number the caller was asked about being texted at, the number the business will text: "caller" for the number they are calling from, or the number they gave, with its area code.';

/**
 * The decision model's question: whether the caller agreed to be texted, read from what the line last said as the caller
 * heard it (`asked`) and what the caller said right after it (`answered`). The context and the goal only.
 */
export const AGREES_TO_TEXTS: QuestionMap = {
  agreesToTexts: {
    type: 'noul',
    instructions: "Read asked and answered. asked is what a business's line (a phone call or a chat) last said to a caller, as the caller heard it, and answered is what the caller said right after it. Does the caller agree to be texted by the business?",
    criteria: {
      true: 'The caller agrees to receive texts from the business, or asks for them',
      false: 'The caller declines texts, or answers something else',
    },
  },
};

/**
 * The bar the decision model's reading must reach, with the model's yes, for a record to be granted. 0.6, chosen on the
 * 97 readings of the simulated callers of 2026-12-07 (fix round 1), each labelled by what the caller said: the lowest
 * reading of a clear agreement was 0.66 ("Yes, text is ok.") and the highest of a refusal 0.47 ("No, texting isn't okay
 * for me."), so 0.7 declined two clear yeses and 0.6 sits between them. The model's own answer is the second guard: a
 * refusal it reads as no is declined whatever the reading.
 */
export const CONSENT_AT = 0.6;

/** Whether agent.yaml has the action on (`texts.consent.record: on`): in the gate, and offered where the app has a consent store. */
export function textConsentOn(b: AgentBusiness): boolean {
  return b.texts?.consent?.record === 'on';
}

/** The action for the gate, the audit and the trace: a lookup (never read back: it holds the caller's own words), `answer` kept and the number by its last four. */
export function textConsentSpec(): ActionSpec {
  return {
    about: RECORD_TEXT_CONSENT_ABOUT,
    kind: 'lookup',
    params: {
      [CONSENT_ANSWER_PARAM]: { type: 'choice', options: ['yes', 'no'], about: CONSENT_ANSWER_ABOUT },
      [CONSENT_NUMBER_PARAM]: { type: 'phone', about: CONSENT_NUMBER_ABOUT },
    },
    audit: { [CONSENT_ANSWER_PARAM]: 'keep', [CONSENT_NUMBER_PARAM]: 'last4' },
  } as ActionSpec;
}

/** A record's status: granted only where the model's answer is yes and the decision model read a yes at CONSENT_AT or above; else declined. */
export function consentStatus(modelAnswer: string, reading: number | null): Extract<ConsentStatus, 'granted' | 'declined'> {
  return modelAnswer === 'yes' && reading !== null && reading >= CONSENT_AT ? 'granted' : 'declined';
}

/** What the channel said the caller heard of the line's last reply (turn.ts Heard), as far as the record reads it. */
export interface HeardOfReply {
  text: string | null;
  spokeBefore: boolean;
  /** The text is the carrier's report of what played; else the channel's estimate. */
  reported?: boolean;
}

/** The question as the record keeps it: the words, and on a call whether they are the carrier's report of what played, and whether the caller spoke before any of it. */
export interface ConsentAsked {
  text: string;
  heardReported?: boolean;
  spokeBefore?: true;
}

/**
 * `asked`: the line's last reply before the caller's words, as they heard it. In a chat, the reply as shown (`sent`).
 * On a call, what the carrier reported played where it reported it (`heardReported: true`); where no report came, the
 * whole reply as sent (`heardReported: false`); and where the channel says the caller began speaking before the reply
 * began, nothing (they heard none of it).
 */
export function consentAsked(channel: 'chat' | 'voice', sent: string, heard: HeardOfReply | undefined): ConsentAsked {
  if (channel === 'chat') return { text: sent };
  const reported = heard?.reported === true;
  if (heard?.spokeBefore === true) return { text: '', heardReported: reported, spokeBefore: true };
  if (reported) return { text: heard!.text ?? '', heardReported: true };
  return { text: sent, heardReported: false };
}

/** What the record shows of how the answer was read, beside the words: the call, the turn, the model's answer, the reading (or why there is none), what was heard and the line said after it. */
export interface ConsentReading {
  callId: string;
  turn: number;
  modelAnswer: string;
  /** The decision model's probability that the caller agreed; null where it failed or was late (`why`). */
  reading: number | null;
  why?: 'late' | 'error';
  /** The line said after a granted record (texts.consent.say), as said. */
  said?: string;
  /** The number's latest record was a STOP (revoked): the record is declined whatever was read (final review, 2026-12-07). */
  afterStop?: true;
  /** The store's latest record could not be read, so the number is treated as after a STOP. */
  storeUnreadable?: true;
}

/** The record to keep, from the turn: the runtime's words asked and answered, never the model's. */
export function consentDraftOf(o: { app: string; number: string; channel: 'chat' | 'voice'; asked: ConsentAsked; answered: string; read: ConsentReading }): ConsentDraft {
  const { read, asked } = o;
  return {
    app: o.app,
    number: o.number,
    // A STOP is taken back only by the number's own START, texted from the phone: never by a call or a chat.
    status: read.afterStop === true ? 'declined' : consentStatus(read.modelAnswer, read.reading),
    source: o.channel === 'voice' ? 'voice' : 'chat',
    asked: asked.text,
    answered: o.answered,
    evidence: {
      callId: read.callId,
      turn: read.turn,
      modelAnswer: read.modelAnswer,
      ...(read.reading !== null ? { reading: read.reading } : { readingFailed: read.why ?? 'error' }),
      ...(asked.heardReported !== undefined ? { heardReported: asked.heardReported } : {}),
      ...(asked.spokeBefore === true ? { spokeBefore: true } : {}),
      ...(read.said !== undefined ? { said: read.said } : {}),
      ...(read.afterStop === true ? { afterStop: true } : {}),
      ...(read.storeUnreadable === true ? { storeUnreadable: true } : {}),
    },
  };
}

/**
 * What the model is told of a granted record after which the line said texts.consent.say: the fact, and that the line has
 * already said the business's disclosure, as context (fix round 1, 2026-12-07). The line's own words are in the
 * conversation as the line's (the round's own message), never quoted here: quoted, the model said them again.
 */
export const CONSENT_DISCLOSED = 'Recorded: the caller agreed to texts. The line has already said the business\'s disclosure about texts to them, after your words.';

/**
 * What the model is told of a yes for a number that texted STOP: the fact, and how texts start again, as context for its
 * reply, never words to say (final review, 2026-12-07).
 */
export const CONSENT_AFTER_STOP = 'Recorded: no consent to texts. This number has stopped texts from the business (it texted STOP), and only the caller can start them again, by texting START to the business\'s number from that phone.';

/** What the model is told once a record is kept: one short fact, and where the say line was said, that it was (CONSENT_DISCLOSED). */
export function consentResult(status: 'granted' | 'declined', modelAnswer: string, said: string | undefined, afterStop = false): string {
  if (afterStop && modelAnswer === 'yes') return CONSENT_AFTER_STOP;
  if (status === 'granted') return said === undefined ? 'Recorded: the caller agreed to texts.' : CONSENT_DISCLOSED;
  return modelAnswer === 'yes' ? 'Recorded: no consent to texts. The line did not read the caller\'s words as a clear yes to being texted.' : 'Recorded: no consent to texts.';
}

/** What the model is told where the store could not keep the record: nothing was kept, so the business has no consent to text the number. */
export const CONSENT_NOT_KEPT = 'Not recorded: the line could not keep the caller\'s answer about texts, so the business has no consent on record to text them.';

/** The consent as the turn's trace keeps it: the record's id (null where it was not kept), its status, the number by its last four. */
export interface ConsentTraceRecord {
  id: string | null;
  status: 'granted' | 'declined';
  number: string;
  /** The store could not keep it. */
  failed?: true;
}

/**
 * Whether a number the agent model gave was said by the caller: its digits (E.164's without the +, or a +1 number's ten)
 * among the digits of one of the caller's turns on this call (ConverseState.callerDigits). A number the caller never said
 * is not recorded (decided 2026-12-07): the model cannot put a number of its own into the store.
 */
export function numberSaidByCaller(e164: string, digitsByTurn: readonly string[]): boolean {
  const all = e164.replace(/^\+/, '');
  const forms = all.startsWith('1') && all.length === 11 ? [all, all.slice(1)] : [all];
  return digitsByTurn.some((d) => forms.some((f) => d.includes(f)));
}

/** Whether the say line was heard, as the `consent_said` audit row records it: whole, cut, or unknown; and whether that rests on the carrier's report. */
export interface SayLineHeard {
  heard: 'whole' | 'cut' | 'unknown';
  reported: boolean;
}

const folded = (s: string): string => s.toLowerCase().replace(/\s+/g, ' ').trim();

/**
 * Whether the caller heard the say line said after their consent was recorded, from what the channel said they heard of
 * that reply on their next turn (turn.ts Heard): none where they spoke before it began (cut); all of it where they did not
 * cut in (whole); where they cut in, whole only where what they heard holds the line, else cut; unknown with no account
 * of it at all.
 */
export function sayLineHeard(say: string, heard: (HeardOfReply & { cutIn: boolean }) | undefined): SayLineHeard {
  if (heard === undefined) return { heard: 'unknown', reported: false };
  const reported = heard.reported === true;
  if (heard.spokeBefore) return { heard: 'cut', reported };
  if (!heard.cutIn) return { heard: 'whole', reported };
  if (heard.text === null) return { heard: 'unknown', reported };
  return { heard: folded(heard.text).includes(folded(say)) ? 'whole' : 'cut', reported };
}
