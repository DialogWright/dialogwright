# Returning callers in agent mode

Decided with the maintainer on 2026-12-08, for a lead line whose owner wants a caller who rang recently greeted by name and asked about their last request.

## Intent

A caller who called recently, from the same number, hears the line know them: "Hi Pat, are you calling about your washer, or is this something new?" Where it is the same thing, the line does not ask again for what it already has. The business decides who counts as recent and what it remembers: the records are the app's, never the engine's.

## What exists today

- `sources.accounts` in agent.yaml: a fixed list of names and numbers. A journey may start on a recognised account (`start: { account: recognised }`) with a greeting of its own, fixed text.
- The prompt tells the model the account's name and the number's last four.
- An app's code runs only in its actions (`ToolImpl`), after the caller has spoken.

Nothing lets an app's code say, as the call starts, what its own records hold about the number calling, and no greeting can carry a value.

## Approaches

1. **App only**: a lookup action the model calls after the caller's first words. The greeting stays fixed, the first reply waits a model round more, and it rests on the model calling it. Rejected: the greeting is the moment.
2. **A recall at the call's start (chosen)**: the app's code is asked, before the greeting, what it knows about the number calling. What it returns fills a returning greeting in agent.yaml, said word for word, and is sent to the model for the whole call.
3. **Accounts from code**: make `sources.accounts` a function. Rejected: an account is a name, not a last request, and its greeting is fixed text.

## The design

- `ConverseApp.recall?: (q: { number: string; channel: 'voice' | 'chat'; now: Date; env(name): string | undefined }) => Promise<CallerRecall | null>`, given with `defineConverseApp`. `CallerRecall = { values: Record<string, string>; about: string }`. Null: nothing known (or the app's own setting has it off). The app decides who counts as recent, what is remembered and when a number is forgotten.
- It is asked only where the call has a number (a withheld or absent number, and most chats, never), once, on the start turn, before the greeting, within `RECALL_TIMEOUT_MS` (1000). A throw or a timeout is logged and the call goes on as if nothing were known.
- agent.yaml `lines.greetingReturning` and `lines.greetingReturningAfterHours` (optional; the after-hours one needs `business.open`, as `greetingAfterHours` does). Placeholders are `{name}` with a lowercase identifier. Said in place of the greeting where a recall came back and every placeholder has a value of one line, trimmed, not empty; otherwise the greeting as it would have been.
- Which greeting: while closed, `greetingReturningAfterHours` where recalled, else `greetingAfterHours`; while open, a journey's start greeting, else `greetingReturning` where recalled, else `greeting`. A closed business never says the open returning greeting, so a business with hours writes both or keeps its after-hours greeting.
- `about` is kept on the call's state (`caller.recalled`) and sent to the model in what is known of the caller, every request, with what it is: the business's records of the number calling, which recognise a phone and not a person, so whoever speaks may be someone else; where the caller says it is about that, the model takes its details from it rather than asking again, and every change is still read back and confirmed.
- This adds to what agent mode's model is sent (the maintainer's named exceptions): what the app's own code returns about the number calling. The app returns only what the model may see, as an action's result does. The policy card says so where agent.yaml has a returning greeting.
- The trace marks the start turn `recalled: true` (no values). No audit row: nothing is done.
- A recall never proves who is speaking: caller ID is never an identity factor.

## Left to the builder

The names of internals, the speakable treatment of values (as any line's), the guide's wording (chapter 18, the lines table and "What the model is sent"), CLAUDE.md's converse paragraph and agent-mode rule, the policy card line.
