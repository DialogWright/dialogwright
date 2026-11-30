import { UNANSWERED_QUESTION, UNANSWERED_QUESTION_AUDIT_DEFAULT, type ActionSpec, type AgentBusiness } from './business/schema';
import type { QuestionMap } from '../jev/types';
import type { LookUpRecord } from './knowledge';

/**
 * The runtime's own note of a question the business could not answer (decided 2026-11-27): `unanswered_question`, offered to the
 * agent model on every turn unless agent.yaml's `gaps.note` is off, but never on an unclear turn (turn.ts unansweredQuestionNow). Only the model knows that what it had to answer from
 * did not answer the caller (a lookup that returned a passage that does not say, or a question the business information
 * does not cover with no knowledge base at all), so it says so with this. It records the question for the business to
 * review (`kb:gaps`, the console's Knowledge page), with what the turn's lookups found and the journey the call is in,
 * and does nothing else: nothing is said by it and nothing is passed on during the call. Written beside a reply with
 * nothing else called, the model is asked once more only where the decision model reads the line's words as only saying it
 * will check (ONLY_CHECKING, at agent.yaml's gaps.askAgainAt); otherwise it takes no second round (converse/turn.ts).
 */

/** Its one param: the question the business could not answer, in general terms. */
export const GAP_QUESTION_PARAM = 'question';

/** The most characters the question may have. */
export const GAP_QUESTION_MAX = 300;

/** What the note is, for the model: what it is for, and what it is not (no callback). Context, never words for a reply. */
export const UNANSWERED_QUESTION_ABOUT = 'An internal record the line keeps for the business to review later: a question the caller asked that the business information and the lookups on this call do not answer, or answer only in part. Call it whenever you tell the caller you do not have that answer, in the same reply. It is part of how the line works, so never mention it to the caller: it reaches no one during the call and does nothing for the caller, so a caller who wants an answer still needs a callback note or a person, where the line can offer them.';

/** What the question is, for the model. */
export const GAP_QUESTION_ABOUT = 'The question the business could not answer, written as the question in general terms, without the caller\'s name or any of their details.';

/** What the model is told once a note is recorded: one short fact. */
export const NOTED = 'Recorded for the business to review.';

/**
 * The decision model's question after a round whose only calls are notes written beside its words: whether the line's
 * words this turn only say it is going to check, leaving the caller waiting for the answer (a live call's lead-in, "Let
 * me check on that for you.", left the caller in silence), or give the answer, which includes saying the business has none.
 * Its state is what the caller said this turn (`callerSaid`) and every word the line has said this turn so far
 * (`lineReply`). Decided 2026-11-29: scored on 103 labelled replies (82 from the wheel shop's simulated calls, the live
 * call's, and 20 written to match), it read every pure lead-in that was left hanging at 0.85 or above.
 */
export const ONLY_CHECKING: QuestionMap = {
  onlyChecking: {
    type: 'noul',
    instructions:
      "Read callerSaid and lineReply. lineReply is what a business's line (a phone call or a chat) said to a caller right after the caller said callerSaid, and the caller hears nothing more from the line until they speak again. Does lineReply only say that the line is going to check or look into what the caller asked, without giving them the answer to it?",
    criteria: {
      true: 'The reply only says it will check, look, find out or come back with it, so the caller is still waiting for the answer to what they asked',
      false: 'The reply gives the caller the answer to what they asked, or tells them the business has no answer to it or cannot say, even where it also says it will check or note the question',
    },
  },
};

/** The bar for ONLY_CHECKING where agent.yaml's gaps.askAgainAt says none (decided 2026-11-29, where it was scored). */
export const ASK_AGAIN_AT = 0.85;

/** The bar the model is asked once more at after a notes-only round (gaps.askAgainAt, else ASK_AGAIN_AT); null: never (`off`). */
export function askAgainAt(b: AgentBusiness): number | null {
  const at = b.gaps?.askAgainAt;
  return at === 'off' ? null : at ?? ASK_AGAIN_AT;
}

/** Whether the app has unanswered_question: on unless agent.yaml's `gaps.note` is off (in the gate; offered on every turn but an unclear one). */
export function unansweredQuestionOffered(b: AgentBusiness): boolean {
  return b.gaps?.note !== 'off';
}

/** The note as an action, for the gate, the audit and the trace: a lookup with one text param, recorded as agent.yaml's `gaps.audit` says. */
export function unansweredQuestionSpec(b: AgentBusiness): ActionSpec {
  return {
    about: UNANSWERED_QUESTION_ABOUT,
    kind: 'lookup',
    params: { [GAP_QUESTION_PARAM]: { type: 'text', about: GAP_QUESTION_ABOUT, max: GAP_QUESTION_MAX } },
    audit: { [GAP_QUESTION_PARAM]: b.gaps?.audit?.question ?? UNANSWERED_QUESTION_AUDIT_DEFAULT },
  } as ActionSpec;
}

/** One lookup of the turn as a note keeps it: what came of it, and the topic it read (or, where it read none, the one nominated first). */
export interface GapLookUp {
  outcome: LookUpRecord['outcome'];
  /** The topic the decision model read (a passage returned or withheld). */
  topic?: string;
  /** Where it read none: the topic the retriever nominated first, the nearest. */
  nearest?: string;
}

/** One note, as the trace and the audit record it. */
export interface GapNoteRecord {
  /** The question as recorded (gaps.audit; by its length by default). */
  question: string;
  /** What each of the turn's lookups in the knowledge base found, before the note, in order (none: no lookup was made). */
  lookUps: GapLookUp[];
  /** The journey the call was in (`root` where none is active); absent for an app with no journeys. */
  journey?: string;
}

/** The note of a question recorded as `recorded`, with the turn's lookups so far and the journey. */
export function gapNoteOf(recorded: string, lookUps: readonly LookUpRecord[], journey: string | undefined): GapNoteRecord {
  return {
    question: recorded,
    lookUps: lookUps.map((l): GapLookUp => ({
      outcome: l.outcome,
      ...(l.topic !== undefined ? { topic: l.topic } : l.candidates[0] !== undefined ? { nearest: l.candidates[0].topic } : {}),
    })),
    ...(journey !== undefined ? { journey } : {}),
  };
}

/** A lookup of a note's turn as the audit row lists it, in one line: its outcome, and its topic or the nearest ("answered: care", "none: nearest returns", "none"). */
export function gapLookUpText(l: GapLookUp): string {
  return l.topic !== undefined ? `${l.outcome}: ${l.topic}` : l.nearest !== undefined ? `${l.outcome}: nearest ${l.nearest}` : l.outcome;
}

export { UNANSWERED_QUESTION };
