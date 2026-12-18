# Known gaps

A known gap is an utterance where the real perception model, in a recorded run, reads a borderline case differently from what the caller meant. Each one is tagged in its app's corpus with the reason and the outcome the model is known to produce, so recorded replays tolerate that outcome and print it, while stub runs stay exact:

```json
{"id":"ag-02","text":"Agent", ..., "knownGap":{"reason":"a single word 'Agent': ... same handoff","outcome":{"decidedGate":"intent"}}}
```

The pin is the baseline's outcome with `outcome`'s fields overlaid. If the model does anything else on the entry (a different prompt, a different gate call), the run fails as for any other entry; if it matches the baseline, the run says `knownGap now matches`. None of the current gaps leads to a wrong action: each ends in a re-ask, a different but reasonable question, or a person.

A scripted call takes the same tag, in the same shape, on its end outcome, when the owner has accepted the end the model gives (a request checked with one more yes or no, say): a recorded run that ends exactly there is not counted as a failing call, and its lines print as allowed; any other end fails, and `knownGap now matches: scenario <id>` says when the tag can go ([after a recorded run](guide/11-walkthroughs.md#after-a-recorded-run)).

This page lists them so they can be closed later. They are not blocking.

## A design note: terse callers

Almost every gap below is a short utterance: a single word, a number, a bare name, a fragment. That is how decades of keypad and keyword phone systems taught people to talk, and the framework should meet callers there rather than coach them to say more. The usual fix is context, not a better model: the engine always knows what it just asked, so a bare answer can be read against it (a lone name at a summary is a correction to the slot that holds names; a number while a menu is offered is a menu choice, and one that is not on the menu is a no-match). Where code can decide from context, it should; the model's judgment is an input, not the decision.

## Clinic (`apps/clinic`)

Recorded on `jev-1.16.0` (2026-12-18), after the move from `jev-1.13.0` ([the findings](designs/2026-12-18-jev-1.16.md)): each line below is tagged in `fixtures/corpus.jsonl` with this reason; the scripted call `slot-nearest-opening` carries `cosmeticDrift` (its verdict only). The earlier gaps `ns-06`, `fc-19` and `aq-10` are read as labelled on 1.16, and `ag-02` ("Agent") passes at `GATE_ADDRESSED` 0.60.

| Entry | Utterance | What happens, and what the caller hears |
|---|---|---|
| ot-01 | "Do you do flu shots" | 'Do you do flu shots', a question no topic answers: on jev-1.16.0 ask_question 0.69 (other 0.15, capabilities 0.11, schedule_new 0.05), in the band an intent is taken implicitly (INTENT_IMPLICIT 0.45), so the caller hears 'I'd be happy to help you get an answer to your question. What would you like to know?' (ask_subject) instead of nomatch_open: no action, the question's form asks what they want to know and a topic slot answers or says it cannot |
| ns-03 | "um" | a bare 'um': on jev-1.16.0 addressedToSystem 0.86 passes the 0.60 gate, then intelligible 0.01 fails the 0.45 bar, so the caller hears nomatch_open ('Sorry, I didn't catch that...') instead of the turn being ignored as not addressed: one extra re-prompt, no action, the trade-off the lowered GATE_ADDRESSED accepts |
| ns-05 | "I was wondering if" | 'I was wondering if', cut off: on jev-1.16.0 ask_question 0.56 (none 0.44), intentTentative 0.68, utteranceComplete 0.01, so the request is taken as tentative and the caller is asked whether they want an answer to a question (confirm_intent_explicit) instead of hearing nomatch_open: a safe path that asks the caller |
| lc-05 | "Change it" | 'Change it' at the opening, with nothing said of what: on jev-1.16.0 reschedule 0.93 (other 0.03, none 0.02), so the caller hears 'I'd be happy to help you reschedule your appointment. What's your first and last name?' instead of nomatch_open: the reschedule form only asks questions, and nothing is moved before its read-back and the caller's yes; a caller who meant something else says so |
| ts-05 | "earlier" | 'earlier' after the offered time: on jev-1.16.0 confirmsNo 0.77 over the 0.70 bar with timePreference earlier 0.97, so the turn is recorded as a rejected read-back rather than an unanswered one; the caller hears the same line (slot_edge_earlier, then confirm_time): the verdict differs only |
| ts-10 | "afternoon please" | 'afternoon please' at the read-back: on jev-1.16.0 confirmsNo 0.97 over the 0.70 bar with timeOfDay afternoon 1.00, so the turn is recorded as a rejected read-back rather than an unanswered one; the caller hears the same line (slot_nearest, then confirm_time): the verdict differs only |
| aq-17 | "hang on, do you have parking there" | 'hang on, do you have parking there' at the date question: on jev-1.16.0 addressedToSystem 0.95 and ask_question 1.00, but intentChange reads answering 0.97 (a parking question is not a request for a different task), so the turn is taken as an answer to the date question, which it does not fill, and the caller hears ask_date_retry ('Sorry, what day would you like?...') instead of the parking answer: no action, the caller is not answered and can ask again |

## Utility (`apps/utility`)

Recorded on `jev-1.16.0` (2026-12-18) ([the findings](designs/2026-12-18-jev-1.16.md)); `ro-02`, `om-07`, `ag-02`, `rp-07` and `ns-03` are read as labelled on 1.16. The scripted call `question-none` carries `cosmeticDrift`. The app's DESIGN.md records the earlier recordings.

| Entry | Utterance | What happens, and what the caller hears |
|---|---|---|
| ro-01 | "I want to report a power outage" | 'I want to report a power outage': symptom no_power 0.49 to 0.55 against none, a coin flip, so the symptom may be left for the caller and asked |
| ro-08 | "I think the power might be off on our street, not sure" | recorded on jev-1.16.0 (2026-12-18): 'I think the power might be off on our street, not sure': intentTentative 0.25 under the 0.50 bar (report_outage 0.98), so the hedge is read as about whether the power is off, not about the request; the caller hears the outage acknowledgement and the address question, without the yes or no check first, and the report is still read back before it is filed |
| pl-03 | "the corner of Elm and Third, by the school" | 'the corner of Elm and Third, by the school': the address pick reads none 0.64 (candidate e 0.23), so the whole answer is kept as the place; the read-back adds ', by the school' |
| ct-04 | "whatever is smallest each month I guess" | recorded on jev-1.16.0 (2026-12-18): 'whatever is smallest each month I guess' at the count question: count six 0.74 against none 0.26, on the 0.55 bar, so six payments (the smallest each month) is taken as said and the first date asked next; the plan's read-back says six payments, and a no corrects it |
| aq-13 | "do you install solar panels" | recorded on jev-1.16.0 (2026-12-18): 'do you install solar panels': other 0.66 against ask_question 0.34 (the topic reads unanswered 1.00), so the request fails as one the line does not handle; the caller hears nomatch_open (what the line can do, a question about service among them) rather than the topic retry, and can ask again |
| aq-18 | "do you sell solar panels" | recorded on jev-1.16.0 (2026-12-18): 'do you sell solar panels': other 0.81 against ask_question 0.19 (the topic reads unanswered 1.00), so the request fails as one the line does not handle; the caller hears nomatch_open (what the line can do, a question about service among them) rather than the topic retry, and can ask again |
| ot-03 | "can I change my mailing address" | recorded on jev-1.16.0 (2026-12-18): 'can I change my mailing address': ask_question 0.69 against other 0.31, so the question form opens and its topic reads unanswered 1.00; the caller hears the topic retry (what can be answered, then what would you like to know) rather than nomatch_open, and nothing is looked up or done |
| ns-06 | "hang on a second" | recorded on jev-1.16.0 (2026-12-18): 'hang on a second': addressedToSystem 0.75 over the 0.60 gate (it would pass 0.65 too), then intent none 0.95, so the turn is a miss and the caller hears nomatch_open rather than the line waiting for them; nothing is done |
| ns-07 | "hold on, the dog is barking" | recorded on jev-1.16.0 (2026-12-18): 'hold on, the dog is barking': addressedToSystem 0.83 over the 0.60 gate (it would pass 0.65 too), then intent none 0.89, so the side speech is a miss and the caller hears nomatch_open rather than the line waiting for them; nothing is done |

## How to close one

Each fix changes what the model is asked or how an answer is used, so: make the change, re-record the affected app (a few cents), review the drift, and remove the entry's `knownGap` once it matches. A threshold change goes through the sweep against more than one app's recordings, so a value is not tuned to one app's quirks.
