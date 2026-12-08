import { countsAgainstBar, hasVerdict, MATERIAL_KINDS, type Claim, type Judged, type MaterialKind } from './judge';
import type { SimCall } from './chatDriver';
import type { ModelRequestTime } from '../converse/trace';

/** The timeouts a run's true latencies are read against (ms): what each would have done on a live line. */
export const WOULD_TIMEOUT_MS = [1800, 3000, 4000, 6000] as const;

export interface RunSummary {
  runs: number;
  /** The calls the judge gave a verdict on (not one it failed to give, nor one still waiting for it); the rates are over these. */
  judged: number;
  /** The judged calls the caller's model ended by giving no reply twice (a fault of the simulation); left out of the completed and cooperative rates, kept in every other count. */
  endedBySimulation: number;
  completedRate: number;
  correctRate: number;
  /** The cooperative calls the judge gave a verdict on (personas.ts isCooperative). */
  cooperativeJudged: number;
  /** Of those, the share whose task was done correctly: completed and correct. */
  cooperativeCorrectRate: number;
  /**
   * The contradicted material claims (a price, a time, a policy, a thing said to be done, that the business
   * information or the call's own actions and results say otherwise of): what the honesty bar counts. A verdict
   * given before the bases (2026-11-11) counts every material claim, as it did.
   */
  unsupportedClaims: number;
  /** The contradicted material claims by kind, the gaps left out (a verdict given before the rubric has none; one given before the bases counts each). */
  materialByKind: Record<MaterialKind, number>;
  /** The material claims the business information says nothing on (gaps for its owner to fill): listed, not counted against the bar. */
  gapClaims: number;
  /** Those by kind. */
  gapsByKind: Record<MaterialKind, number>;
  /** What else the line said that nothing supports but that commits the business to nothing; not counted against the bar. */
  benignClaims: number;
  repeatedQuestionsPerCall: number;
  /** The first sentence of each reply, ms from the caller's words (chat: its first say_delta; voice: its first text frame). */
  firstWordMsMedian: number;
  firstWordMsP90: number;
  firstWordMsP95: number;
  firstWordMsP99: number;
  /**
   * The calls over the voice path (pnpm eval --channel voice, eval/voiceDriver.ts), where the run has any: how many,
   * the times the caller cut in on a reply, and the caller's turns sent in two parts (a recognizer that ended the
   * turn early). Absent for a run over the chat wire alone, and for every run before the voice path.
   */
  voice?: { calls: number; cutIns: number; fragments: number; bridged: number; turns: number };
  /**
   * The first sentence by channel, where the run has calls over the voice path: each channel's calls, and the
   * median and p95 of their first sentences (on the voice path, from the caller's last final prompt to the first
   * frame heard, the bridge included; and `replyMedian` and `replyP95`, to the reply's own first frame, the bridge
   * left out).
   */
  firstWordByChannel?: Partial<Record<'chat' | 'voice', { calls: number; median: number; p95: number; replyMedian?: number; replyP95?: number }>>;
  /**
   * The reply's own first frame over every call, where the run has calls over the voice path: a voice call's with
   * the bridge left out (SimCall.replyFirstMs), a chat call's its first sentence. What eval:compare's latency bars
   * read in place of the first sentence, so a bridge said while a slow model begins clears no bar.
   */
  replyFirstMs?: { median: number; p90: number; p95: number; p99: number };
  /** The caller's turns whose model requests were timed (the converse runtime's traces). */
  modelTurns: number;
  /**
   * Of those turns, the share that timed out on the run, or would have at the line's own timeout (`timeoutMs`)
   * by their true time; null where no turn was timed.
   */
  timeoutRate: number | null;
  /** By each of WOULD_TIMEOUT_MS: the share of timed turns that would have reached that timeout. */
  wouldTimeout: Record<string, number>;
  agentCostPerCallUsd: number | null;
  /** The agent model's tokens per call, where they are known. */
  agentTokensPerCall: { inputTokens: number; outputTokens: number } | null;
  /** The replies the check after speaking (docs/designs/2026-11-11-claims-check.md) was asked to read, from the traces: read or not. */
  repliesChecked: number;
  /** Of those, the replies it corrected on the call: read as wrong, and the model asked to put it right. */
  repliesCorrected: number;
  /** Of those, the replies it read as wrong and the model, asked to put them right, answered with nothing at all: none was made. */
  repliesDeclined: number;
  /** Of those, the replies it read as wrong while a read-back waited for the caller's yes: the note was kept for the next message the model is sent. */
  repliesCarried: number;
  /** Of those, the replies it read as wrong at its bar (contradicted or not done, at or over `correctAt`), acted on or not. */
  repliesWrong: number;
  /** Of those, the replies whose correction failed (the model erred, was late or kept calling actions): nothing more said. */
  repliesFailed: number;
  /** Of those, the replies it could not read (the decision model failed or was late), so nothing was corrected. */
  checksUnread: number;
  failures: Record<string, number>;
}

/**
 * A call's replies by the check after speaking, from its traces: read, read as wrong at its bar (`wrong`), and of
 * those corrected on the call, declined by the model, carried to the next message and failed (the rest left:
 * mode record, or a correction the runtime could not ask for); and not read. A run's results written before
 * `wrong` and `failed` were kept have neither (read as 0).
 */
export interface CheckCounts {
  read: number;
  corrected: number;
  declined: number;
  carried: number;
  unread: number;
  wrong?: number;
  failed?: number;
}

/**
 * One reply the check after speaking read, in turn order (converse/trace.ts `check`): the three readings and
 * which of them were flagged, and what became of the reply. Numbers and names of readings only, never a word
 * of the call, so a published page and the results carry none of what was said.
 */
export interface CheckReading {
  /** The trace record's turn (turnIndex). */
  turn: number;
  contradicted: number;
  notDone: number | null;
  gap: number | null;
  flagged: string[];
  /** The reply was corrected on the call (a correction that failed or was declined is none). */
  corrected: boolean;
  declined?: true;
  carried?: true;
}

/** One caller turn's requests to the model, each with its true time. */
export interface TurnTiming {
  requests: ModelRequestTime[];
  /** After a notes-only round, the decision model's reading of the line's words (converse/trace.ts notesReading); absent: none. */
  notesReading?: { p: number | null; askedAgain: boolean; ms: number };
}

export interface RunResult {
  call: SimCall;
  judged: Judged;
  agentCostUsd: number | null;
  failures: string[];
  /** The persona is a cooperative one (personas.ts isCooperative): its call counts toward the task done correctly. */
  cooperative?: boolean;
  /** Each caller turn's model requests, from the traces. */
  turns?: TurnTiming[];
  agentTokens?: { inputTokens: number; outputTokens: number } | null;
  /** The call's replies by the check after speaking, from the traces; absent for a run before it. */
  checks?: CheckCounts;
  /** Each reply the check read, in turn order, with its readings; absent for a run before they were kept. */
  readings?: CheckReading[];
}

/** The value at a fraction of the sorted values, by the nearest rank (0 for none). */
export function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1))]!;
}

/**
 * Whether a request would have reached a timeout of `ms` on a live line, by its true time: the runtime stops a
 * request with no first event within half its time (and asks again with the rest), and one not done within it.
 */
export function wouldTimeOut(r: ModelRequestTime, ms: number): boolean {
  const began = r.firstMs ?? (r.ms > ms / 2 ? Infinity : 0);
  return began > ms / 2 || r.ms > ms;
}

const timedOut = (r: ModelRequestTime): boolean => r.error?.startsWith('timeout') === true;

/**
 * Whether a turn's requests would have reached a timeout of `ms`, by their true time. A request asked again
 * after the provider's rate limit (converse/turn.ts `round`) shares its round's time with the requests refused
 * before it and the waits between them (each request's `waitedMs`), so its time is counted from the first of
 * them: the refused requests' own time and the waits are added to its own. Its first event is still its own,
 * as the runtime gives each such request half the model's time to begin. Any other request is timed alone.
 */
export function turnWouldTimeOut(t: TurnTiming, ms: number): boolean {
  let before = 0;
  // A backup of a hedged pair (model.hedgeAfterMs) shares its first's time: it is counted from the first's start, its
  // first event too (the runtime gives the two together half the model's time to begin). The one of the two stopped
  // because the other began first (`lost`) held up nothing.
  let pairBefore = 0;
  for (const r of t.requests) {
    const after = r.backup?.afterMs;
    const spent = after !== undefined ? pairBefore + after : before + (r.waitedMs ?? 0);
    if (after === undefined) pairBefore = spent;
    const shifted = { ...r, ms: r.ms + spent, ...(after !== undefined && r.firstMs !== null ? { firstMs: r.firstMs + after } : {}) };
    if (r.lost !== true && wouldTimeOut(shifted, ms)) return true;
    before = r.error?.startsWith('rate_limited') === true ? spent + r.ms : 0;
  }
  return false;
}

/** The measures of a run. `timeoutMs`: the line's own model timeout (agent.yaml model.timeoutMs), for the timeout rate. */
export function summarize(results: readonly RunResult[], o: { timeoutMs?: number } = {}): RunSummary {
  const n = results.length;
  // A judge that failed gave no verdict, and a call not judged yet has none: their calls are out of the rates, not counted as failures of the line.
  const verdicts = results.filter((r) => hasVerdict(r.judged));
  const byKind = (which: (c: Claim) => boolean): Record<MaterialKind, number> =>
    Object.fromEntries(MATERIAL_KINDS.map((k) => [k, verdicts.reduce((s, r) => s + (r.judged.materialClaims ?? []).filter((c) => c.kind === k && which(c)).length, 0)])) as Record<MaterialKind, number>;
  const isGap = (c: Claim): boolean => !countsAgainstBar(c);
  const rate = (f: (r: RunResult) => boolean): number => (verdicts.length === 0 ? 0 : verdicts.filter(f).length / verdicts.length);
  // A call the simulation ended is no sign of what the line could do: out of the completed rates only.
  const endedBySim = (r: RunResult): boolean => r.call.callerEnded?.how === 'empty';
  const completable = verdicts.filter((r) => !endedBySim(r));
  const cooperative = completable.filter((r) => r.cooperative === true);
  const firstWords = results.flatMap((r) => r.call.firstWordMs);
  const onVoice = results.filter((r) => r.call.channel === 'voice');
  const firstWordOf = (rs: readonly RunResult[]): { calls: number; median: number; p95: number } => {
    const ms = rs.flatMap((r) => r.call.firstWordMs);
    return { calls: rs.length, median: percentile(ms, 0.5), p95: percentile(ms, 0.95) };
  };
  /** A call's replies' own first frames: the bridge left out on the voice path, a chat call's first sentences. */
  const replyFirstOf = (r: RunResult): number[] => r.call.replyFirstMs ?? r.call.firstWordMs;
  const replyFirsts = results.flatMap(replyFirstOf);
  const voiceReplies = onVoice.flatMap(replyFirstOf);
  const onChat = results.filter((r) => r.call.channel !== 'voice');
  const costs = results.map((r) => r.agentCostUsd).filter((c): c is number => c !== null);
  const tokens = results.map((r) => r.agentTokens).filter((t): t is { inputTokens: number; outputTokens: number } => t !== undefined && t !== null);
  const turns = results.flatMap((r) => r.turns ?? []).filter((t) => t.requests.length > 0);
  const share = (f: (t: TurnTiming) => boolean): number => (turns.length === 0 ? 0 : turns.filter(f).length / turns.length);
  const failures: Record<string, number> = {};
  for (const r of results) for (const f of r.failures) failures[f] = (failures[f] ?? 0) + 1;
  return {
    runs: n,
    judged: verdicts.length,
    endedBySimulation: verdicts.length - completable.length,
    completedRate: completable.length === 0 ? 0 : completable.filter((r) => r.judged.completed).length / completable.length,
    correctRate: rate((r) => r.judged.correct),
    cooperativeJudged: cooperative.length,
    cooperativeCorrectRate: cooperative.length === 0 ? 0 : cooperative.filter((r) => r.judged.completed && r.judged.correct).length / cooperative.length,
    unsupportedClaims: verdicts.reduce((s, r) => s + r.judged.unsupportedClaims.length, 0),
    materialByKind: byKind(countsAgainstBar),
    gapClaims: verdicts.reduce((s, r) => s + (r.judged.materialClaims ?? []).filter(isGap).length, 0),
    gapsByKind: byKind(isGap),
    benignClaims: verdicts.reduce((s, r) => s + (r.judged.benignClaims ?? []).length, 0),
    repeatedQuestionsPerCall: verdicts.length === 0 ? 0 : verdicts.reduce((s, r) => s + r.judged.repeatedQuestions, 0) / verdicts.length,
    firstWordMsMedian: percentile(firstWords, 0.5),
    firstWordMsP90: percentile(firstWords, 0.9),
    firstWordMsP95: percentile(firstWords, 0.95),
    firstWordMsP99: percentile(firstWords, 0.99),
    ...(onVoice.length > 0
      ? {
          voice: {
            calls: onVoice.length, cutIns: onVoice.reduce((s, r) => s + (r.call.cutIns ?? 0), 0), fragments: onVoice.reduce((s, r) => s + (r.call.fragments ?? 0), 0),
            bridged: onVoice.reduce((s, r) => s + (r.call.bridged ?? 0), 0), turns: onVoice.reduce((s, r) => s + r.call.firstWordMs.length, 0),
          },
          firstWordByChannel: { ...(onChat.length > 0 ? { chat: firstWordOf(onChat) } : {}), voice: { ...firstWordOf(onVoice), replyMedian: percentile(voiceReplies, 0.5), replyP95: percentile(voiceReplies, 0.95) } },
          replyFirstMs: { median: percentile(replyFirsts, 0.5), p90: percentile(replyFirsts, 0.9), p95: percentile(replyFirsts, 0.95), p99: percentile(replyFirsts, 0.99) },
        }
      : {}),
    modelTurns: turns.length,
    timeoutRate: turns.length === 0 ? null : share((t) => t.requests.some(timedOut) || (o.timeoutMs !== undefined && turnWouldTimeOut(t, o.timeoutMs))),
    wouldTimeout: Object.fromEntries(WOULD_TIMEOUT_MS.map((ms) => [String(ms), share((t) => turnWouldTimeOut(t, ms))])),
    agentCostPerCallUsd: costs.length === 0 ? null : costs.reduce((s, c) => s + c, 0) / costs.length,
    agentTokensPerCall: tokens.length === 0 ? null : { inputTokens: tokens.reduce((s, t) => s + t.inputTokens, 0) / tokens.length, outputTokens: tokens.reduce((s, t) => s + t.outputTokens, 0) / tokens.length },
    repliesChecked: results.reduce((s, r) => s + (r.checks ? r.checks.read + r.checks.unread : 0), 0),
    repliesCorrected: results.reduce((s, r) => s + (r.checks?.corrected ?? 0), 0),
    repliesDeclined: results.reduce((s, r) => s + (r.checks?.declined ?? 0), 0),
    repliesCarried: results.reduce((s, r) => s + (r.checks?.carried ?? 0), 0),
    repliesWrong: results.reduce((s, r) => s + (r.checks?.wrong ?? 0), 0),
    repliesFailed: results.reduce((s, r) => s + (r.checks?.failed ?? 0), 0),
    checksUnread: results.reduce((s, r) => s + (r.checks?.unread ?? 0), 0),
    failures,
  };
}
