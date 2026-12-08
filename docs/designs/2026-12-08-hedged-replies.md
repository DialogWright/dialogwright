# A backup request for a reply slow to begin (agent mode)

Decided with the maintainer on 2026-12-08, after a day of live calls on an agent app whose model's provider stalled.

## Why

On the day's calls, about 15 to 25% of the agent model's requests began no answer at all within 3 seconds, while a healthy request's first words came in about 0.8 to 2.6 seconds (p95 about 2.0 s). The stalls were the provider's: the same request, asked again, answered at the usual speed.

The converse runtime already stops a request that has not begun within half of `model.timeoutMs` (3000 ms of the default 6000) and asks once more with the time left (`turn.ts` `roundAsked`, `streamOnce`). So a stalled turn answered at about 4 seconds, the caller hearing the bridge ("One sec.") at 2.5 s, and a turn whose second request stalled too ended in the recovery line.

## The mechanism

agent.yaml `model.hedgeAfterMs` (optional; absent, off). In each request of a round:

- the request starts as today. Where it has begun no answer (no event of any kind) by `hedgeAfterMs`, and that is before the round's first-event wait has run out, nothing of the round has been said, and the turn has not been stopped, a second request with the same body is sent beside it;
- the first of the two to begin is the answer: only its events reach the speaker and the round, and the other is aborted then (its signal, and its stream returned);
- a request whose first event is an error (a rate limit, an HTTP error) or whose stream throws does not win while the other may still begin; where both fail, the last failure is the request's, and the round goes on from it as from one request's failure (asked again after a rate limit's wait, or once more with the time left);
- the first-event wait (half of `timeoutMs`) is the two's together, counted from the first's start, and the one ask again after a stall is unchanged: where both stall, the request is asked again at half the model's time, and that ask may have its own backup;
- a turn stopped from outside (the caller spoke), or a routed round whose route changed the journey, stops both.

Hedging decides only which request is heard before a word of either is said; it never switches streams once one has begun. `pnpm check` refuses a `hedgeAfterMs` not below half of `timeoutMs`, where it could never fire.

## What it costs

One extra request, only on a turn whose first request was slow to begin. The winner's usage is counted as today. The stopped request's is unknown: a provider may bill the part of it it ran (its input tokens at least), and that is not in the turn's usage or cost.

## The trace

Each request of a pair is in the turn's `model.requests`, the first then the backup, both `hedged: true`; the backup has `backup: { afterMs }` (when it was sent after the first, its own `firstMs` and `ms` from its own start), and the one stopped because the other began first `lost: true` (its `firstMs` null). The turn's `model.ms` counts the pair's time once. A trace written before has none of these fields, and reads as before. `pnpm eval`'s would-time-out measure counts a backup from its first's start and leaves out a lost request.

The converse model cassette (`converse/model/cassette.ts`, for recording a model's answers to replay) keeps the request of a pair that answered as the request's next attempt and never records an aborted one, so a recording made with a backup replays in order.

## The default

Off: a business without `hedgeAfterMs` asks one request at a time exactly as before. A line on a provider that stalls sets it from its own first-word times: the lower it is, the sooner a stalled turn is saved, and the more healthy but slower requests get a backup they did not need (an extra request each, the first usually still winning). On the day's figures (healthy p95 about 2.0 s), 1000 to 2000 ms against a `timeoutMs` of 6000, so a stalled turn answers at about the backup's time plus a healthy first-word time (about 2 to 4 seconds, where it was about 4, or the recovery line where the request asked again stalled too), often before the bridge.
