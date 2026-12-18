import { hoursProblems, isOpen, type HoursSchedule } from '../core/hours';
import { defaultTimeZone } from '../core/localDate';
import type { Seen } from './actions';
import type { AgentBusiness } from './business/schema';
import type { PendingReadBack } from './confirm';
import type { ModelMessage } from './model/types';

/**
 * What a converse call keeps between turns (docs/designs/2026-11-11-agent-runtime.md, "The conversation
 * loop"): the conversation as the model is sent it, the read-back waiting for the caller's answer, what
 * each lookup returned on this call, the failed turns and each action's refusals, and what is known of
 * the caller. It is plain data, so a session store can save it and a restart resume the call.
 */
export interface ConverseState {
  kind: 'converse';
  v: 1;
  appId: string;
  callId: string;
  channel: 'chat' | 'voice';
  /** The conversation: the caller's words, the replies and fixed lines said, the tool calls and their results. */
  messages: ModelMessage[];
  /** A change read back and waiting for the caller's yes, or null. */
  pending: PendingReadBack | null;
  /** Each lookup's latest results on this call, by its name. */
  seen: Seen;
  /** Turns the model failed (an error, a timeout, an empty reply) that ended with the recovery line. */
  failures: number;
  /** The gate's refusals on this call, by action. */
  refusals: Record<string, number>;
  /**
   * The number the caller is calling from (whole: only tools get it whole), the account it is recognised as, and what
   * the app's records hold about it (`recalled`: the about of the app's recall on the start turn, converse/recall.ts),
   * told to the model on every request. Absent `recalled` (nothing known, or a state saved before it was kept): none.
   */
  caller: { number?: string; account?: string | null; recalled?: string };
  /** The next turn's index in the trace. */
  turnIndex: number;
  /**
   * The check after speaking's note for a reply read as wrong while a read-back waited for the caller's yes
   * (docs/designs/2026-11-11-claims-check.md): it could not be sent then, so it goes with the next message the
   * model is sent, after that message's own content, and is taken out of here once sent. Absent (as in a state
   * saved before it was kept): no note waits. A call that ends first drops it.
   */
  carriedNote?: string;
  /**
   * The changes that ran on this call, in order: each with its read-back as the caller confirmed it and what it
   * and its follow-ons returned, the line's own record of what has been done, told to the model on every
   * request. Absent (as in a state saved before it was kept): none ran.
   */
  done?: DoneChange[];
  /**
   * Where the call is among the business's journeys. Absent: the app has no journeys, or the state was saved
   * before them (a field not in the shape loads as absent).
   */
  journey?: JourneyState;
  /**
   * The change whose read-back the caller last turned down, cut into or could not be read on (its `notConfirmed`
   * outcome), so the call never ends with it unsent unasked: the model's first end_call while it is kept is refused,
   * and it is let go then. Taken out when the caller confirms a read-back of that action. Absent (as in a state saved
   * before it was kept): none.
   */
  unsent?: UnsentChange;
  /**
   * The last read-back of a change the caller heard (readBackHeard) and did not confirm: its action and the values
   * it was read with, so a call of that action again with a correction is read back by its changed values alone
   * (agent.yaml's readBackChange; confirm.ts changedParams). A read-back not heard leaves the one kept before it.
   * Taken out when a read-back of its action is confirmed or withdrawn, when the caller says they no longer want it,
   * or when the journey no longer offers its action. Absent (as in a state saved before it was kept): none.
   */
  heardReadBack?: HeardReadBack;
  /**
   * On a call, by action, the last read-back of each change the caller did not hear (they cut in before
   * READ_BACK_HEARD_AT of it, or spoke as it began), with the values it was read with: every later read-back of that
   * action is read back held (agent.yaml's readBacks.holdAfterCut), kept apart for each change, so two changes
   * interleaved keep theirs. `held`: a held read-back of it has been said. Kept only where the setting is on. An action's entry is taken out when a read-back of it is confirmed or
   * withdrawn, when the caller says they no longer want it, or when the journey no longer offers it. Absent (as in a
   * state saved before it was kept): none.
   */
  unheardReadBacks?: Record<string, UnheardReadBack>;
  /**
   * Where agent.yaml records a caller's answer about texts (texts.consent.record: on), the digits of each of the caller's
   * turns on this call, in order: a number the agent model gives record_text_consent must be among them
   * (consent.ts numberSaidByCaller). Absent (as in a state saved before it was kept): none.
   */
  callerDigits?: string[];
  /**
   * On a call, the say line said after a consent record (texts.consent.say): the record's id and the line as sent. The
   * caller's next turn records whether they heard it (the audit's `consent_said`), and takes it out. Absent: none waits.
   */
  consentSaid?: { id: string; text: string };
  /**
   * How the call ended: the closing line, a handoff to a person (the model failed past limits.failuresPerCall), put
   * through to a person on the caller's request (the runtime's transfer_call), or the caller left. Absent while it goes on.
   */
  ended?: 'closing' | 'handoff' | 'transfer' | 'left';
  /**
   * With `ended: transfer`, who put the call through: the model's transfer_call on the caller's request, or the handoff
   * after the model failed past limits.failuresPerCall (decided 2026-11-26). Absent otherwise.
   */
  transferBy?: 'request' | 'handoff';
}

/** Where a call is among the journeys: the one the turn is in (null: the root), its phase, the one set aside and those done. */
export interface JourneyState {
  /** The journey the turn is in, or null at the root. */
  active: string | null;
  /** after: its completing action ran; its information stays, its changes are withdrawn. */
  phase: 'working' | 'after';
  /** Set aside by a switch; at most one. */
  paused: string | null;
  /** Journeys whose completing action ran on this call, in order. */
  done: string[];
  /** Turns in a row the line could not follow (docs/designs/2026-11-12-journeys.md, "Amendment (2026-11-13)"). Absent: none. */
  unclear?: number;
}

/** A change read back and not confirmed: its action (its read-back is in the conversation, and holds values the trace masks). */
export interface UnsentChange {
  action: string;
}

/** A read-back the caller heard and did not confirm: its action, and its values as the call carried them. */
export interface HeardReadBack {
  action: string;
  params: Record<string, string>;
}

/** A read-back the caller did not hear (kept by its action): its values as the call carried them, and whether a held one has been said for it. */
export interface UnheardReadBack {
  params: Record<string, string>;
  held?: true;
}

/** A change that ran on the call: its action, its read-back as said and confirmed, and what it and each follow-on returned (`<action>: <result>`). */
export interface DoneChange {
  action: string;
  readBack: string;
  results: string[];
  /**
   * What the change carried, as the model is told it: each of its action's params with its value (`<param>: <value>`),
   * a phone number by its last four, an empty one as nothing; so a detail it did not carry is never said to be noted.
   * Absent (a change recorded before it was kept): not told.
   */
  carried?: string[];
}

export function newConverseState(o: { appId: string; callId: string; channel: 'chat' | 'voice'; callerNumber?: string; account?: string | null }): ConverseState {
  return {
    kind: 'converse',
    v: 1,
    appId: o.appId,
    callId: o.callId,
    channel: o.channel,
    messages: [],
    pending: null,
    seen: {},
    failures: 0,
    refusals: {},
    caller: { ...(o.callerNumber !== undefined ? { number: o.callerNumber } : {}), account: o.account ?? null },
    turnIndex: 0,
  };
}

/**
 * The one zone a converse call's dates are in: the business's (agent.yaml `business.timezone`), else the
 * server's, else UTC. The day the arguments are checked against, the gate's today, the prompt's date and
 * the calendar's today all come from it.
 */
export function businessZone(b: AgentBusiness): string {
  return b.business.timezone ?? (defaultTimeZone() || 'UTC');
}

/** The business's opening hours (agent.yaml `business.open`) as a schedule in its zone; null where it gives none. */
export function openSchedule(b: AgentBusiness): HoursSchedule | null {
  const open = b.business.open;
  return open === undefined ? null : { timezone: businessZone(b), weekly: open.weekly, ...(open.closed !== undefined ? { closed: open.closed } : {}) };
}

/**
 * A business's opening hours, in agent.yaml `business.open`'s shape: day names (mon ... sun) or ranges of them
 * (mon-fri) to lists of HH:MM-HH:MM ranges in 24-hour time, and the dates (YYYY-MM-DD) it is closed all day, in
 * the business's time zone. What an app's own hours return (defineConverseApp's `hours`).
 */
export interface OpenHours {
  weekly: Record<string, string[]>;
  closed?: string[];
  /** The hours in the business's own words, in place of agent.yaml's `business.hours` (what the model may say of them). */
  said?: string;
}

/**
 * An app's own opening hours, asked on every turn (synchronously, so a turn never waits on them): the hours an owner
 * keeps where the app's code reads them (its own page, its settings), or null to keep agent.yaml's `business.open`.
 */
export type ConverseHoursFn = () => OpenHours | null;

/**
 * The business for one turn with the app's own hours (ConverseDeps.hours) in place of agent.yaml's `business.open`,
 * where they are given and valid in the business's zone (core/hours.ts hoursProblems, as agent.yaml's are checked).
 * Null keeps agent.yaml's; hours that throw or are not valid keep agent.yaml's too, and say why (`problem`), for the
 * server's log: never the call's failure.
 */
export function businessWithHours(b: AgentBusiness, hours: ConverseHoursFn): { business: AgentBusiness; problem?: string } {
  let got: unknown;
  try {
    got = hours();
  } catch (e) {
    return { business: b, problem: `the app's hours failed: ${e instanceof Error ? e.message : String(e)}` };
  }
  if (got === null) return { business: b };
  const o = (typeof got === 'object' && got !== null ? got : {}) as { weekly?: unknown; closed?: unknown; said?: unknown };
  const problems = hoursProblems({ timezone: businessZone(b), weekly: o.weekly as Record<string, string[]>, ...(o.closed !== undefined ? { closed: o.closed as string[] } : {}) });
  const first = problems[0];
  if (first !== undefined) return { business: b, problem: `the app's hours are not valid: ${first.path.join('.')} ${first.message}` };
  const weekly = Object.fromEntries(Object.entries(o.weekly as Record<string, string[]>).map(([day, ranges]) => [day, [...ranges]]));
  const open = { weekly, ...(o.closed !== undefined ? { closed: [...(o.closed as string[])] } : {}) };
  const said = typeof o.said === 'string' && o.said.trim() !== '' ? { hours: o.said.trim() } : {};
  return { business: { ...b, business: { ...b.business, open, ...said } } };
}

/** Whether the business is open at `nowMs`; undefined where agent.yaml gives no opening hours. */
export function openAt(b: AgentBusiness, nowMs: number): boolean | undefined {
  const schedule = openSchedule(b);
  return schedule === null ? undefined : isOpen(schedule, nowMs);
}
