# Returning callers: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** an agent app's code can say, as a call starts, what its records hold about the number calling; a returning greeting in agent.yaml is said with those values, and the model is told the record.

**Architecture:** `ConverseApp.recall` (app code) is asked once on the start turn (`converse/turn.ts` `turnBody`, `input.kind === 'start'`) through a new `ConverseDeps.recall`; its `about` is kept on `ConverseState.caller.recalled` and put in the prompt's caller part (`converse/prompt.ts`); its `values` fill `lines.greetingReturning` / `lines.greetingReturningAfterHours` (new in `converse/business/schema.ts`).

**Tech Stack:** TypeScript, zod, vitest.

**Spec:** [docs/designs/2026-12-08-returning-callers.md](2026-12-08-returning-callers.md)

## Global Constraints

- Engine vocabulary stays neutral (caller, record, request): no industry words, invented names, 555 numbers.
- Every option keeps the behaviour from before it: an app with no `recall` and no returning greeting behaves exactly as today; no existing test, baseline or golden changes except ones that list the schema's lines.
- Caller ID is never an identity factor; the prompt says the record recognises a phone, not a person.
- `RECALL_TIMEOUT_MS` = 1000; a throw or timeout is logged (the deps' log or the trace) and the call goes on with no recall.
- Placeholders: `{identifier}`, identifier `[a-z][a-zA-Z0-9]*`. A value counts only if it is a string, trimmed non-empty, with no line break.
- Greeting choice: closed → recalled-and-filled `greetingReturningAfterHours`, else `greetingAfterHours`; open → a starting journey's greeting, else recalled-and-filled `greetingReturning`, else `greeting`. With no `business.open`, "open" always.
- `greetingReturningAfterHours` without `business.open` is refused by the schema, as `greetingAfterHours` is; a placeholder that is not an identifier is refused.
- The trace's start record gets `recalled: true` when a recall came back (never its values or about).
- Regenerate schemas (`pnpm --filter dialogwright schemas`) after the zod change.
- Before the commit: `pnpm check`, `pnpm verify`, `pnpm --filter dialogwright regress:testkit`, `pnpm --filter @dialogwright/example-clinic regress`, all green.

## Review Focus

- A recall that never resolves: the greeting must still come within the timeout.
- A chat with no number, a withheld number: recall never asked.
- A returning greeting whose placeholder the recall did not fill: the ordinary greeting, and the about still reaches the model.
- A business closed at the call's start with only `greetingReturning`: the after-hours greeting, never the open returning one.
- A saved state from before the change (no `recalled`): resumes as today.

---

### Task 1: The engine's recall

**Files:**
- Modify: `packages/dialogwright/src/converse/app.ts` (`ConverseApp.recall`, `defineConverseApp`'s option), `converse/turn.ts` (`ConverseDeps.recall`, the start turn's greeting choice), `converse/state.ts` (`caller.recalled?: string`), `converse/prompt.ts` (caller part), `converse/trace.ts` (`recalled?: true`), `converse/business/schema.ts` (the two lines and their checks), the places that build `ConverseDeps` for a call and a chat (`server/voice/converseRuntime.ts`, `server/chat/converseRuntime.ts`, `testing/converseCall.ts`: pass `app.recall` with the app's env), `src/index.ts` (export `CallerRecall` type), the policy card's text (`define/` converse policy card: one line listing the returning greetings word for word and that the model is sent what the app's code returns about the number calling, where agent.yaml has a returning greeting).
- Docs: `docs/guide/18-agent-mode.md` (the lines table, a short section on returning callers, "What the model is sent"), `CLAUDE.md` (converse paragraph and the agent-mode rule: one clause each), schemas regenerated.
- Tests beside each file.

**Interfaces:**
- Produces: `export interface CallerRecall { values: Record<string, string>; about: string }`; `ConverseApp.recall?: (q: { number: string; channel: 'voice' | 'chat'; now: Date; env(name: string): string | undefined }) => Promise<CallerRecall | null>`; agent.yaml `lines.greetingReturning`, `lines.greetingReturningAfterHours` (each `said(...)`, en and optional chat).

- [ ] **Step 1: Failing tests** (turn.test.ts or a new `converse/recall.test.ts`, on the fake model and a fixture business):
  - recalled `{ values: { first: 'Pat', item: 'washer' }, about: 'X' }` with `greetingReturning: "Hi {first}, about your {item}?"` → first line said is `Hi Pat, about your washer?`; the state's `caller.recalled` is `'X'`; the model's request on the next turn contains `X`; the trace's start record has `recalled: true`.
  - recall returning null, recall throwing, recall never resolving (fake timers or a short timeout injected) → `lines.greeting`, no `recalled`.
  - missing placeholder value → `lines.greeting`, `recalled` still set.
  - closed business with only `greetingReturning` → `greetingAfterHours`; with `greetingReturningAfterHours` → that, filled.
  - no caller number (chat) → recall not called (spy).
  - schema: `greetingReturningAfterHours` without `open` refused; `{Bad name}` placeholder refused.
- [ ] **Step 2: Run them, see them fail.** `pnpm --filter dialogwright exec vitest run src/converse`
- [ ] **Step 3: Implement** per the files above.
- [ ] **Step 4: Green:** the focused tests, then the Global Constraints' full set.
- [ ] **Step 5: Commit** on branch `returning-callers`.

### Task 2: The app's side (cutting-edge-line, private repo; its own plan section in its docs)

Done after Task 1 is merged to main. Described in the app's own `docs/plans/2026-12-08-returning-callers.md`.
