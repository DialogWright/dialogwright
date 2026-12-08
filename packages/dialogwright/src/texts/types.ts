import type { AnswerMap, QuestionMap } from '../jev/types';
import type { ConsentRule, TextKeys, TextLimits } from './record';

/**
 * Texts (SMS and MMS): a capability the server gives an app's code, neutral to any app
 * (docs/designs/2026-11-08-texting.md; the guide's 13.17). The engine sends and receives; whether a text
 * is sent at all, to whom and in what words is the app's: a text to a caller goes through a tool, which
 * the gate holds to the app's policy (policy.yaml, or agent.yaml's actions for an agent app, for its consent), and a text
 * that comes in is handed to the app's own hook (AppCode.onText).
 *
 * - **Sending.** A tool (ToolContext.texts) and the incoming hook (TextContext.texts) send with
 *   `texts.send({ to, body, media? })`, through the carrier TEXT_PROVIDER names, absent where the server has
 *   no sender (TEXT_FROM unset): an app
 *   then prints what it would have sent, as before. Each text is recorded in the audit (`text_sent`: the
 *   number by its last four, the body by its length, the media by their count, the provider's message id
 *   and status) and, on a call, in the turn's trace (TraceRecord.texts).
 * - **Receiving.** `POST /messages/<provider>` (`twilio`, `telnyx`), its signature checked as that
 *   carrier's voice webhooks' are; the number texted picks the app, as a call's number does under a host. The message is
 *   recorded (`text_received`: from by its last four, the media by their count; no media is fetched) and
 *   handed to App.onText. The engine answers the provider with nothing to send (no auto-reply).
 *
 * A provider is one adapter (TextProvider): Twilio's Messages API (texts/twilio.ts) and Telnyx's Messaging
 * API (texts/telnyx.ts), each by fetch, chosen by TEXT_PROVIDER (texts/settings.ts).
 */

/** A text an app sends: the number (E.164, or ten digits read as +1), the words, and media to attach by URL. */
export interface OutgoingText {
  /** The number it goes to: E.164 ("+15555550177"), or ten digits of a North American number ("5555550177"). */
  readonly to: string;
  /** The words, as the app wrote them (a fixed line: an app never sends a generated one to a caller). */
  readonly body: string;
  /**
   * Media to attach, by public URL (an MMS): the provider fetches each; the engine downloads nothing. A
   * photo a caller texted in is forwarded by passing its URL (IncomingText.media) here.
   */
  readonly media?: readonly string[];
  /**
   * The write's key (ToolContext.idempotencyKey): a text sent again with the same key on this server is
   * not sent twice; the first receipt is returned, marked `repeat`. Absent, every send is sent. On Telnyx
   * the key also reaches the provider, which holds it account-wide for 24 hours: as a hash of the text with
   * it (the numbers, the key, the words and the media: texts/telnyx.ts telnyxIdempotencyKey), so the same
   * text sent again after a restart is sent once and no other text is taken for it.
   */
  readonly key?: string;
}

/** What a provider said of a text it took: its message id and its status ("queued", "accepted"), or `failed`. */
export interface TextReceipt {
  /** The provider's message id (Twilio's "SM...", Telnyx's a UUID), null where it took none (a failure before it answered). */
  readonly id: string | null;
  /**
   * The provider's status as it answered, `failed`, `limited` (refused by the sender's abuse limits before
   * it reached the provider) or `no-consent` (refused before them: TEXT_CONSENT is required and the
   * number's latest consent is not granted); on Telnyx also `pending` (a text with this key still being
   * sent: not sent again) and `duplicate` (a text Telnyx took before under this key: not sent again),
   * neither a failure.
   */
  readonly status: string;
  /** Why it failed, safe to record (the provider's error code and message, never a key or the body). */
  readonly error?: string;
  /** The text was sent before under the same key (OutgoingText.key), and not sent again. */
  readonly repeat?: true;
}

/** A provider's adapter: it sends one text from a number, and never throws (a failure is a receipt with `failed`). */
export interface TextProvider {
  /** The provider's id ("twilio", "telnyx"), as the audit and the log name it. */
  readonly id: string;
  send(text: OutgoingText & { readonly from: string }): Promise<TextReceipt>;
}

/** What an app's code sends with: the server's provider, from the app's number, each text recorded. */
export interface Texts {
  send(text: OutgoingText): Promise<TextReceipt>;
}

/** A medium a text came with: the provider's URL for it, and its content type ("image/jpeg"). */
export interface IncomingMedia {
  readonly url: string;
  readonly contentType: string;
}

/** A text that came in, as the provider's webhook gave it. */
export interface IncomingText {
  /** The provider's message id (Twilio's "SM...", Telnyx's a UUID). */
  readonly id: string;
  /** The number it came from (E.164), whole: the app's code decides what it keeps of it. */
  readonly from: string;
  /** The number it was sent to (E.164): the business's, which picked the app. */
  readonly to: string;
  /** The words, as sent ("" for a photo alone). */
  readonly body: string;
  /** The media it came with, by the provider's URL, in order; the engine fetches none. */
  readonly media: readonly IncomingMedia[];
  /** The provider's id ("twilio", "telnyx"). */
  readonly provider: string;
}

/** What App.onText is given beside the message: the sender, the app's settings and its systems. Only a tool (ToolContext.texts) and this hook text: an app's other hooks text through a gated tool. */
export interface TextContext {
  /** The sender, from the app's number; absent where the server has none (TEXT_FROM unset). */
  readonly texts?: Texts;
  /** One of the app's own settings, by name (as AppContext.env). */
  env(name: string): string | undefined;
  /**
   * The app's systems (App.systems' `sys`), the same the server's calls use, so a request a call made can
   * be found by the number it texts from. The app's own code reads them; no tool runs and the gate is not
   * asked, as nothing here is done for a caller on a call.
   */
  readonly sys: unknown;
  /** The time, ms since the epoch. */
  readonly nowMs: number;
  /**
   * Asks the decision model typed questions about the text (a yes or no, a choice, a score: the same
   * questions a turn asks), never by matching its words. See TextDecide.
   */
  readonly decide: TextDecide;
}

/**
 * The decision model asked about a text that came in (TextContext.decide; texts/decide.ts): `questions`,
 * by id, as a turn's are written (`{ accepts: { type: 'noul', instructions: '...' } }`), the model sent the
 * text's words, how many media it came with, and `about`, what the app says the text answers (the line it
 * last texted, say), by name. The same client the app's calls ask (JEV_CLIENT; a test's stub or recording,
 * never a model in a test), within JEV_TIMEOUT_MS. Resolves to the answers by id (read them with `noulValue`,
 * `isChoice`), or null where the model gave none (an error, the time out): the app decides what it does
 * then. Each asking is recorded in the app's audit beside the message (`text_decision`: the questions by
 * id, each answer, the client, the time it took, its tokens; never the words, and only the names of `about`).
 * The engine puts no limit on how often a hook asks: an app that asks on every text that comes in lets anyone
 * who can text the number run up model calls, so ask only where the app expects an answer.
 */
export type TextDecide = (questions: QuestionMap, about?: Readonly<Record<string, string>>) => Promise<AnswerMap | null>;

/** A text as it is recorded (the audit's text_sent and text_received, TraceRecord.texts): no number whole, no words. */
export interface TextRecord {
  readonly direction: 'sent' | 'received';
  /** The other party's number by its last four ("...0177"). */
  readonly number: string;
  /** The body's length, in characters. */
  readonly bodyLength: number;
  /** How many media it carried. */
  readonly media: number;
  /** The provider's message id, null where there is none. */
  readonly id: string | null;
  /** The provider's status ("queued", "received"), or `failed`. */
  readonly status: string;
  /** Why a send failed, as the receipt says it. */
  readonly error?: string;
  /** A send not made again for its key (OutgoingText.key). */
  readonly repeat?: true;
  /** Media a text that came in carried at URLs that are not the provider's own, dropped, never handed on (twilio.ts parseTwilioMessage, telnyx.ts parseTelnyxMessage). */
  readonly mediaDropped?: number;
  /** A text that came in to a number no app texts from or is reached by: recorded in the server's own audit, handed to no app. */
  readonly unrouted?: true;
  readonly provider: string;
}

/** What a run sends texts with (RunOptions.texts). */
export interface TurnTexts {
  readonly provider: TextProvider;
  readonly from: string;
  readonly keys: TextKeys;
  /** The sender's abuse limits (texts/record.ts TextLimits); absent, none (a test's). */
  readonly limits?: TextLimits;
  /** The consent rule (texts/record.ts ConsentRule); absent, none: TEXT_CONSENT off. */
  readonly consent?: ConsentRule;
}
