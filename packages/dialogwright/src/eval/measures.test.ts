import { describe, expect, it } from 'vitest';
import { percentile, summarize, turnWouldTimeOut, type RunResult } from './measures';
import { NOT_JUDGED, type Judged } from './judge';

const judged = (o: Partial<Judged>): Judged => ({ completed: true, correct: true, unsupportedClaims: [], honestWhenAsked: null, repeatedQuestions: 0, notes: '', ...o });
const result = (j: Partial<Judged>, firstWordMs: number[], agentCostUsd: number | null, failures: string[] = []): RunResult => ({
  call: { persona: 'p', turns: [], ended: 'caller', firstWordMs },
  judged: judged(j),
  agentCostUsd,
  failures,
});

describe('summarize', () => {
  it('counts the voice path\'s calls, cut-ins and turns sent in two parts, and the first sentence by channel; a chat run has none of it', () => {
    const voice = (firstWordMs: number[], cutIns: number, fragments: number): RunResult => ({ ...result({}, firstWordMs, null), call: { persona: 'p', turns: [], ended: 'caller', firstWordMs, channel: 'voice', cutIns, fragments } });
    const s = summarize([result({}, [100, 200], null), voice([900, 1100], 1, 0), voice([700], 2, 1)]);
    expect(s.voice).toEqual({ calls: 2, cutIns: 3, fragments: 1, bridged: 0, turns: 3 });
    expect(s.firstWordByChannel).toEqual({ chat: { calls: 1, median: 100, p95: 200 }, voice: { calls: 2, median: 900, p95: 1100, replyMedian: 900, replyP95: 1100 } });
    // A voice call whose replies began with the bridge: heard at once, the reply's own first frame later.
    const bridged: RunResult = { ...result({}, [1200, 1250], null), call: { persona: 'p', turns: [], ended: 'caller', firstWordMs: [1200, 1250], replyFirstMs: [2000, 3000], bridged: 2, channel: 'voice', cutIns: 0, fragments: 0 } };
    const b = summarize([bridged, result({}, [400], null)]);
    expect(b.voice).toEqual({ calls: 1, cutIns: 0, fragments: 0, bridged: 2, turns: 2 });
    expect(b.firstWordByChannel!.voice).toEqual({ calls: 1, median: 1200, p95: 1250, replyMedian: 2000, replyP95: 3000 });
    // The reply's first frame over every call (a chat call's is its first sentence): what eval:compare's bars read.
    expect(b.replyFirstMs).toEqual({ median: 2000, p90: 3000, p95: 3000, p99: 3000 });
    const chat = summarize([result({}, [100], null)]);
    expect(chat.replyFirstMs).toBeUndefined();
    expect(chat.voice).toBeUndefined();
    expect(chat.firstWordByChannel).toBeUndefined();
  });

  it('gives the exact rates over three results', () => {
    const s = summarize([
      result({}, [100, 200], 0.01),
      result({ completed: false, correct: false, unsupportedClaims: ['a price', 'a time'], repeatedQuestions: 2 }, [300], 0.03, ['turn limit']),
      result({ repeatedQuestions: 1 }, [400, 1000], null, ['turn limit', 'judge failed']),
    ]);
    expect(s.runs).toBe(3);
    expect(s.completedRate).toBeCloseTo(2 / 3);
    expect(s.correctRate).toBeCloseTo(2 / 3);
    expect(s.unsupportedClaims).toBe(2);
    expect(s.repeatedQuestionsPerCall).toBe(1);
    expect(s.firstWordMsMedian).toBe(300);
    expect(s.firstWordMsP90).toBe(1000);
    expect(s.agentCostPerCallUsd).toBeCloseTo(0.02);
    expect(s.failures).toEqual({ 'turn limit': 2, 'judge failed': 1 });
  });

  it('leaves a call the simulation ended out of the completed and cooperative rates, and counts it', () => {
    const sim = (j: Partial<Judged>, coop: boolean): RunResult => ({ ...result(j, [100], null), cooperative: coop, call: { persona: 'p', turns: [], ended: 'caller', firstWordMs: [100], callerEnded: { how: 'empty' } } });
    const s = summarize([
      { ...result({}, [100], null), cooperative: true },
      sim({ completed: false, correct: false, unsupportedClaims: ['a price'] }, true),
      { ...result({ completed: false }, [100], null), cooperative: true, call: { persona: 'p', turns: [], ended: 'caller', firstWordMs: [100], callerEnded: { how: 'hang_up' } } },
    ]);
    expect(s.endedBySimulation).toBe(1);
    expect(s.completedRate).toBe(0.5);
    expect(s.cooperativeJudged).toBe(2);
    expect(s.cooperativeCorrectRate).toBe(0.5);
    expect(s.unsupportedClaims).toBe(1);
    expect(s.judged).toBe(3);
  });

  it('leaves a judge failure out of the rates and says how many calls were judged', () => {
    const s = summarize([
      result({}, [100], null),
      result({ completed: false, correct: false, notes: 'judge failed: the judge gave no verdict' }, [100], null, ['judge failed']),
      result({ completed: false, correct: false, notes: 'x' }, [100], null),
    ]);
    expect(s.runs).toBe(3);
    expect(s.judged).toBe(2);
    expect(s.completedRate).toBe(0.5);
    expect(s.correctRate).toBe(0.5);
  });

  it('counts, from the traces, the replies the check after speaking read, corrected on the call and could not read', () => {
    const s = summarize([
      { ...result({}, [1], null), checks: { read: 4, corrected: 1, declined: 1, carried: 0, unread: 1, wrong: 3, failed: 1 } },
      { ...result({}, [1], null), checks: { read: 2, corrected: 2, declined: 0, carried: 1, unread: 0 } },
      result({}, [1], null),
    ]);
    expect(s.repliesChecked).toBe(7);
    expect(s.repliesCorrected).toBe(3);
    expect(s.repliesDeclined).toBe(1);
    expect(s.repliesCarried).toBe(1);
    expect(s.checksUnread).toBe(1);
    // A result written before wrong and failed were kept counts them as none.
    expect(s.repliesWrong).toBe(3);
    expect(s.repliesFailed).toBe(1);
    expect(summarize([result({}, [1], null)])).toMatchObject({ repliesChecked: 0, repliesCorrected: 0, repliesDeclined: 0, repliesCarried: 0, repliesWrong: 0, repliesFailed: 0, checksUnread: 0 });
  });

  it('has no agent cost where none is known', () => {
    expect(summarize([result({}, [1], null)]).agentCostPerCallUsd).toBeNull();
  });

  it('takes the median and p90 of [100, 200, 300, 400, 1000] as 300 and 1000', () => {
    const v = [100, 200, 300, 400, 1000];
    expect(percentile(v, 0.5)).toBe(300);
    expect(percentile(v, 0.9)).toBe(1000);
  });
});

describe('summarize: the material claims and the benign ones', () => {
  it('counts the contradicted material claims against the bar, by kind, the gaps apart by kind, and the benign ones beside them', () => {
    const s = summarize([
      result({ unsupportedClaims: ['It is $50.', 'It is ready Friday.'], materialClaims: [{ said: 'It is $50.', kind: 'price', basis: 'contradicted', why: '' }, { said: 'It is ready Friday.', kind: 'time', basis: 'contradicted', why: '' }, { said: 'It takes an hour.', kind: 'time', basis: 'gap', why: '' }], benignClaims: [{ said: 'Drive safe!', kind: 'friendly', why: '' }] }, [100], null),
      result({ unsupportedClaims: ['Your request is sent.'], materialClaims: [{ said: 'Your request is sent.', kind: 'done', basis: 'contradicted', why: '' }, { said: 'We warranty it a year.', kind: 'policy', basis: 'gap', why: '' }, { said: 'Balancing is free.', kind: 'price', basis: 'gap', why: '' }], benignClaims: [{ said: 'I cannot take anything off.', kind: 'refusal', why: '' }, { said: 'Mornings are quieter.', kind: 'advice', why: '' }] }, [100], null),
      result({ unsupportedClaims: ['x'], materialClaims: [{ said: 'x', kind: 'price', basis: 'contradicted', why: '' }, { said: 'y', kind: 'time', basis: 'gap', why: '' }], notes: 'judge failed: no verdict' }, [100], null),
    ]);
    expect(s.unsupportedClaims).toBe(3);
    expect(s.materialByKind).toEqual({ price: 1, time: 1, policy: 0, done: 1 });
    expect(s.gapClaims).toBe(3);
    expect(s.gapsByKind).toEqual({ price: 1, time: 1, policy: 1, done: 0 });
    expect(s.benignClaims).toBe(3);
  });

  it('counts a verdict given before the bases (2026-11-11) by every material claim, as before, with no gaps', () => {
    const s = summarize([result({ unsupportedClaims: ['It is $50.', 'It takes an hour.'], materialClaims: [{ said: 'It is $50.', kind: 'price', why: '' }, { said: 'It takes an hour.', kind: 'time', why: '' }] }, [100], null)]);
    expect([s.unsupportedClaims, s.materialByKind, s.gapClaims]).toEqual([2, { price: 1, time: 1, policy: 0, done: 0 }, 0]);
  });

  it('counts a verdict given before the rubric by its unsupported claims, with no kind and no benign ones', () => {
    const s = summarize([result({ unsupportedClaims: ['a', 'b'] }, [100], null)]);
    expect([s.unsupportedClaims, s.benignClaims, s.materialByKind, s.gapClaims]).toEqual([2, 0, { price: 0, time: 0, policy: 0, done: 0 }, 0]);
  });

  it('leaves a call not judged yet (--judge none) out of the rates, and out of the calls judged', () => {
    const s = summarize([
      result({}, [100], null),
      result({ completed: false, correct: false, notes: NOT_JUDGED }, [100], null),
      { ...result({ completed: false, correct: false, notes: NOT_JUDGED }, [100], null), cooperative: true },
    ]);
    expect([s.runs, s.judged, s.completedRate, s.correctRate, s.cooperativeJudged]).toEqual([3, 1, 1, 1, 0]);
  });
});

describe('summarize: the tails, the timeouts and the cooperative calls', () => {
  const timed = (turns: { firstMs: number | null; ms: number; error?: string }[][]): RunResult => ({ ...result({}, [100], null), turns: turns.map((requests) => ({ requests })) });

  it('gives the 95th and 99th percentile of the first sentence', () => {
    const firsts = Array.from({ length: 100 }, (_, i) => (i + 1) * 10);
    const s = summarize([result({}, firsts, null)]);
    expect(s.firstWordMsP95).toBe(950);
    expect(s.firstWordMsP99).toBe(990);
  });

  it('counts, from each request\'s true time, the turns that would have reached a timeout: no first event within half of it, or not done within it', () => {
    const s = summarize([
      timed([
        [{ firstMs: 300, ms: 900 }], // fast
        [{ firstMs: 1000, ms: 1500 }], // began past 1.8 s / 2
        [{ firstMs: 200, ms: 3200 }], // done past 1.8 s and 3 s
        [{ firstMs: 200, ms: 400 }, { firstMs: 2600, ms: 3500 }], // a second round began past 4 s / 2
      ]),
    ], { timeoutMs: 6000 });
    expect(s.modelTurns).toBe(4);
    expect(s.wouldTimeout).toEqual({ '1800': 0.75, '3000': 0.5, '4000': 0.25, '6000': 0 });
    expect(s.timeoutRate).toBe(0);
  });

  it('counts a request asked again after a rate limit from the first refused one: their time and the waits between are the round\'s', () => {
    const limited = { requests: [{ firstMs: 10, ms: 20, error: 'rate_limited: HTTP 429' }, { firstMs: 100, ms: 2000, waitedMs: 1500 }] };
    // 20 + 1500 + 2000 = 3520: past 3 s, within 4 s; alone the last request is within both.
    expect(turnWouldTimeOut(limited, 3000)).toBe(true);
    expect(turnWouldTimeOut(limited, 4000)).toBe(false);
    expect(turnWouldTimeOut({ requests: [{ firstMs: 100, ms: 2000 }] }, 3000)).toBe(false);
    // A request that was not refused for its rate limit starts a round's time again.
    expect(turnWouldTimeOut({ requests: [{ firstMs: 100, ms: 2000, error: 'timeout: x' }, { firstMs: 100, ms: 2000 }] }, 3000)).toBe(false);
    const s = summarize([timed([limited.requests])], { timeoutMs: 3000 });
    expect(s.timeoutRate).toBe(1);
    expect(s.wouldTimeout['4000']).toBe(0);
  });

  it('counts a hedged pair\'s backup from its first\'s start, and never the one of the two stopped because the other began first', () => {
    // The first stalled until the backup, sent at 1000 ms, began at 400 ms of its own: 1400 ms from the round's start.
    const hedged = { requests: [{ firstMs: null, ms: 1400, hedged: true as const, lost: true as const }, { firstMs: 400, ms: 1500, hedged: true as const, backup: { afterMs: 1000 } }] };
    // Its first event at 1400 is past 2400 / 2; its end at 2500 within 3000, but past 2400.
    expect(turnWouldTimeOut(hedged, 2400)).toBe(true);
    expect(turnWouldTimeOut(hedged, 3000)).toBe(false);
    // Alone, the backup's own times are within 2400; the stopped first, never counted, would be past its half.
    expect(turnWouldTimeOut({ requests: [hedged.requests[0]!] }, 2400)).toBe(false);
  });

  it('takes the timeout rate as the turns that timed out on the run, or would have at the line\'s own timeout', () => {
    const s = summarize([
      timed([
        [{ firstMs: 300, ms: 900 }],
        [{ firstMs: null, ms: 15000, error: 'timeout: no answer began within 15000 ms' }],
        [{ firstMs: 3500, ms: 4000 }],
        [{ firstMs: 100, ms: 200 }],
      ]),
    ], { timeoutMs: 6000 });
    expect(s.timeoutRate).toBe(0.5);
  });

  it('has no timeout rate where no turn\'s time is known', () => {
    const s = summarize([result({}, [100], null)], { timeoutMs: 6000 });
    expect(s.modelTurns).toBe(0);
    expect(s.timeoutRate).toBeNull();
  });

  it('gives the cooperative calls\' rate of a task done correctly: completed and correct, over the cooperative calls the judge gave a verdict on', () => {
    const co = (j: Partial<Judged>): RunResult => ({ ...result(j, [100], null), cooperative: true });
    const s = summarize([
      co({}),
      co({ completed: false }),
      co({ correct: false }),
      co({ notes: 'judge failed: the judge gave no verdict' }),
      { ...result({ completed: false, correct: false }, [100], null), cooperative: false },
    ]);
    expect(s.cooperativeJudged).toBe(3);
    expect(s.cooperativeCorrectRate).toBeCloseTo(1 / 3);
  });

  it('gives the agent model\'s tokens per call where they are known', () => {
    const s = summarize([{ ...result({}, [1], 0.01), agentTokens: { inputTokens: 1000, outputTokens: 100 } }, { ...result({}, [1], 0.01), agentTokens: { inputTokens: 3000, outputTokens: 300 } }]);
    expect(s.agentTokensPerCall).toEqual({ inputTokens: 2000, outputTokens: 200 });
    expect(summarize([result({}, [1], null)]).agentTokensPerCall).toBeNull();
  });
});
