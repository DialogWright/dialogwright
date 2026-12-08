# Text consent: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A consent store, a rule at the text sender, a public opt-in page and an agent-mode consent action, so a line that texts can prove each consent and never texts without one where it asks for that.

**Architecture:** The store is engine code beside the texts capability (`packages/dialogwright/src/texts/consent.ts`), a hash chain of day files per app as the audit's. The sender (`texts/record.ts` `recordingTexts`) consults it when `TEXT_CONSENT` asks. The opt-in page is an app page the server mounts for any app whose config turns it on. The agent-mode action is a runtime action beside `unanswered_question` (`converse/`), its record filled by the runtime from the call's own words.

**Tech Stack:** TypeScript (Node 24, tsx), zod schemas (`define/schema/`, regenerated JSON Schemas), vitest, the converse runtime's fake model and fake decision model, `fakeTextProvider`.

**Spec:** [2026-12-07-text-consent.md](2026-12-07-text-consent.md) (approved by Jason Stiles, 2026-12-07). Executors read both.

## Global Constraints

- The repository's `CLAUDE.md` binds every task: neutral words in `packages/dialogwright` (caller, record, request), invented names and 555 numbers only, no em dash in prose, never write "the maintainer" (write "decided 2026-12-07").
- Every new server option has a default that keeps the behaviour from before it (`TEXT_CONSENT=off`), and is documented in guide 14.12 and each `.env.example` that lists the text settings.
- A zod schema change regenerates the JSON Schemas (`pnpm --filter dialogwright schemas`); an agent app's actions or a policy change regenerates its three policy pages (`pnpm policy:matrix|policy:card|app:diagram <dir>`), each diff read.
- Every new root command is a subcommand of `packages/dialogwright/src/define/cli.ts`, with its root script; after it, `pnpm adopt:test`.
- No test sends a real text or calls Cloudflare: `fakeTextProvider`, and an injected Turnstile verifier.
- A consent record keeps the number whole; the trace, the console's lists and the audit keep it by its last four (`numberRecorded`).
- Gate per task: `pnpm check`, `pnpm verify`, `pnpm --filter dialogwright regress:testkit`, `pnpm --filter @dialogwright/example-clinic regress`, each to its own log. Commit trailer: `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. No push, no merge.

## Review Focus

1. One number written three ways ("(555) 555-0177", "5555550177", "+15555550177") is one number to the store, the rule and `consent:show` (Task 1 test `numbers are one number however written`).
2. A server restarted mid-day continues that day's chain from the file's last hash, and `consent:verify` passes across the restart (Task 1 test `a store opened on a day file with records continues its chain`).
3. Revoked then granted: a STOP after a web consent refuses the next text; a START after it lets one go (Task 2 test `STOP refuses the next text and START allows it again`).
4. The page abused: no Turnstile token, a failed token, a wrong Origin, a double submit, over the hour's or the day's limit: no record and no text in each (Task 3 test table `the page refuses and records nothing when`).
5. A consent action on a turn whose question was cut off, or with no caller words: `asked` holds only what was heard, and with no words the action is refused, nothing recorded (Task 4 tests `asked is what the caller heard` and `no caller words, no record`).

---

### Task 1: The consent store and its two commands

**Files:**
- Create: `packages/dialogwright/src/texts/consent.ts`, `packages/dialogwright/src/texts/consent.test.ts`, `packages/dialogwright/src/texts/consentCli.ts`, `packages/dialogwright/src/texts/consentCli.test.ts`
- Modify: `packages/dialogwright/src/define/cli.ts` (two subcommands), root `package.json` (scripts `consent:verify`, `consent:show`), `packages/dialogwright/src/index.ts` (export the types an app's code needs: `ConsentRecord`, `ConsentStatus`, `ConsentSource`)

**Interfaces:**
- Produces:
  - `type ConsentStatus = 'granted' | 'declined' | 'revoked'` (declined: a no, or a record whose readings disagree; the spec's "counts as no consent")
  - `type ConsentSource = 'web' | 'voice' | 'chat' | 'keyword'`
  - `interface ConsentDraft { app: string; number: string; status: ConsentStatus; source: ConsentSource; asked: string; answered: string; evidence: Readonly<Record<string, string | number | boolean>> }`
  - `interface ConsentRecord extends ConsentDraft { v: 1; id: string; at: string; prevHash: string; hash: string }` (`id` `"<app>-<YYYYMMDD>-<seq>"`, `number` E.164)
  - `interface ConsentStore { append(d: ConsentDraft, atMs: number): ConsentRecord; latest(app: string, number: string): ConsentRecord | null; history(app: string, number: string): ConsentRecord[] }`
  - `fileConsentStore(dir: string): ConsentStore` (day files `<dir>/<app>/<YYYY-MM-DD>.jsonl`, folder mode 700, files 600; days are the server's UTC days, as the audit's)
  - `memoryConsentStore(): ConsentStore` (tests)
  - `consentNumber(raw: string): string | null` (E.164; ten digits read as +1; null for anything else)
  - `verifyConsentDir(dir: string): { ok: boolean; lines: string[] }`
  - the hash: reuse the audit's canonical hashing (`audit/log.ts`), `GENESIS` for a day's first record

- [ ] **Step 1: Write the failing tests** in `consent.test.ts`: `appends a record with a chain`, `numbers are one number however written` (the three forms of 555-0177 give one `latest`), `latest is the newest record` (granted then revoked: revoked), `a store opened on a day file with records continues its chain`, `a record changed by hand breaks verify at its line`, `files are 600 and folders 700`, `a number that is not a phone number is refused` (append throws naming it). In `consentCli.test.ts`: `consent:show prints every record for a number, oldest first, with the chain checked`, `consent:verify exits 1 at the first break`.
- [ ] **Step 2: Run** `pnpm --filter dialogwright exec vitest run src/texts/consent` and see them fail.
- [ ] **Step 3: Implement** the store, the two commands (`dialogwright consent:verify <dir>`, `dialogwright consent:show <number> [--app <id>] [--dir <dir>]`, the dir defaulting to `TEXT_CONSENT_DIR` from `ENV_FILE`/the environment), and the exports.
- [ ] **Step 4: Run** the tests and see them pass; run the gate.
- [ ] **Step 5: Commit** ("texts: a consent store, kept as a hash chain, with consent:verify and consent:show").

### Task 2: The rule at the sender, and STOP and START recorded

**Files:**
- Modify: `packages/dialogwright/src/texts/settings.ts` (`TEXT_CONSENT`, `TEXT_CONSENT_DIR`: no default; the server refuses to start with `TEXT_CONSENT` `record` or `required` and no `TEXT_CONSENT_DIR`, naming the fix), `packages/dialogwright/src/texts/record.ts` (`recordingTexts` takes an optional consent check), `packages/dialogwright/src/texts/types.ts` (the receipt's `no-consent` status in its comment), `packages/dialogwright/src/server/index.ts` (the store made once per server when any app sets `TEXT_CONSENT` other than `off`; an incoming STOP/START recorded before `onText`), the audit row: `consent` (`{ id, number (last four), status, source }`)
- Modify docs: `docs/guide/13-channels.md` (13.17), `docs/guide/14-running-it.md` (14.12, beside the TEXT_LIMIT row), each `.env.example` that lists TEXT_LIMIT_PER_NUMBER
- Test: `packages/dialogwright/src/texts/consentRule.test.ts`, `packages/dialogwright/src/server/messages.e2e.test.ts` (extend)

**Interfaces:**
- Consumes: Task 1's `ConsentStore`, `consentNumber`.
- Produces:
  - `type TextConsentMode = 'off' | 'record' | 'required'` in `TextSettings.consent`
  - `recordingTexts(provider, from, keys, record, limits, consent?: { mode: TextConsentMode; app: string; store: ConsentStore; exempt: readonly string[] })`: with `required`, a text to a number whose `latest` is not `granted` (and not in `exempt`, TEXT_LIMIT_EXEMPT) is refused before the abuse limits with `{ id: null, status: 'no-consent', error: 'no consent on record' }`, recorded as a `text_sent` that did not go
  - incoming: a text whose whole body, trimmed and case-folded, is a STOP word (`stop`, `stopall`, `unsubscribe`, `cancel`, `end`, `quit`) is recorded `revoked`; `start` and `unstop` are recorded `granted` (no other word: a `yes` is a reply, not an opt-in); source `keyword`, `asked` "" and `answered` the body; with `TEXT_CONSENT` `off` nothing is recorded

- [ ] **Step 1: Write the failing tests**: `required refuses a number with no consent, and records it`, `required sends to a number whose latest is granted`, `exempt numbers are sent to without consent`, `record keeps STOP but sends as before`, `off changes nothing` (the existing texts tests pass unchanged), `STOP refuses the next text and START allows it again` (e2e through `POST /messages/telnyx`), `each STOP is a record of its own` (two STOPs, two records: the chain keeps facts, never merges them).
- [ ] **Step 2: Run** them and see them fail.
- [ ] **Step 3: Implement**; document the two settings (14.12 rows, 13.17 paragraph, `.env.example`).
- [ ] **Step 4: Run** the tests and the gate.
- [ ] **Step 5: Commit** ("texts: TEXT_CONSENT, no text without consent where an app asks; STOP and START recorded").

### Task 3: The opt-in page

**Files:**
- Create: `packages/dialogwright/src/texts/optIn.ts` (the config, the page's HTML, the submit handler), `packages/dialogwright/src/texts/turnstile.ts` (`verifyTurnstile`), `packages/dialogwright/src/texts/optIn.test.ts`, `packages/dialogwright/src/server/optIn.e2e.test.ts`
- Modify: `packages/dialogwright/src/define/schema/app.ts` (app.yaml `texts.optIn`), `packages/dialogwright/src/converse/business/schema.ts` (agent.yaml `texts.optIn`, the same shape from one zod object exported from `optIn.ts`), the server's app-page mounting (`server/appRoutes.ts` or where an app's pages are mounted) so a route `/<app id>/texts` (GET, POST) is mounted for an app with `texts.optIn`, public; `pnpm check`'s problems for the wording; the page's Content-Security-Policy allows `https://challenges.cloudflare.com` for script and frame on this page only; schemas regenerated; docs 13.17 (the page) and 14.12 (its settings)

**Interfaces:**
- Consumes: Task 1's store, Task 2's settings and sender (the confirmation goes through the app's `Texts`, so it is recorded and limited as any text).
- Produces:
  - `textsOptInSchema` (zod): `{ business: string; purpose: string; wording: string; confirmation: string; terms: url; privacy: url; help: string; version: string }`. `wording` is the box's label; `pnpm check` refuses a `wording` or `confirmation` without "STOP", or without "rates may apply" (case-insensitive), or a `confirmation` without the `business` name, naming the field and its fix
  - settings: `TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY`, `TEXT_OPTIN_TURNSTILE` (`on` default; `off` only for a test or a page with no public address), `TEXT_OPTIN_LIMIT_PER_HOUR` (default 5, per address), `TEXT_OPTIN_LIMIT_PER_DAY` (default 50, in all)
  - `verifyTurnstile(secret: string, token: string, ip: string | null, fetchImpl?: typeof fetch): Promise<{ ok: boolean; codes: string[] }>` (POST `https://challenges.cloudflare.com/turnstile/v0/siteverify`)
  - the record: `source: 'web'`, `asked` the exact `wording` shown, `answered` `"box ticked (page version <version>)"`, evidence `{ version, ipHash (sha256 of the address with a per-server salt), userAgent (first 120 characters), turnstile: true }`
- The page: one form, `tel` input with `autocomplete="tel"`, the unticked checkbox (required), a submit button, the disclosures under it, links to terms and privacy, the business's name in the title; no other fields; usable at phone width; no cookie but the form's token (a signed hidden field, as the shop page's `formToken`).

- [ ] **Step 1: Write the failing tests**: `the page shows the field, the unticked box, the wording and the links`, `a good submit records a web consent and sends the confirmation`, a table `the page refuses and records nothing when` (no token, a failed token, a wrong Origin, a missing form token, the box not ticked, a number that is not one, over the hour's limit for one address, over the day's limit), `a double submit records once`, `check refuses wording without STOP or the rates notice`, `with TEXT_OPTIN_TURNSTILE=off the page takes a consent without Turnstile`, `the page is public and the shop's console pages stay local`.
- [ ] **Step 2: Run** them and see them fail.
- [ ] **Step 3: Implement**; regenerate the schemas; document.
- [ ] **Step 4: Run** the tests and the gate.
- [ ] **Step 5: Commit** ("texts: an opt-in page that records consent and texts a confirmation").

### Task 4: The agent-mode consent action

**Files:**
- Create: `packages/dialogwright/src/converse/consent.ts` (the action's spec, its description, the decision model's question, the record built from the turn), `packages/dialogwright/src/converse/consent.test.ts`
- Modify: `converse/business/schema.ts` (agent.yaml `texts.consent: { record: on | off (default off), say?: { en: string } }` and the reserved name `record_text_consent`, which `pnpm check` refuses as an app action), `converse/policy.ts` (the action offered where `texts.consent.record` is on), `converse/prompt.ts` (offered as a tool), `converse/turn.ts` (run it as `unanswered_question` is run; a round whose only calls are it and `unanswered_question`, with text, is a notes-only round), `converse/trace.ts` (the turn's consent: id, status, the number by its last four), `testing/conversePages.ts` (the policy card lists it), docs: guide chapter 18 (a short section), CLAUDE.md's converse line (the smallest edit, "decided 2026-12-07")

**Interfaces:**
- Consumes: Task 1's store (`ConsentStore`, `consentNumber`); Task 2's mode (a converse app's sender holds to it).
- Produces:
  - action `record_text_consent`, params `answer` (choice `yes` | `no`), `number` (phone; `caller` resolves to the whole calling number as every phone param does)
  - the record: `asked` = the line's last reply before this caller turn, as heard (`Heard`: the characters the carrier reported played; the whole reply where no report came, marked `heardReported: false` in evidence; in a chat, the reply as shown), `answered` = the caller's words of this turn as recognised, `source` `voice` or `chat`; the decision model reads `answered` against `asked` with one typed question (a noul "the caller agreed to be texted", the converse runtime's timeout); status `granted` when the model said yes and the reading is at or above 0.7, `declined` when either is no or they disagree; evidence `{ callId, turn, modelAnswer, reading, heardReported }`
  - `texts.consent.say`: said word for word after a `granted` record, kept in its evidence as `said`
  - its result to the model: one short fact ("Recorded: the caller agreed to texts." / "Recorded: no consent to texts.")

- [ ] **Step 1: Write the failing tests** (turn.test.ts's harness, the fake model and fake decision model, a memory store): `a yes is recorded granted with the question as heard and the caller's words`, `asked is what the caller heard` (a cut-off reply: only the heard characters), `no caller words, no record` (refused), `the model's yes and the reading's no record declined`, `the say line is said after a grant and kept`, `offered only where texts.consent.record is on`, `an app action named record_text_consent is refused by check`, `the audit row names the record by id and the number by its last four`, `a round with only the consent action and text ends the turn`.
- [ ] **Step 2: Run** them and see them fail.
- [ ] **Step 3: Implement**; regenerate the schemas.
- [ ] **Step 4: Run** the tests and the gate.
- [ ] **Step 5: Commit** ("converse: record_text_consent, the caller's consent to texts kept with the words asked and answered").

### Task 5: The wheel shop and the test line

**Files:**
- Modify: `apps/wheelshop-agent/agent.yaml` (`texts.consent: { record: on, say: ... }`, `texts.optIn` with the shop's wording, terms and privacy links to dialogwright.com), its instructions where the request journey asks about texts (call the action when the caller answers), its policy pages (regenerated, the diff read), its tests (a call through the consent action; the photo text refused without a consent and sent with one), `apps/wheelshop-agent/.env.example` (`TEXT_CONSENT=required`), `apps/wheelshop-agent/CLAUDE.md` and `DESIGN.md` (a paragraph each)
- Modify: `site/privacy.html` and `site/terms.html` (the opt-in page and the voice record described; the page's address left as a placeholder sentence until the address exists)
- Measure: the wheel shop's simulated callers (eval/personas.yaml, the retail personas, 4 runs, voice and chat, `--judge none`) for how often the model calls the action when the caller answers about texts, and whether a photo text is ever refused for want of a record on a call whose caller said yes

**Interfaces:**
- Consumes: Tasks 1 to 4.

- [ ] **Step 1: Write the failing tests** in `apps/wheelshop-agent/src/app.test.ts`: `a caller's yes to texts is recorded, and the photo text goes`, `with no consent recorded the photo text is refused and the shop still gets its summary`.
- [ ] **Step 2: Run** them and see them fail.
- [ ] **Step 3: Implement** the wording and the config; regenerate the policy pages; update the pages and docs.
- [ ] **Step 4: Run** the tests, the gate, and the simulated callers; read every call where texts were asked about.
- [ ] **Step 5: Commit** ("wheelshop-agent: consent to texts recorded on the call, and an opt-in page").

## After the plan (the controller, with Jason)

The test line, on the test line's machine: its settings and strings brought up to date; a Cloudflare tunnel to a subdomain of dialogwright.com and a Turnstile widget (Jason's sign-in); `TEXT_CONSENT=required` in its settings; a sign-up from a phone, a call whose consent is recorded, a text refused to a number with no consent, `consent:show` for each; then the campaign resubmitted with the page's address and a screenshot of a voice record.
