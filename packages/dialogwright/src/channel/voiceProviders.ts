/**
 * The phone carriers the engine has a voice provider for (src/server/voice/registry.ts), by id. A
 * plain list, so an app's YAML (voice.locales.<tag>.voices) is checked against it without loading
 * any server code; the registry is typed by it, so the two cannot drift apart.
 */
export const VOICE_PROVIDER_IDS = ['twilio', 'telnyx'] as const;

export type VoiceProviderId = (typeof VOICE_PROVIDER_IDS)[number];

/** The provider a call that names none is on: the unprefixed paths' (server/voice/registry.ts LEGACY_PROVIDER), from before providers. */
export const LEGACY_VOICE_PROVIDER: VoiceProviderId = 'twilio';

/**
 * Who may talk over a line the agent is saying (BARGE_IN), as the relay element's `interruptible`
 * takes it: `any` (speech or a keypress), `speech` only, `dtmf` (a keypress) only, or `none`.
 */
export const BARGE_IN_MODES = ['any', 'speech', 'dtmf', 'none'] as const;

export type BargeIn = (typeof BARGE_IN_MODES)[number];

/**
 * What a final prompt whose speech started while a line the caller could not interrupt by speech was
 * still playing is taken as (SPEECH_OVER_LINE, server/adapter.ts): `take`, an answer like any other, as
 * before it existed; `unless-miss`, the turn runs, and one that would be a miss is set aside as side
 * speech is (core/turn.ts); `ignore`, no turn runs for it. A key is never affected, nor a chat.
 */
export const SPEECH_OVER_LINE_MODES = ['take', 'unless-miss', 'ignore'] as const;

export type SpeechOverLine = (typeof SPEECH_OVER_LINE_MODES)[number];

/**
 * SPEECH_OVER_LINE's default (the maintainer's decision, 2026-11-08): someone who has not heard the
 * whole question cannot have got it wrong yet, only right early. `take` restores the old behaviour.
 */
export const DEFAULT_SPEECH_OVER_LINE: SpeechOverLine = 'unless-miss';

/**
 * The barge-in values each carrier's relay element takes. Twilio's ConversationRelay `interruptible`
 * takes none, dtmf, speech and any (true and false are older aliases of any and none); Telnyx's
 * `<ConversationRelay>` takes the same four (its reference lists none, any, speech, dtmf, with true
 * and false as aliases). A carrier added later that takes fewer lists only those, and a BARGE_IN it
 * does not take is refused at startup (bargeInRefusal) instead of being ignored.
 */
export const BARGE_IN_SUPPORT: Readonly<Record<VoiceProviderId, readonly BargeIn[]>> = {
  twilio: BARGE_IN_MODES,
  telnyx: BARGE_IN_MODES,
};

/**
 * The message for the first enabled carrier that does not take `mode`; null when every one does.
 * `support` is the table to read, BARGE_IN_SUPPORT unless a test gives another; `name` the variable
 * that set it (BARGE_IN, or a carrier's own, BARGE_IN_<CARRIER>).
 */
export function bargeInRefusal(mode: BargeIn, ids: readonly string[], support: Readonly<Record<string, readonly BargeIn[]>> = BARGE_IN_SUPPORT, name = 'BARGE_IN'): string | null {
  for (const id of ids) {
    const takes = Object.hasOwn(support, id) ? support[id]! : BARGE_IN_MODES;
    if (!takes.includes(mode)) {
      return `${name}=${mode} is not supported by the voice provider ${id} (it takes ${takes.join(', ')}); use one of those, or take ${id} out of VOICE_PROVIDERS`;
    }
  }
  return null;
}

/**
 * BARGE_IN_TWILIO and BARGE_IN_TELNYX: a carrier's own barge-in, over BARGE_IN for its calls alone. A
 * carrier may need its own (Telnyx's support advised turning barge-in off while a fault of theirs was
 * open, 2026-10, while Twilio kept it on). The variable of each carrier, by its id.
 */
export const BARGE_IN_CARRIER_VARS: Readonly<Record<VoiceProviderId, string>> = {
  twilio: 'BARGE_IN_TWILIO',
  telnyx: 'BARGE_IN_TELNYX',
};

/**
 * The barge-in a carrier's calls have: its own (BARGE_IN_<CARRIER>, `byCarrier`) when set, else the
 * server's (BARGE_IN, `base`), else any, as the engine always connected.
 */
export function bargeInOfCarrier(providerId: string | undefined, base: BargeIn | undefined, byCarrier: Readonly<Partial<Record<string, BargeIn>>> | undefined): BargeIn {
  // A call that names no carrier is on the legacy one (Twilio's unprefixed paths), as everywhere else.
  const id = providerId ?? LEGACY_VOICE_PROVIDER;
  const own = byCarrier !== undefined && Object.hasOwn(byCarrier, id) ? byCarrier[id] : undefined;
  return own ?? base ?? 'any';
}

/**
 * Twilio ConversationRelay's documented TTS providers (Twilio docs, <ConversationRelay> ttsProvider):
 * what TTS_PROVIDER, and a Twilio voice written as { voice, provider } in app.yaml, may name.
 */
export const TWILIO_TTS_PROVIDERS = ['Google', 'Amazon', 'ElevenLabs'] as const;

/**
 * The recognizer the server writes for the app's default locale on each carrier when nothing sets one
 * (server/config.ts: TWILIO_TRANSCRIPTION_PROVIDER and TWILIO_SPEECH_MODEL unset, TELNYX_TRANSCRIPTION_PROVIDER
 * and TELNYX_SPEECH_MODEL unset): Deepgram flux on Twilio, as the start document always had; on Telnyx none,
 * Telnyx's own default.
 */
export const TWILIO_DEFAULT_RECOGNIZER = { provider: 'Deepgram', model: 'flux' } as const;
export const DEFAULT_RECOGNITION: Readonly<Record<VoiceProviderId, Readonly<{ provider?: string; model?: string }>>> = {
  twilio: TWILIO_DEFAULT_RECOGNIZER,
  telnyx: {},
};

/**
 * Speech models known to hear English only, by provider (lower case), each model as the carriers name it
 * (lower case). The one place this list is kept; `pnpm check`, `pnpm diagnose` and the server warn of a
 * language other than English heard by one (channel/speechLanguages.ts englishOnlyHearings).
 * - `deepgram` `flux`: Twilio's ConversationRelay names Deepgram's Flux `flux` (its speechModel), the
 *   engine's default since before languages, and this repository has always called it a model for English
 *   (the guide's 13.1 and 13.3, server/http.ts). On a live Twilio call (2026-10-13) a Spanish language heard
 *   with it failed: "Error connecting to Deepgram Flux". Telnyx's list of its speech models
 *   (developers.telnyx.com/docs/voice/stt/models, read 2026-11-10) names Deepgram's `flux` English only, and
 *   `flux-multi` as hearing ten languages, Spanish among them.
 * TO CHECK (docs/live-checks.md check 16): this list has not been read against Deepgram's own table of
 * models and the languages each hears (Telnyx's list confirms flux alone, above); do that before relying on it, and add a model only
 * from its provider's own documentation, saying where. A model missing here is never warned of.
 */
export const ENGLISH_ONLY_MODELS: Readonly<Record<string, readonly string[]>> = {
  deepgram: ['flux'],
};

/**
 * A speech recognizer's provider or model name, as a carrier's start document takes it (Twilio's
 * `transcriptionProvider` and `speechModel`, Telnyx's the same): letters, digits,
 * dots, hyphens and underscores, starting with a letter or digit ("Deepgram", "nova-3-general").
 */
export const RECOGNIZER_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/**
 * END_AFTER_PLAYBACK: whether a turn that ends the call holds its `end` frame until the lines before it
 * have played (server/adapter.ts). `auto` (the default) holds it on a carrier that drops what it has not
 * yet said when `end` comes (VoiceProvider.endDropsSpeech: Telnyx); `on` on every carrier; `off` on none,
 * the lines and the `end` sent together.
 */
export const END_AFTER_PLAYBACK_MODES = ['auto', 'on', 'off'] as const;
export type EndAfterPlayback = (typeof END_AFTER_PLAYBACK_MODES)[number];

/** END_PLAYBACK_MAX_MS unless set: the longest an `end` is held, whatever the lines are estimated to take. */
export const DEFAULT_END_PLAYBACK_MAX_MS = 15_000;

/**
 * END_PLAYBACK_FACTOR and END_PLAYBACK_MARGIN_MS unless set: on a call whose carrier reports its playback,
 * the `end` waits for the report that the lines finished, up to their estimate (playbackEstimateMs) times
 * the factor, plus the margin, before it goes anyway: a report that never comes must not hold a call open,
 * and the ceiling must not cut a line that is still playing. The estimate is rough (2.5 words a second),
 * and a slow voice takes longer: on a live Telnyx call (2026-10-13) a goodbye estimated at 6.1 s was still
 * playing when the ceiling of the time (the estimate and 2 s, the factor 1) sent the `end` at 8.1 s, and
 * the caller lost the end of it. Twice the estimate holds for a voice at half the estimated pace; the
 * ceiling is only reached when no report comes, so the cost is a little silence before the hang-up, and
 * END_PLAYBACK_MAX_MS still bounds it.
 */
export const DEFAULT_END_PLAYBACK_FACTOR = 2;
export const DEFAULT_END_PLAYBACK_MARGIN_MS = 2_000;
/** END_PLAYBACK_FACTOR's range: at least the estimate itself, at most ten times it. */
export const END_PLAYBACK_FACTOR_RANGE = { min: 1, max: 10 } as const;
/** END_PLAYBACK_MARGIN_MS's largest value. */
export const MAX_END_PLAYBACK_MARGIN_MS = 60_000;

/**
 * On a call whose carrier reports nothing of its playback, what is added to the lines' estimate before
 * the `end` goes: the carrier's time to begin speaking a line it has just been sent.
 */
export const END_PLAYBACK_LEAD_MS = 500;

/**
 * NO_INPUT_AFTER_SPEECH_MS unless set: on a carrier that reports the caller's voice (Telnyx's clientSpeaking,
 * VoiceProvider.readEvent), how long after the caller stops speaking the no-input wait gives the carrier's
 * transcript to arrive before a silence turn may run, when the wait would otherwise have run out sooner.
 * Telnyx's transcript came about a second after the last report of the caller speaking on a live call
 * (2026-10-05); 2.5 s covers that with room, and is short enough after a cough with no transcript.
 */
export const DEFAULT_NO_INPUT_AFTER_SPEECH_MS = 2_500;

/**
 * KEY_WAIT_MS unless set: after a key pressed at an offer that takes a yes or a no only (the consent to
 * text for the whole call too), how long the server waits for the next key before the keys are taken
 * as one answer (core/turn.ts keyBurstPending): a 1 alone is a yes, a 2 alone a no, a number keyed in
 * full neither. Two seconds is the usual inter-digit wait of a phone menu: long enough between the
 * keys of a number keyed by hand, short enough that a caller who pressed 1 is not left waiting.
 */
export const DEFAULT_KEY_WAIT_MS = 2_000;

/**
 * The least KEY_WAIT_MS may be: under it the wait could run out between two keys of a number keyed by
 * hand, and each key would be settled alone, its first a yes or a no and the rest the next question's.
 */
export const MIN_KEY_WAIT_MS = 300;

/**
 * RESUME_AFTER_PAUSE_MS unless set: on a carrier that reports the caller's voice, the longest pause in a
 * caller's speech that still leaves them not finished (server/adapter.ts, a caller who came back in). A
 * recognizer ends a prompt at a short pause (Telnyx's about 0.8 s after the caller stops), and a caller
 * pausing for a second or two in the middle of an address or a number is normal: on a live call
 * (2026-10-05) the caller came back in 1.68 s after they stopped, and their address was split in two. A
 * pause this long or shorter, before they come back in or while they go on, keeps it one utterance.
 */
export const DEFAULT_RESUME_AFTER_PAUSE_MS = 2_000;

/**
 * RESUME_INTO_REPLY_MS unless set: on a carrier that reports the caller's voice, the latest after the reply
 * to their last prompt went out that a caller coming back in is still taken as not finished. An answer to
 * the reply cannot start before the caller has heard some of it (Telnyx begins playing a line about 65 ms
 * after it is sent, and a question takes seconds); on live calls (2026-10-05) callers came back in 24 ms
 * and 696 ms after the reply went out.
 */
export const DEFAULT_RESUME_INTO_REPLY_MS = 1_000;

/**
 * MIN_SPEECH_MS unless set (the maintainer's decision, 2026-11-10): on a carrier that reports the caller's
 * voice, how long a run of their reported speech (a start to its stop) must last to count as the caller
 * coming back in over a reply (RESUME_AFTER_PAUSE_MS, RESUME_INTO_REPLY_MS) and as the start of the speech a
 * final prompt carries (SPEECH_OVER_LINE), and, on an agent app's call, as a cut-in on the line's reply (2026-12-08,
 * server/voice/converseRuntime.ts: words that come make a shorter run speech all the same). A shorter run is a blip:
 * noise the recognizer drops. On a live
 * Telnyx call made on speakerphone with a television on (call 60), the television gave about 25 blips of 57
 * to 240 ms over a 6 s question, and the first, 280 ms into it, joined the answer said after the question to
 * the words before it. The callers who came back in on 2026-10-05 spoke 343 ms and more before their first
 * pause. 0 counts every start, as before.
 */
export const DEFAULT_MIN_SPEECH_MS = 300;

/**
 * SPURIOUS_INTERRUPT_WINDOW_MS unless set: on a carrier that reports the caller's voice, how recently
 * before a carrier's `interrupt` the caller must have been heard (starting or stopping speaking) for it to
 * be their barge-in (server/adapter.ts, a spurious interrupt). Telnyx's interrupt came 0.30 s after the
 * caller was heard starting on a live call (2026-10-05), and its endpointing ends a prompt about 0.8 s
 * after the caller stops: 700 ms covers the first with room, and is shorter than the gap a reply to a
 * final prompt always leaves after the caller stopped, so a carrier's barge-in on the reply with no new
 * speech is not taken as the caller's.
 */
export const DEFAULT_SPURIOUS_INTERRUPT_WINDOW_MS = 700;

/**
 * INCOMPLETE_WAIT_MS unless set: on a carrier that reports the caller's voice, the longest the reply to a
 * final prompt the model reads as unfinished is held for the caller to go on (server/adapter.ts, a reply
 * held). On live Telnyx calls (2026-10-05) callers who had not finished came back in 24 ms, 518 ms and
 * 696 ms after the reply to their fragment went out (0.23 s to 0.89 s after its prompt came): 1000 ms
 * covers them, and is RESUME_INTO_REPLY_MS's default, past which a caller is taken as answering the reply
 * anyway.
 */
export const DEFAULT_INCOMPLETE_WAIT_MS = 1_000;
