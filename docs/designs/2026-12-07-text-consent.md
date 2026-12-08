# Text consent: an opt-in page and a voice record, kept as proof (2026-12-07)

## Why

A business's line texts a caller only with their consent, and a carrier's 10DLC review asks to see that consent:
"verifiable opt-in documentation: a publicly reachable opt-in page or a clear consent screenshot showing the
phone-number field and the SMS consent language (including STOP and message-and-data-rate disclosures)" (Telnyx's
review of a campaign, 2026-12-07). A line's consent today is a caller's yes on a call or chat (in agent mode, a
param such as `textOk` read back and confirmed), recorded in the audit with the number by its last four. That is
real consent, but nothing a reviewer can open, and nothing that answers "show me when this number agreed" with the
words asked and the words answered.

Every business that runs a line which texts will meet this review, so it is a capability of the framework, not
the demo's: an app may turn on

1. **an opt-in page**: a public page with a phone-number field, an unticked consent box and the consent wording,
   which records each consent and texts a confirmation;
2. **a voice and chat record**: in agent mode, a runtime action the model calls when a caller answers whether
   they may be texted, whose record the runtime fills with the exact words asked and answered;
3. **a consent store**: every consent, from either, kept whole and in a hash chain, as proof;
4. **a rule at the sender**: where the app asks for it, no text goes to a customer's number that has no consent
   on record.

Decided by Jason Stiles, 2026-12-07: consent is required before a text where an app turns it on (on for the
test line, off by default); the page is protected by Cloudflare Turnstile and by limits; the voice record holds
the words as said and heard, filled by the runtime, never written by the model.

## The consent store (`texts/consent.ts`)

- One append-only file per app per day (`<TEXT_CONSENT_DIR>/<app>/<YYYY-MM-DD>.jsonl`, mode 600, its folder 700),
  a hash chain as the audit's (`prevHash`, `hash`), verified by `pnpm consent:verify <folder>` as `audit:verify`
  does.
- A record: `{ v, id, at, app, number (E.164, whole), status: granted | declined | revoked, source: web | voice | chat |
  keyword, asked (the words shown or said, exactly), answered (the caller's words as heard, or "box ticked" with
  the page's version), evidence, prevHash, hash }`. `evidence` holds what places it: for the page, the page's
  wording version, the time, a hash of the address it came from, the browser's name and Turnstile's verdict; for a
  call or chat, the call's id, the turn, and what the carrier reported played of the question (`Heard`).
- The number is kept whole: the store exists to answer for one number, and it is never in the trace, the
  console's lists or the audit (which keep the last four, with a `consent` row naming the record's id).
- A number's consent is its latest record. A STOP texted in is recorded `revoked` (source `keyword`); START,
  `granted`. The carriers also hold STOP themselves; the store's record is ours.
- `pnpm consent:show <number> [--app <id>]`: every record for a number, with the chain checked: the answer to
  "when did this number agree, to what words".

## The rule at the sender

`TEXT_CONSENT`, a setting of the app: `off` (default: as before), `record` (records kept, texts not held to them)
or `required`: the sender refuses a text to a number whose latest consent is not `granted`, with status
`no-consent` (recorded as a `text_sent` that did not go, as a limited one is). The numbers in `TEXT_LIMIT_EXEMPT`
(the business's own phones) are not held to it. It is a capability's own safety, as the sender's abuse limits
are; which texts need consent stays the app's policy (its rules, `oneOf` on `textOk`).

## The opt-in page

An app page, `/<app id>/texts`, on any app that turns it on (app.yaml for a scripted app, agent.yaml for an agent
app: `texts.optIn`), public.

- **The page**: the business's name, what it texts about, a phone-number field, an unticked box whose label is the
  consent wording, and under it the disclosures: message frequency, "Msg & data rates may apply", "Reply HELP for
  help, STOP to opt out", and links to the business's terms and privacy pages. All of it is the app's own wording
  (`texts.optIn.wording`, `purpose`, `terms`, `privacy`, `help`), said word for word; the framework checks that
  the wording carries STOP and the rates notice and refuses one that does not (`pnpm check`).
- **On submit**: the form's token and Origin are checked; Turnstile's token is checked with Cloudflare
  (`TURNSTILE_SECRET_KEY`; the page refuses to take a consent without it unless `TEXT_OPTIN_TURNSTILE=off`, for a
  test); limits per address and per day (`TEXT_OPTIN_LIMIT_PER_HOUR`, default 5 per address; `_PER_DAY`, default
  50 in all); then the consent is recorded and the confirmation text sent (`texts.optIn.confirmation`, which must
  carry the business's name, HELP, STOP and the rates notice). The page then says what happens next.
- **No other use**: the page asks for a number and consent only; it books, sends and opens nothing else.
- **Where it is served**: by the line's own server, at an address of the business's own (a reviewer must reach
  it with no warning page in front: never a free tunnel's address). For the test line, a Cloudflare tunnel from
  the test line's machine to a subdomain of dialogwright.com (the owner sets it up once).

## The voice and chat record (agent mode)

A runtime action, `record_text_consent`, offered on every turn of an agent app whose `texts.consent` is on, call
and chat alike. Its params: `answer` (`yes` or `no`, as the caller gave it) and `number` (`caller`, or the number
the caller gave). Its description says when: when the caller has just answered whether the business may text
them.

- **The runtime fills the record**, never the model: `asked` is the line's last reply before the caller's answer,
  as the carrier reported it played (`Heard`; in a chat, as shown), and `answered` is the caller's words of the
  turn, as recognised. The model's `answer` is recorded beside them, and the decision model reads the caller's
  words for a yes or a no (as it reads a read-back's yes); a record whose reading does not match the model's is
  kept with both as `declined`, which counts as no consent.
- **A disclosure said after a yes** (optional, the app's own words, `texts.consent.say`): said word for word once
  the consent is recorded, and kept in the record, so a caller hears the rates notice and STOP from a fixed line,
  whatever the model asked.
- Gated and audited as every runtime action (the audit row names the record's id, the number by its last four).
- **After a round of records, the model is asked once more** (decided 2026-12-07, after the simulated callers): a
  round whose only calls are records, taken first as a note's round (`unanswered_question`'s), ended the reply on
  the say line with no question, and the caller's request was lost on 3 of 48 calls. Now the model is always asked
  once more after such a round. Its answer may be empty, ending the turn on what was said, only where the round said
  something (its words, or a granted say line); a round of records that said nothing is an ordinary round, so a
  failure after it says the recovery line and is counted. The say line is kept in the conversation as the line's own
  words, and the model is told only that the line has said the disclosure, never the line's words in its result.

## Not in this design

The scripted engine's own consent slot (its text offer and `textConsent` already record a yes; holding them to
this store is a later step), a console page for consent (the CLI answers for one number), Postgres for the store
(a file per app per day, as the audit's default).

## How it is measured

Tests for each part (the chain, the rule, the page's checks with a fake Turnstile, the runtime's record from a
scripted model). Then the test line, live: a sign-up on the page from a phone, its confirmation text, a call whose
consent is recorded, a text refused to a number with no consent, `consent:show` for each. The 10DLC campaign is
resubmitted with the page's address and a screenshot of the voice record.
