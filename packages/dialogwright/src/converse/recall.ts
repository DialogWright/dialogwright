/**
 * A returning caller (docs/designs/2026-12-08-returning-callers.md): the app's own code is asked, once, on the start
 * turn and before the greeting, what its records hold about the number calling (ConverseApp.recall). What it returns
 * fills a returning greeting (agent.yaml `lines.greetingReturning`, `lines.greetingReturningAfterHours`), said word for
 * word, and its `about` is kept on the call (ConverseState.caller.recalled) and told to the model on every request. The
 * app decides who counts as recent, what is remembered and when a number is forgotten; the engine only asks. A recall
 * never proves who is speaking: it recognises a phone, not a person, and caller ID is never an identity factor.
 */

/** What the app's records hold about the number calling: the values a returning greeting is filled with, and what the model is told. */
export interface CallerRecall {
  /** By placeholder name, the values a returning greeting says (each one line; a value that is empty or has a line break counts as none). */
  values: Record<string, string>;
  /** What the records say, for the model, in the app's own words: only what the model may see, as an action's result is. */
  about: string;
}

/** What the app's recall is asked with: the number calling (whole), the channel, the time and the app's settings by name. */
export interface RecallQuery {
  number: string;
  /** The call's own id: the same as an action's `ctx.callId` and the call's record (its trace's sessionId). */
  callId: string;
  channel: 'voice' | 'chat';
  now: Date;
  env(name: string): string | undefined;
}

/** The app's recall: null where its records hold nothing about the number (or its own setting has it off). */
export type CallerRecallFn = (q: RecallQuery) => Promise<CallerRecall | null>;

/** How long the app's recall may take before the greeting is said without it, by default (ConverseDeps.recallTimeoutMs). */
export const RECALL_TIMEOUT_MS = 1000;

/** A returning greeting's placeholder: `{name}`, the name a lowercase identifier. */
export const RECALL_PLACEHOLDER = /^[a-z][a-zA-Z0-9]*$/;

/** What came of asking: the recall (null where nothing is known, or it failed), and how it failed where it did. */
export type RecallOutcome = { recall: CallerRecall | null; failed?: 'error' | 'timeout'; error?: string };

/**
 * Asks the app's recall, within `timeoutMs`: a recall that throws (or rejects) or is not in by then is as if nothing
 * were known, with how it failed. What it returns is taken in its shape only: `values` kept where each is a string,
 * `about` where it is a string; anything else returned (or a non-object) is nothing known.
 */
export async function askRecall(fn: CallerRecallFn, q: RecallQuery, timeoutMs: number): Promise<RecallOutcome> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<'late'>((resolve) => {
    timer = setTimeout(() => resolve('late'), timeoutMs);
  });
  try {
    const asked = Promise.resolve().then(() => fn(q));
    // A recall that rejects after the timeout is nobody's to catch: kept quiet here.
    asked.catch(() => {});
    const got = await Promise.race([asked, late]);
    if (got === 'late') return { recall: null, failed: 'timeout' };
    return { recall: recallOf(got) };
  } catch (e) {
    return { recall: null, failed: 'error', error: e instanceof Error ? e.message : String(e) };
  } finally {
    clearTimeout(timer);
  }
}

/** A recall as the line takes it, or null where what came back is not one. */
function recallOf(got: unknown): CallerRecall | null {
  if (typeof got !== 'object' || got === null) return null;
  const r = got as { values?: unknown; about?: unknown };
  const values: Record<string, string> = {};
  if (typeof r.values === 'object' && r.values !== null) {
    for (const [k, v] of Object.entries(r.values)) if (typeof v === 'string') values[k] = v;
  }
  return { values, about: typeof r.about === 'string' ? r.about : '' };
}

/** The placeholders a line names, in order (`{name}`), as written. */
export function recallPlaceholders(line: string): string[] {
  return [...line.matchAll(/\{([^{}]*)\}/g)].map((m) => m[1]!);
}

/**
 * A returning greeting filled with the recall's values, or null where a placeholder it names has no value of one line
 * (a string, trimmed not empty, with no line break): then the greeting as it would have been is said. Each value is
 * said trimmed.
 */
export function fillReturning(line: string, values: Record<string, string>): string | null {
  let missing = false;
  const filled = line.replace(/\{([^{}]*)\}/g, (_m, name: string) => {
    const v = Object.hasOwn(values, name) ? values[name] : undefined;
    const value = typeof v === 'string' ? v.trim() : '';
    if (value === '' || /[\r\n\u2028\u2029]/.test(value)) {
      missing = true;
      return '';
    }
    return value;
  });
  return missing ? null : filled;
}
