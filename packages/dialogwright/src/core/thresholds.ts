// Every value here is a PLACEHOLDER until tuned against real Jev fixtures
// Change values here or via `--threshold NAME=VALUE`.

export const DEFAULT_THRESHOLDS = {
  // gate ladder
  // 0.70 → 0.65: "Agent" alone scored 0.67 on jev-1.13.0 once timeOfDay joined the opener's
  // questions; the sweep grid gains that one outcome anywhere from 0.55 to 0.65 and loses none, and declined
  // to move on its own, so this is a judgment step like GATE_INTELLIGIBLE's. The trade: "um" scores 0.66, so
  // a filler now gets the open re-ask instead of being ignored, which costs a caller one rung; "Agent" being
  // ignored until the no-input timer is the worse failure.
  // 0.65 → 0.60 on jev-1.16.0 (2026-12-18, docs/designs/2026-12-18-jev-1.16.md): "Agent" alone scores 0.62,
  // and "um" 0.86 (heard, then refused by GATE_INTELLIGIBLE at 0.01). The clinic's grid peaks at 0.60 (gains
  // "Agent") next to the stub's cliff at 0.50, which the sweep does not step to on its own; at 0.55 a line
  // read 0.55 to 0.60 ("ns-04") is answered rather than ignored. Harbor, the secretary and the utility are
  // unchanged from 0.65 to 0.60. A judgment step, as the one before.
  GATE_ADDRESSED: 0.6,
  // 0.50 → 0.45: "Agent" alone scored 0.49 on jev-1.13.0; the sweep grid is flat from 0.05 to 0.45 (one
  // outcome better, none worse) and the unbounded-plateau rule declined to move it, so this is a judgment step.
  // On jev-1.16.0 "Agent" reads 0.90 and the grid is flat from 0.05 to 0.75: unchanged.
  GATE_INTELLIGIBLE: 0.45,
  GATE_COMPLETE: 0.6,
  GATE_WANTS_HUMAN: 0.7,
  INTENT_ROUTE: 0.7,
  // 0.60 → 0.45 on jev-1.16.0 (2026-12-18, the sweep's own move, plateau 0.40 to 0.50): 1.16 reads a plain
  // request lower than 1.13 did when it names a detail with it ("My appointment with Dr. Chen",
  // confirm_appointment 0.51 against none 0.42), so the line asked the caller to confirm what they had just
  // said. Gains that line in the clinic and its like in Harbor ("cs-14"), loses none in any app. The band
  // the line confirms in (from INTENT_EXPLICIT to here) is narrower: 1.16's readings are sharper, and a form
  // reads its request back before anything is done.
  INTENT_IMPLICIT: 0.45,
  INTENT_EXPLICIT: 0.4,
  INTENT_SWITCH: 0.85,
  // A priority intent (IntentDef.priority): read at this or more, it is acted on this turn, over the
  // form in hand, a pending confirmation, side speech and words read as unintelligible (gates.ts,
  // priorityIntent). Under INTENT_SWITCH because a priority intent is one whose miss costs more than a
  // wrong switch (an emergency waiting two questions, against a caller put through to a person they
  // did not need), and above INTENT_ROUTE because it overrides gates a plain route never does. The first
  // trial recording read its emergency mid-form at 0.91 to 0.95, and at 0.82 to 0.83 when spoken half
  // aside ("hold on, the wall just started giving way"), which INTENT_SWITCH would miss. Read only by
  // an app that marks an intent priority; an intent may name a threshold of its own.
  PRIORITY_INTENT: 0.8,
  GATE_INTENT_MARGIN: 0.15,
  GATE_FRUSTRATION_HIGH: 0.6,
  // question redesign
  INTENT_TENTATIVE: 0.5,
  INTENT_CHANGE: 0.6,
  // final confirm
  SLOT_CHANGE: 0.6,
  // A yes to a form's summary that also gives new or changed words for a text slot the summary read
  // back (the type's `<slot>Changed` question, asked only there): at this or more, the turn's words are
  // added after the words on file and the summary is read again; under it, the yes accepts them (live
  // findings item 28; the maintainer's decision, 2026-10-14: a model question rather than words). The
  // level of SLOT_DETECT and SLOT_CHANGE, which it stands beside.
  SUMMARY_WORDS_CHANGED: 0.6,
  INTENT_SECOND: 0.6,
  // slots
  SLOT_DETECT: 0.6,
  SLOT_CHOICE_FILL: 0.55,
  SLOT_CHOICE_CONFIRM: 0.45,
  SLOT_CHOICE_MARGIN: 0.15,
  // a description several records share (a record slot: "the Hyundai", two bookings for it): each record
  // the model gives this much counts as one the words fit, and when no one record is chosen but those
  // together reach SLOT_CHOICE_CONFIRM, the slot asks which of the two likeliest (a live chat, 2026-10-18:
  // 0.46 and 0.15 for two bookings of one car, none at 0.39, asked the same question three times).
  SLOT_CHOICE_SHARED: 0.15,
  SLOT_HELP: 0.6,
  // a bare name (a `name` slot's bareAnswer): right after the name question, a short answer is the name
  // given when the model's span for it reaches NAME_BARE_SPAN and its yes-or-no that a name was given is
  // not a confident no (at least NAME_BARE_GIVEN). A live call read "Jordan Avery" at 0.41 and its span
  // at 0.74, and was asked again; the span floor sits above SLOT_DETECT since the yes-or-no is overruled.
  NAME_BARE_GIVEN: 0.2,
  NAME_BARE_SPAN: 0.7,
  // knowledge: a topic slot with `disambiguate` asks which of two topics when the model's top two are
  // both topics it may fill and closer than this (slots/topic/fill.ts)
  KB_TOPIC_MARGIN: 0.15,
  // knowledge: a section of an approved document answers a question no topic does when the model reads
  // that it says what the caller asked at this or above (kb.yaml documents; slots/topic/fill.ts).
  // 0.60 → 0.55 (the maintainer's decision, 2026-10-17): on Harbor's handbook the right section read 0.56
  // to 0.93 on its own question (the explanation of benefits the 0.56, missed at 0.60); a second section
  // reads up to 0.59 where it says some of the same (a new card: the app's digital card), at most two kept
  KB_SECTION_ANSWERS: 0.55,
  // knowledge: a line of the chosen sections (a table's row, a list's item) is said in place of an answer from
  // documents that cannot be worded when the model reads that it says what the caller asked at this or above
  // (forms.yaml answers.documents.onFail: lines; render/turn.ts); the section's bar, as it is the same reading
  KB_LINE_ANSWERS: 0.55,
  // knowledge: a question asked with the request that no topic answers is held as the slot's not-found reply
  // only at this or above (slots/topic/fill.ts): a held reply says nothing was found, so it must be sure the
  // caller asked something (a bare "coverage" read unanswered 0.55 against none 0.40, Harbor, 2026-10-17)
  KB_UNANSWERED: 0.65,
  // knowledge: with kb.yaml documents.followUpWording `continued` (the default), a question is worded and judged with the
  // caller's earlier one only where the model reads it as continuing it at this or above (slots/topic/fill.ts).
  // Low, as the reading runs low on a follow-up that names something of its own ("what about acupuncture?"):
  // on a booklet's 56 follow-ups and 53 questions that stand on their own after another, 0.2 kept the earlier
  // question for 49 follow-ups and left it off 49 of the others (0.5: 34 and 52), 2026-10-21
  KB_FOLLOW_UP: 0.2,
  // confirmations and menus
  CONFIRM_YES: 0.7,
  CONFIRM_NO: 0.7,
  MENU_NUMBER: 0.7,
  // injection screen: sensitive on purpose: a false positive costs one reprompt
  SCREEN_FIRE: 0.5,
  // retry policy
  MAX_ATTEMPTS: 3,
  // stub and client
  STUB_SHARPNESS: 0.9,
  JEV_TIMEOUT_MS: 1500,
  // With the screen separate (ScreenMode, core/screen.ts; unused inline, where the screen rides in
  // perception's request): how long a turn waits for the screen once perception has answered. The two go out
  // together and the screen's question is the smaller, so it is nearly always back first; a screen
  // later than this is not waited for (it fails open, screen.error 'screen late'). Fixed, not swept.
  SCREEN_GRACE_MS: 300,
  JEV_PRICE_PER_MTOK: 0.042,
} as const;

export type ThresholdName = keyof typeof DEFAULT_THRESHOLDS;
/** The engine's thresholds, and beside them any the app names (App.thresholds), read by name. */
export type Thresholds = { -readonly [K in ThresholdName]: number } & Readonly<Record<string, number>>;

export function withOverrides(overrides: Partial<Thresholds>): Thresholds {
  return { ...DEFAULT_THRESHOLDS, ...overrides };
}

/**
 * `t` with the app's own thresholds (App.thresholds) under it: a name `t` already holds (an override)
 * keeps its value, and the rest take the app's defaults. `t` itself for an app without any.
 */
export function withAppThresholds(t: Thresholds, own: Readonly<Record<string, number>> | undefined): Thresholds {
  return own ? { ...own, ...t } : t;
}

/** One `NAME=VALUE` override: an engine threshold's name, or one of `own` (the app's, App.thresholds). */
export function parseOverride(spec: string, own?: Readonly<Record<string, number>>): Partial<Thresholds> {
  const parts = spec.split('=');
  if (parts.length !== 2) throw new Error(`bad threshold override: ${spec}`);
  const [name, raw] = parts;
  if (!name) throw new Error(`bad threshold override: ${spec}`);
  if (!Object.hasOwn(DEFAULT_THRESHOLDS, name) && !(own && Object.hasOwn(own, name))) throw new Error(`unknown threshold: ${name}`);
  if (!raw || !raw.trim()) throw new Error(`bad threshold value: ${spec}`);
  const value = Number(raw);
  if (Number.isNaN(value)) throw new Error(`bad threshold value: ${spec}`);
  return { [name]: value } as Partial<Thresholds>;
}

/**
 * Slack for comparing a model's probability to a threshold. The probabilities arrive as decimals and
 * are sometimes summed or subtracted (a margin), so a value that is 0.4 on paper can be
 * 0.39999999999999997 in a double and would fail a 0.4 gate it meets. Far below any difference the
 * model's two-decimal probabilities can express.
 */
export const THRESHOLD_EPSILON = 1e-9;

/** Whether `value` reaches `threshold` (value >= threshold), allowing for floating-point rounding. */
export function atLeast(value: number, threshold: number): boolean {
  return value >= threshold - THRESHOLD_EPSILON;
}
