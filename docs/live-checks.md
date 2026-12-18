# Live checks

Some of what DialogWright does can only be confirmed with real accounts: a carrier's webhooks and relay as they behave on a real call, a model reached through a gateway, a sign-in token from a real identity provider. The tests run everything against the carriers' documented examples and against fakes; this page is what is left, written for the person who holds the accounts. Together the checks cost a few cents of call minutes and model requests.

Each check says what to set, what to do, what to look for, and where to record the result. Write the outcome in the [results log](#results-log) at the end of this page, whatever it is, and make the change it asks for when a check finds something the code assumed differently. Keep every number, name and capture fictional or redacted before it is committed: the frame log already masks callers' numbers, but read a capture before you copy it.

## Before you start

- **An app and its settings.** The checks use the utility example (`apps/utility`) unless a check says otherwise. `pnpm configure --app utility --force` writes `apps/utility/.env` with the carrier, the model and the handoff number (a key read with the echo off, never a flag), and `pnpm start --app utility` runs the server with it (`pnpm --filter @dialogwright/example-utility serve` with `ENV_FILE=apps/utility/.env` is the same server without the tunnel). A check that sets a variable adds it to that file, or puts it in front of the command (a variable in the environment wins over the file).
- **A public address.** The carriers post webhooks to `https://<PUBLIC_HOST>`. With `PUBLIC_HOST` unset, `pnpm start` opens a Cloudflare quick tunnel and prints the hostname and the webhook URL (check 7 is whether a carrier's call runs through it); with a named tunnel or ngrok, set `PUBLIC_HOST` to its host name (no scheme, no path). Before a call, `PUBLIC_HOST=<host> pnpm diagnose --app utility` (the line `pnpm start` prints) says what is misconfigured.
- **Where to look.** The server's console prints one line per webhook (`/voice/telnyx <call id> from ...0110`, `/cr-action/telnyx <call id> <status> -> <decision>`), and the startup line says what is in force (carriers, voices, recognizers, chat, sign-in). Each call writes two files under `TRACE_DIR` (default `traces/`): `<call>.jsonl`, the turns, and `<call>.frames.jsonl`, the wire: every frame in and out (`"dir": "in"` and `"out"`), the action callback's fields (`"dir": "http"`) and the server's notes (`"dir": "log"`). The operator console is at `http://localhost:<PORT>/dashboard` on the same machine.
- **Fakes stay off.** Keep `SIGNATURE_CHECK=on` (the default) for every carrier check: a signature that fails is one of the things to find.

## 1. Twilio, unchanged

**Why.** Carriers became plug-ins in this phase; a Twilio number set up before must behave exactly as it did.

**Set.** `VOICE_PROVIDERS=twilio` (or leave it unset), `TWILIO_AUTH_TOKEN`, `HANDOFF_NUMBER`, `PUBLIC_HOST`.

**Do.**
1. Point a Twilio number's voice webhook at `https://<PUBLIC_HOST>/voice/twilio` and call it. Ask about a balance, verify as a fictional customer, and end the call ("no, that's all").
2. Point it back at `https://<PUBLIC_HOST>/voice` (the path from before carriers) and call again.

**Look for.** Both calls greet, run and end the same way. The console shows `/voice/twilio CA... from ...` and then `/voice CA...`, and at each end `/cr-action... -> completed`. No `signature rejected` line. The dashboard names the carrier `twilio` on both. Leave the number on either path: both are supported.

**Record.** Pass or fail in the results log; on a failure, the console lines and the frame log of the call.

## 2. Telnyx

**Why.** Telnyx's TeXML `<ConversationRelay>` is documented, but some of what the engine needs is not; `server/voice/telnyx.ts` lists six assumptions, and `server/voice/__fixtures__/telnyx/webhooks.json` marks the webhooks it could not copy from the docs `ASSUMED`. This check settles them.

**Set.** `VOICE_PROVIDERS=telnyx` (or `twilio,telnyx`), `TELNYX_PUBLIC_KEY` (the account's public key, base64, as the Telnyx portal shows it), `HANDOFF_NUMBER`, `PUBLIC_HOST`. Optionally `TELNYX_VOICE=Telnyx.NaturalHD.astra` to hear a voice the deployment chose.

**Do.** Create a TeXML application whose voice URL is `https://<PUBLIC_HOST>/voice/telnyx` (method POST), give a Telnyx number to it, and call the number. Run the same short call as in check 1 and end it normally.

**Look for, and record each:**

1. **The signature.** No `signature rejected` in the console. If there is one, check `TELNYX_PUBLIC_KEY` and the server's clock (a timestamp more than five minutes off is refused) before anything else.
2. **The voice webhook's encoding and call id.** The console shows `/voice/telnyx v2:... from ...` when the call was accepted. If it shows `/voice/telnyx: missing CallSid` and the call fails, the body was not what the parser reads. Either way, open the request in the Telnyx portal's webhook debugging and note: the content type (form-encoded or JSON), which field carries the call id (`CallSid`, `call_control_id`, `CallControlId`), and whether a JSON body nests it (a Call Control style `data.payload.call_control_id`: the parser reads top-level fields only, so a nested body needs a parser change).
   **Record:** replace the `voice` entry of `__fixtures__/telnyx/webhooks.json` with the captured shape (numbers made fictional), its `source` set to `captured <date>`, and update assumption 1 in `telnyx.ts`. Run `pnpm --filter dialogwright test server/voice` after.
3. **The action callback and the handoff field.** At the end of the call, the console shows `/cr-action/telnyx v2:... -> completed` and Telnyx hangs up. The call's frame log has an `"dir": "http"` line with the callback's fields: note whether the end frame's data came back as `HandoffData`, `handoffData` or another name.
   **Record:** the `action` entry of `webhooks.json` (as above) and assumption 2 in `telnyx.ts`. If the field has another name, the parser must take it: a code change with a test.
4. **`hints`.** `hints` is not a documented TeXML attribute; the engine sends it anyway. Look for any warning or error about it in the Telnyx portal's call debugging, and whether the call ran at all.
   **Record:** "accepted", "ignored" or "refused" for assumption 3 in `telnyx.ts`; if refused, Telnyx's start document must stop sending it (a code change with a test).
5. **Frames for the kit.** From the frame log, copy the `setup` frame, a `prompt` frame (and one with `"last": false` if there is any) and, if you interrupted the agent mid-line, an `interrupt` frame. Redact them (numbers fictional, no names), and add them to `__fixtures__/telnyx/frames.jsonl`, each with `"source": "captured <date>"`.
   **Record:** run `pnpm --filter dialogwright test server/voice/conformance` and note that the kit still passes with the captured frames.
6. **The keypad and barge-in.** Press a menu key when the menu is offered, and talk over a long line. The key should act, and the line should stop where you spoke (an `interrupt` frame in the frame log). These are documented (`dtmfDetection`, `interruptible`) and should behave as on Twilio.
7. **A line cut short, said again.** With `TELNYX_EVENTS="speaker-events tokens-played"`, answer a question at once and listen to the reply. If Telnyx cuts it short (a few hundred milliseconds of it, then silence), the line should come again within a second: the console shows `playback cut short (... s of ~... s), lines said again`, and the frame log has `{ "resaid": ... }` before the line's frames, after the carrier's `agentSpeaking` and `tokensPlayed` events. A line you talk over must not come again.
   **Record:** the timings from the frame log, and whether the second playing was heard; a line said again that you had heard means `RESAY_MIN_FRACTION` is too high for this voice.
8. **The goodbye before the hang-up.** Finish a call ("no, that's all") and, on another, ask for a person. The goodbye, and the line before the transfer, should play in full before Telnyx hangs up or transfers. The frame log has `{ "endAfter": "played", "endHeldMs": ... }` between the line's frame and the `end` (with `TELNYX_EVENTS`; `"estimate"` without). Once, hang up during the goodbye: the log has `"endAfter": "closed"`, no `end`, and the callback hangs up.
   **Record:** `endHeldMs` against `expectedMs`, and whether any of the line was lost; a `"timeout"` means Telnyx sent no report of the line (keep the timings).
9. **A caller who had not finished, with barge-in off.** With `BARGE_IN=none` and `TELNYX_EVENTS` speaker-events, give an account number or an address in two breaths with a short pause ("one two ... three four"), so that the reply to the first part goes out while you are still speaking; then again with a longer pause, a second or so, as a caller thinking of the rest of their address. Each time the two parts should be taken together: the frame log has `{ "callerResumed": { "pauseMs": ..., "intoReplyMs": ... } }` just before the second prompt, then `{ "joined": 2 }`, and the reply reads back the whole number or address. Then answer a question in one breath, wait for the reply, and answer that: nothing should be joined. Also, as you call, say something over the greeting: Telnyx has sent no `clientSpeaking` while the call's first line plays, and whether it ever does is worth a note.
   **Record:** `pauseMs` and `intoReplyMs`, and the gap from your last `clientSpeaking` off to the second prompt (longer than `NO_INPUT_AFTER_SPEECH_MS` means the joining is missed); a split not joined with `pauseMs` over `RESUME_AFTER_PAUSE_MS` or `intoReplyMs` over `RESUME_INTO_REPLY_MS` (raise the one it was over), or an answer to the reply joined to the prompt before it (lower it).
10. **An interrupt the caller did not make, and a reply held.** With `BARGE_IN=speech` and `TELNYX_EVENTS="speaker-events tokens-played"`, stay silent through the greeting on a few calls. If Telnyx's barge-in fires with no `clientSpeaking` (an `interrupt` in the frame log with none before it), the greeting should come again from the start about 2 s later (0.4 s for an interrupt later in the call, once you have been heard): the frame log has `{ "spuriousInterrupt": ... }`, then `{ "resaid": { "reason": "spurious-interrupt", ... } }` before the greeting's frame. Once, talk over the greeting with a short word ("agent"), and once with a long sentence: note whether any `clientSpeaking` on comes, and the gap from the `interrupt` to your prompt (over 2 s, the greeting is said again over you; `RESAY_SPURIOUS_INTERRUPTS=off` is the way back). Then give an address in two breaths with a pause after the house number ("seventy six ... twenty five oak hollow lane"): no reply should be heard between the two, the frame log has `{ "replyHeld": { "outcome": "joined", ... } }` after the first prompt, and the reply reads back the whole address.
   **Record:** the `interrupt`'s `durationUntilInterruptMs` and the gap to any `clientSpeaking`; for the address, `replyHeld`'s `ms` and `utteranceComplete` (a fragment read at or over `GATE_COMPLETE` is not held: note the reading), and any finished answer that was held (`outcome` `sent`, a second of extra silence).

11. **Telnyx's speech model (`TELNYX_SPEECH_MODEL`).** With `TELNYX_TRANSCRIPTION_PROVIDER=deepgram` and `TELNYX_SPEECH_MODEL=flux` (an English app): the startup line says `telnyx recognition deepgram flux`, and the start document's `<ConversationRelay>` has `transcriptionProvider="deepgram" speechModel="flux"`. The call runs with no error in the Telnyx portal's call debugging, and the caller is heard (the `prompt` frames). Note how soon the reply comes after the caller stops (the frame log's last `clientSpeaking` off to the `prompt`) against a call with `TELNYX_SPEECH_MODEL` unset, and whether an address said with pauses still comes as several prompts. Then, with a Spanish locale and no Telnyx recognizer of its own, switch to Spanish and answer in Spanish: note whether it is heard (the server's start warned of it), as check 16.2 does on Twilio.
12. **Telnyx's noise suppression (`TELNYX_NOISE_SUPPRESSION`).** With `TELNYX_NOISE_SUPPRESSION=krisp` (and on another call `aicoustics`), `TELNYX_EVENTS="speaker-events tokens-played"`, call on speakerphone with a television or a radio on near the phone, and answer each question once it ends. The startup line says `telnyx noise suppression Krisp on the caller's audio`, and the start document opens with `<Start><Suppression direction="outbound" noiseSuppressionEngine="Krisp"/></Start>` before `<Connect>`. The call runs with no error in the Telnyx portal's call debugging, and the Telnyx bill shows noise suppression for the call. Compare against a call with it unset, same room and same noise: the `clientSpeaking` blips (an on and off under about 0.3 s with no `prompt` after it) while a line plays, and whether your answers are heard whole. Then make the relay fail mid-call (check 3.1) and note whether the noise is still suppressed after the reconnect (its document does not start suppression again: assumed to run on the call until it ends).
   With `TELNYX_NOISE_SUPPRESSION` unset as well, on the same calls: no `callerResumed` and no `speechOverLine` line comes from blips alone (`MIN_SPEECH_MS`, default 300), and an answer said after a question is never joined to the words before it.
   **Record:** the blips per line with and without it, the engine, and anything said wrongly or missed; whether suppression held across the reconnect (if not, the reconnect's document must start it too: a code change with a test).

## 3. Reconnect after the relay socket fails, and a restart mid-call

**Why.** When the relay's socket drops mid-call, the carrier is expected to post the `<Connect action>` callback, and the engine answers with a new start document so the call resumes. On Twilio this is documented; on Telnyx it is not, and reconnect depends on it. With `SESSION_STORE=file:<dir>` the call is saved after every turn, so a restarted server should resume it too, when the callback reaches it; when the callback arrives while no server is listening, the carrier is expected to use the number's fallback (the document `pnpm fallback` writes), which no test can show. A planned restart relies on one more thing no test can show: that the carrier takes a `<Pause>` before the `<Connect>` in its callback's document, so its socket reaches the restarted server.

**Set.** As in check 2 (and once with check 1's settings for Twilio, as a baseline). For runs b, c and d also `SESSION_STORE=file:sessions`, and the carrier's fallback set to a document from `pnpm fallback --provider <carrier> --number <HANDOFF_NUMBER> --out fallback.xml`, hosted somewhere other than this machine (Twilio: the number's "Primary handler fails" URL; Telnyx: the TeXML application's fallback URL).

**Do.** Four runs, each a call that gets past the greeting and into a form (an answer or two given):
- a. With the memory store (`SESSION_STORE` unset): `kill -9` the server's process and start it again at once. The session was in the killed server's memory, so the engine hangs up rather than resumes; what this run is after is whether the callback arrives. (A Ctrl-C would drain first, and after `DRAIN_MS` the stopping server would answer the callback itself by putting the caller through to `HANDOFF_NUMBER`: also worth seeing once, as `-> dial:closing`.)
- b. With the file store, a crash: `kill -9` the server's process and start it again at once.
- c. With the file store: stop the server and wait 30 seconds before starting it again.
- d. With the file store, a planned restart: `DRAIN_MS=0` and the default `RESTART_PAUSE_S=5`, the server run by its service (`pnpm service`), restarted with `systemctl --user restart` or `launchctl kickstart -k`, so it stops and starts as an update would.

**Look for.** Run a: within a few seconds of the restart, a `/cr-action/telnyx v2:... <SessionStatus> -> hangup` line (or `/cr-action/twilio CA... failed -> hangup` on Twilio): the word before the arrow is the callback's `SessionStatus`, and `-> hangup:<status>` instead means the callback's `SessionStatus` was `completed` or its call status was not a live one, so even a server that still held the call would not have reconnected it. A live call is the carrier's own word for one: Twilio's `in-progress`; Telnyx's `active` (the relay's setup frame says it) or `in-progress` (TeXML's). A callback with no call status at all is reconnected only when its `SessionStatus` is `failed` (an assumption, `telnyx.ts` assumption 6); `-> hangup:unknown` means it carried neither. Note the `SessionStatus` and the call status (`CallStatus`, `callStatus` or another name) the frame log's `http` line shows, if the call's frame log survived. Run b: either `<call>: restored from the session store`, `/cr-action/... failed -> reconnect:1` and `<call>: resumed after a restart`, with the caller hearing "Sorry, I lost you for a moment." and the question they were on, and the form going on with what they had given; or no callback at all on the restarted server (it came while nothing listened), and then whether the caller heard the fallback's line and the handoff number rang. Note how long after the stop the callback came, and whether the carrier tried it more than once. Run c: the fallback, and then `pnpm audit:verify` on the audit folder passes. Run d: on the stopping server, `drain: ... the carrier is told to wait 5 s and connect again` and `/cr-action/... failed -> reconnect:1 after 5 s`; on the restarted one, `<call>: restored from the session store` and `<call>: resumed after a restart` with no callback before them; the caller hears about five seconds of silence, then "Sorry, I lost you for a moment." and the question they were on. An `upgrade refused: the server is restarting` line means the carrier connected before the old server had gone (its pause was not taken, or was shorter than the stop).

**Record.** Whether Telnyx posted the callback, the name and value of its call status field (or that it has none), and its `SessionStatus`. If it did not post it, a dropped Telnyx call cannot reconnect: say so in `telnyx.ts` and in the guide's [13.2](guide/13-channels.md#132-serving-voice-twilio-telnyx-or-both). If its status is another word, or under another name, add it to `telnyx.ts` (`LIVE_STATUSES`, the parser) with a test, and add the captured callback to `__fixtures__/telnyx/webhooks.json`; update assumption 6. For runs b and c: whether the call resumed, whether a callback that found no server reached the fallback (on each carrier), and the time from the stop to the callback. If a failed callback does not reach the fallback, say so in the guide's section 14 and on the home-server guide: then a restart drops a caller whose callback comes while the server is down. For run d, on each carrier: whether the `<Pause>` before the `<Connect>` was taken (the silence, and the time from the callback to the socket on the restarted server), how long the restart took against `RESTART_PAUSE_S`, and whether the call resumed with no one put through. If a carrier connects at once, ignoring the pause, say so in that carrier's file (`voice/twilio.ts`, `voice/telnyx.ts`) and in section 14, and recommend `RESTART_PAUSE_S=0` with the fallback for it.

## 4. Languages on the phone

**Why.** A call in another language depends on how the carriers read the start document's `<Language>` and `<Parameter>` children, the text frames' `lang` and the `language` frame (`set_language`). Twilio documents all of them. Telnyx documents the `<Language>` child (`code`, and per language `voice`, `ttsProvider`, `transcriptionProvider` and `speechModel`), the `<Parameter>` child (echoed in the setup frame's `customParameters`) and the `language` frame; it does not document a text frame's `lang` (its example has `token` and `last` only), nor that a `<Language>` child inherits what it leaves out from the relay element, so those are what a Telnyx call settles. Two more things are read from the docs and need hearing: whether a `<Language>` child's voice and recognizer apply to the call's first language (not only after a switch), and whether a recognizer other than Deepgram flux still sends the partial prompts the no-input wait relies on.

**Set.** None of the example apps has a second locale, so make a scratch one for the check and do not commit it: `pnpm create-app lang-check`, then add `apps/lang-check/locale/es/prompts.yaml` with every line in Spanish (the library fixture's `packages/dialogwright/src/define/fixture/locale/es/prompts.yaml` shows the shape; `pnpm check` lists any line missing), a switch intent (the guide's [13.3](guide/13-channels.md#133-languages-on-the-phone) has one, with its prompt in both locales and examples in the corpus), and in its app.yaml two voices that sound clearly different, with nothing shared on the relay element:

```yaml
voice:
  numbers:
    "+15555550142": es        # the real number you will call for Spanish, in place of this one
  locales:
    en-US:
      voices: { twilio: { voice: en-US-Neural2-F, provider: Google }, telnyx: Telnyx.NaturalHD.astra }
    es:
      tts: es-US
      transcription: es-US
      voices: { twilio: { voice: es-US-Neural2-B, provider: Google }, telnyx: Telnyx.NaturalHD.albion }
      recognition:
        twilio: { provider: Deepgram, model: nova-3-general }
```

Run it with the carrier's settings from check 1 or 2 (`pnpm configure --app lang-check`, then `pnpm start --app lang-check`). Two numbers: one listed under `voice.numbers` for `es`, one not. Delete `apps/lang-check` when the check is done.

**Do, on Twilio and then on Telnyx:**
1. Call the Spanish number. Listen to the greeting.
2. Call the other number, and say the switch intent's words ("can we continue in Spanish"). Then answer the next question in Spanish.
3. On the Spanish call, after a question, start a long answer slowly, with a pause in the middle.

**Look for.**
1. The Spanish call's greeting is in Spanish **in the Spanish voice** (es-US-Neural2-B, or Asher). If it is in Spanish but in the carrier's default voice, the `<Language>` child's settings did not apply to the call's first language: the start document must then put the first language's voice on the relay element (a code change in `server/voice/xml.ts placeLanguages`, with a test). The frame log's `setup` frame should carry `customParameters.locale: "es"`.
2. After the switch, the next line is in Spanish in the Spanish voice, the frame log shows an outgoing `language` frame before it, and your Spanish answer is heard as Spanish (the `prompt` frame's text). On Telnyx, note also whether its `prompt` frames' `lang` changes, and whether a line whose text frame names `es-US` in `lang` is spoken in Spanish before any `language` frame (on the Spanish number's call, from the greeting): that says whether Telnyx reads a text frame's `lang` at all.
3. The frame log shows `prompt` frames with `"last": false` while you were speaking (partial prompts), not only the final one, and the question was not asked again while you spoke. If there are none, the no-input wait cannot be cancelled early on that recognizer.

**Record.** For each carrier: the first-language voice (applied or not), the switch (voice, recognition, the `language` frame taken or refused), partial prompts on nova-3-general (sent or not), and for Telnyx whether the `<Parameter>` reached the setup frame (documented; a check that it does) and whether a text frame's `lang` was read. Update the known limits in the guide's [13.3](guide/13-channels.md#133-languages-on-the-phone) and §11.1 of [design.md](design.md) with what you found, and assumption 4 and 5 in `telnyx.ts`.

## 5. The decision model through OpenRouter and the Vercel AI Gateway

**Why.** The model can be reached through TypeSafe, OpenRouter, the Vercel AI Gateway or a compatible endpoint (`JEV_PROVIDER`). TypeSafe's has been used for every recording; the two gateways have not been called from here, and OpenRouter's base URL is inferred from its documented endpoint.

**Set.** For OpenRouter: `JEV_PROVIDER=openrouter` and `OPENROUTER_API_KEY`. For Vercel: `JEV_PROVIDER=vercel` and `AI_GATEWAY_API_KEY`. Nothing else.

**Do.** For each, run the clinic's text console against the live model and type one sentence:

```sh
pnpm --filter @dialogwright/example-clinic cli --client jev
```

Say `I need to move my appointment to next week`, then quit.

**Look for.** The first lines name the provider and the model (`typesafe/jev-1.13` on OpenRouter, `typesafe-ai/jev-1.16.0` on Vercel) with no warning about a compatible model, and the reply starts the reschedule form, as a call through TypeSafe does. An HTTP error, a 404 (a wrong base URL) or a refusal of the key is a failure.

**Record.** Pass or fail for each, with the error if any. A wrong base URL is fixed in `src/jev/provider.ts` (with its test).

## 6. Web chat with a real identity provider

**Why.** The chat's `jwt` sign-in is tested against keys made in the test. A real provider's published keys, issuer, audience and token claims must be shown to work end to end.

**Set.**
1. A test tenant of any OpenID Connect provider, with an application whose ID tokens the page can get, and a test user. Add a custom token claim, `account_id`, carrying one of the utility's fictional accounts (`55501234`, say), since the provider's own `sub` is not an account the utility knows.
2. In `apps/utility/identity.yaml`, set `signIn.claim` to `account_id` for the check (do not commit it).
3. The server: `CHAT=on`, `CHAT_ALLOWED_ORIGINS=<the origin of the page below>`, `CHAT_SIGNIN=jwt`, `CHAT_JWKS_URL=<the tenant's JWKS URL, https>`, `CHAT_ISSUER=<the tenant's issuer, exactly as its tokens say>`, `CHAT_AUDIENCE=<the application's client id>`, `PUBLIC_HOST=<the tunnel's host>`, and `WIDGET=on` after `pnpm --filter @dialogwright/widget build`.
4. A page, served from the allowed origin, that signs the user in with the provider's own script and mounts the widget with `endpoint: 'wss://<PUBLIC_HOST>/chat'`, the script from `https://<PUBLIC_HOST>/widget.js`, and `getToken` returning the ID token.

**Do.** Open the page, sign in with the test user, open the chat, choose sign-in in the panel, and ask for the balance.

**Look for.** The panel says you are signed in; the console shows the signed-in identity line for the session (the subject the token named, at the sign-in level); the balance is answered without the account number and date of birth being asked. The startup line shows `chat sign-in jwt (<issuer>)`. Then sign in with a token for the wrong audience (another application of the tenant) and see `sign_in_failed` in the panel. No token appears in the console or in any file under `TRACE_DIR`.

**Record.** Pass or fail, the provider's kind (not the tenant's name), and anything about its tokens the guide's [13.5](guide/13-channels.md#135-sign-in-on-the-web-chat) should say (a key algorithm it uses that the engine refuses, a namespaced token claim). Put `apps/utility/identity.yaml` back.

## 7. A carrier through a quick tunnel

**Why.** `pnpm start` opens Cloudflare's quick tunnel so the first hour needs no account. Cloudflare's quick tunnel page does not mention WebSockets, which the call's relay runs on (named tunnels document them), and a quick tunnel has no uptime guarantee and a limit on requests in flight. The tests only read `cloudflared`'s output from samples written in its log format; no test has run it.

**Set.** `cloudflared` installed, `PUBLIC_HOST` unset in `apps/utility/.env` (as `pnpm configure` leaves it), the carrier's settings from check 1 or 2.

**Do.**
1. `pnpm start --app utility --tunnel quick`. Note how long it takes to print the `*.trycloudflare.com` hostname and the webhook URL.
2. In another terminal, run the `pnpm diagnose` line it printed.
3. Paste the webhook into the number (the steps it printed) and call. Run a call through a form to its end, with a pause of a minute or more somewhere in it.
4. Ctrl-C `pnpm start` during a second call, and watch the order the server and `cloudflared` stop in.

**Look for.** Step 1: the hostname within the 30 seconds `pnpm start` waits, and no `[cloudflared] ... ERR` lines. Step 2: `reach` and `console` `ok` (the console a 404 through the tunnel). Step 3: the call greets, runs on the relay's WebSocket (the frame log has `setup` and `prompt` frames), and ends with `/cr-action/<carrier> ... -> completed`; no `reconnect` in the console during the pause (an idle socket closed by the tunnel would show one). Step 4: the server drains (`draining`), the call goes on until it ends or `DRAIN_MS` passes, and only then does `cloudflared` stop.

**Record.** On each carrier: whether the WebSocket ran through the quick tunnel, the time to the hostname, and any reconnect during the pause. If the socket never opens, say so in section 14.3 of the guide and on the home-server guide (the first hour then needs a named tunnel or ngrok), and in `server/start.ts`'s notes.

## 8. Console sign-in from a phone, through the tunnel

**Why.** `CONSOLE_AUTH=token` is tested against the server on one machine, and the console's narrow layout was looked at in a desktop browser at a phone's width. A real phone on a mobile network, through the tunnel, is what an owner will use: the cookie's `Secure` and `SameSite=Strict` over the tunnel's https, a messaging app's link preview, the client address the tunnel reports, and the page on a small screen.

**Set.** As in check 7 (a quick tunnel) or with a named tunnel, plus `CONSOLE_AUTH=token` and `CONSOLE_CLIENT_ADDRESS=cf-connecting-ip`. Once with `CONSOLE_SESSION_KEY` set (`openssl rand -hex 32`) and once without.

**Do.**
1. Start the server and run `pnpm console:link --app utility` on the machine. Send the link to the phone through a messaging app that shows link previews, and wait for the preview to appear.
2. Turn the phone's Wi-Fi off (mobile data only), open the link, and press Sign in. Make a call to the number and watch it in the console.
3. Replay the call from the console. Then Sign out.
4. Open the same link again and press Sign in. Then try a made-up code five times (`/dashboard/login?code=` with 64 hex digits of your own).
5. Restart the server (once with the session key set, once without) and reload the console on the phone, signed in and signed out.

**Look for.** Step 1: the preview does not use the code up (the sign-in still works in step 2). Step 2: the console opens with no sideways scroll, Sign out on screen, and the live call appears. The `console_access` entries in the day's audit file (`sign_in`, `live`, then `replay`) carry the phone's address on the mobile network, not the tunnel's, with `via: tunnel`. Step 3: after Sign out, a reload goes to the sign-in page. Step 4: a used code is refused, and the made-up codes are refused (`sign_in_refused` with `used`, then `unknown`). Step 5: with the key, a signed-in phone stays signed in and a signed-out one stays out; without it, both are signed out. `pnpm audit:verify` passes on the audit folder.

**Record.** The phone's kind and browser (not its owner), whether the preview used the code, the address the access log recorded, and anything the narrow layout got wrong. A preview that uses the code, or an address that is the tunnel's own, is a code change with a test.

## 9. A withheld caller ID, on Twilio and on Telnyx

**Why.** A number the caller withheld is the call's data, carried with a flag, and what the engine's features do with it is the app's (app.yaml's `callerNumber.withheld`: `use`, the default, or `ignore`; the guide's [13.13](guide/13-channels.md#1313-the-number-the-caller-is-calling-from), decided 2026-10-14, [live findings item 26](designs/2026-10-13-live-findings.md)). Twilio's placeholders for a withheld caller ID are known (the keypad spellings of ANONYMOUS, RESTRICTED, UNAVAILABLE and BLOCKED), and the engine refuses them. **Seen on Telnyx (2026-10-13, a call dialled with `*67`):** Telnyx sends no placeholder. Its answer webhook carried the caller's real number in `From`, with the marks of a withheld one beside it (`CallerId="anonymous"`, `FromSipUri="anonymous@anonymous.invalid"`), and its setup carried the number again as `customParameters.telnyx_call_from`; the engine kept it and offered it back. Telnyx's provider reads any one mark as a withheld number, and the start document carries `dialogwright_withheld=true` to the setup, beside the number (fix 1 of [the live findings](designs/2026-10-13-live-findings.md), made a flag by item 26).

**Set.** An app with such a slot: the engine's fixture `packages/dialogwright/src/testing/callback` shows the shape (a `phone` slot with `callerNumber: { countryCode: '1' }` and an `offer_phone` line); add the same to a scratch copy of the utility example's form that asks for a number, or to your own app. The texting fixture (`src/testing/texting`) also looks the caller up by the number at the call's start. The carrier's settings from check 1 or 2.

**Do.** On each carrier, call twice from a phone you own: once with its caller ID shown, and once withheld (`*67` before the number in the US, or the phone's own setting). Reach the form's number question each time. On Telnyx, once withheld, make the relay drop mid-call (as check 3 does) so the call reconnects. Then, on Telnyx, once more withheld with the app's `callerNumber: { withheld: ignore }`.

**Look for.** With the caller ID shown: the line offers the number by its last four, and a yes fills it; the console's `call_started` shows the last four on both carriers. Withheld, on Twilio: the line asks the slot's question with no offer, and the trace's first record has `"callerNumber": "none"`. Withheld, on Telnyx: the server's log says `from …0142 (withheld)`; the start document (the frame log has none, the carrier's debug log does) carries `<Parameter name="dialogwright_withheld" value="true"/>`; the console's `call_started` (and a reconnect's) shows `…0142 (withheld)`; by default the line offers the number and the lookup runs (the first trace record has `"callerNumber": "kept"`, `"callerPrivacy": "withheld"`); with `withheld: ignore` the line asks with no offer and nothing is looked up (`"callerNumber": "ignored"`); and no trace, frame log or log line holds the number whole. The frame log's `/cr-action` line keeps the marks (`CallerId`, `FromSipUri`) readable. Note whether the action callback carries the marks too, and any other field the withheld webhook carries that holds the number.

**Record.** For each carrier, what a withheld webhook and setup carry, and whether an offer was made. A mark not yet read (another field, another word) goes into `withheldMarked` (`server/voice/telnyx.ts`) with a test, and into the guide's 13.13.

## 10. The number called, and the caller's number for an app, on Twilio and on Telnyx

**Why.** Every app's code reads the numbers (`callerOf(s)`, `calledOf(s)`, the guide's [13.13](guide/13-channels.md#1313-the-number-the-caller-is-calling-from)); it reads the number called from Twilio's `to` and from Telnyx's `customParameters.telnyx_call_to`. Telnyx's is seen in a live setup frame, never yet read by an app on a live call; and the call-start lookup, the text offer and its `offer` audit row have run only in the harness.

**Set.** A scratch copy of the engine's fixture `packages/dialogwright/src/testing/texting` (its lookup, its `textTo` offer and its `sendUpdates` held by the `callerNumber` rule), or your own app with the block. Add the number you will call from to the fixture's records in the copy, as a mobile. The carrier's settings from check 1 or 2.

**Do.** On each carrier, call from that phone with its caller ID shown: open a request, say yes to the text offer, and yes at the summary. Call again and say no to the offer. Then once withheld.

**Look for.** The trace file's first record: `"callerNumber": "kept"`, the event's `callerNumber` masked to its last four and its `calledNumber` whole (the business's own, app.yaml's `records`), and one gate event, `findCallerByPhone` with purpose `caller-lookup` and its param masked. The offer said by the last four, and `sendUpdates` allowed after the yes with its `callerNumber` line `textTo is the caller's number`. The day's audit file: one `offer` row per call with the line as said and the answer (`yes`, then `no`), and `pnpm audit:verify` passes. Withheld on Twilio (a placeholder, no number): no gate event at the start, no offer, and the summary read with no texts. The console's `call_started` and the frame log never show the caller's number whole.

**Record.** For each carrier, whether the number called arrived and where, and anything masked whole that should not be, or shown whole that should be masked. A number called in another place is a provider change (`setupCalledOf`) with a test, and a line in the guide's 13.13.

## 11. Call data: a custom parameter and a webhook field, on Twilio and on Telnyx

**Why.** An app's `callData` (the guide's [13.14](guide/13-channels.md#1314-the-data-a-call-or-chat-comes-with-calldata)) reads a custom parameter off the setup, and a field of the answer webhook that the start document echoes back as a `<Parameter>` named `dw_<key>`. The kit checks both against each carrier's documented shapes; that Telnyx hands an echoed `<Parameter>` back beside its own `telnyx_*` keys, and which fields its TeXML voice webhook carries, are not yet seen on a live call (its conformance fixture marks them `ASSUMED`).

**Set.** A scratch copy of the engine's fixture `packages/dialogwright/src/testing/callback` (its `callData` reads `param.queue`, `param.accountRef`, `setup.forwardedFrom` and `webhook.SipHeader_X-Referral`), or your own app. Change its `referral` key to a field the carrier's voice webhook carries on an ordinary call (`webhook.ForwardedFrom` or `webhook.CallerName` on Twilio; `webhook.CallSessionId` or `webhook.Direction` on Telnyx), and add `startParameters: { queue: env.CALLBACK_QUEUE }` with `CALLBACK_QUEUE=priority` in the `.env`, so the start document carries a custom parameter of the app's own. The carrier's settings from check 1 or 2.

**Do.** On each carrier, call and set up a callback (a name, yes to the offered number, "an order", yes).

**Look for.** The start document (the carrier's request log) has `<Parameter name="queue" value="priority"/>` and `<Parameter name="dw_referral" value="..."/>`. The frame log's setup has `customParameters` with `queue` as sent, `dw_referral` as `•`, and every other custom parameter (Telnyx's `telnyx_*` keys) as `redacted`, the numbers by their last four. The trace file's first record has the event's `callData` with `queue: priority` and `referral: "•"`; the day's audit file has `callData.queue: priority` on the `call_started` row. The completion says "within the hour". Then cut the relay (as in check 3): the reconnect's start document carries `dw_referral` again, and the call keeps its call data.

**Record.** For each carrier, whether each parameter came back, under which name, and anything written whole that should be masked. On Telnyx: replace the `callData` entry of `server/voice/__fixtures__/telnyx/webhooks.json` with what was seen (its `source` set to `captured <date>`), and the guide's 13.14 table row. A parameter Telnyx drops or renames is a provider change with a test.

## 12. A transfer to a SIP target with headers, on Twilio and on Telnyx

**Why.** An app's `transfer` (the guide's [13.15](guide/13-channels.md#1315-where-a-handoff-goes-and-what-goes-with-it-transfer)) dials a `sip:` target with the headers it sends appended to the `<Sip>` URI (`sip:desk@host?X-Reason=live-agent&X-Queue=priority`, each value percent-encoded). Twilio documents this for TwiML (`x-` headers and `User-to-User`, under 1024 characters). Telnyx's TeXML `<Dial><Sip>` page documents the URI but not custom headers, so its provider writes the same URI and its conformance fixture marks it `ASSUMED`; that the headers reach the SIP endpoint on each carrier, and that a phone number target is dialed with none, are not yet seen on a live call.

**Set.** A SIP endpoint that logs the INVITEs it receives (a softphone or a PBX on its own SIP domain, reachable from the carrier; on Telnyx, one on the same account or outside Telnyx: Telnyx strips custom headers across accounts and to the phone network). A scratch copy of the engine's fixture `packages/dialogwright/src/testing/callback`, whose `transfer` routes its priority queue (`callData` `queue`, a custom parameter) to `PRIORITY_LINE` with `X-Queue`, and every handoff with `X-Reason`, `X-Source`, and `X-Account-Ref` (the account reference by its last four). Add `startParameters: { queue: env.CALLBACK_QUEUE, accountRef: env.CALLBACK_ACCOUNT }` with `CALLBACK_QUEUE=priority` and `CALLBACK_ACCOUNT=AC-55501234`, and set in the `.env` `PRIORITY_LINE=sip:<user>@<your SIP host>`, `CALLBACK_DESK` to a phone you can answer (E.164), and `SECURITY_DESK` and `MAIN_LINE` (the default) to either. The carrier's settings from check 1 or 2.

**Do.** On each carrier, call and say "can I talk to a person". Then, with `startParameters` taken out (and its variables unset), call again, ask for a callback, and say nothing three times at the name question (the callback desk, a number).

**Look for.** The server's log line `dial:live-agent to PRIORITY_LINE`, and the dial document (the carrier's request log) with `<Dial><Sip>sip:...?X-Account-Ref=...&amp;X-Reason=live-agent&amp;X-Source=ivr&amp;X-Queue=priority</Sip></Dial>`. The SIP endpoint's INVITE carries each as a header (`X-Queue: priority`, `X-Reason: live-agent`), the account reference by its last four. The frame log's line `{ "transfer": { "target": "PRIORITY_LINE", "sent": [...] } }`; the day's audit file's `handoff` row with `target: PRIORITY_LINE` and `headers` (the names only). The second call rings the callback desk's phone; its log line says the headers were left out (a phone number carries none), and so does its frame log (`dropped: [{ "name": "X-Reason", "why": "number" }, ...]`). The console's handoff card shows each target masked (a SIP address by its host, a number by its last four).

**Record.** For each carrier, whether each header arrived on the INVITE, under which name and case, with what value (percent-decoded or not), and whether `User-to-User` arrives if added (`User-to-User: callData.accountRef`). On Telnyx: replace the `dial` entry's `source` in `server/voice/__fixtures__/telnyx/webhooks.json` with `captured <date>`, and the guide's 13.15 table row. A header a carrier drops, renames or needs written another way (a `<Sip>` attribute, a `<Header>` child) is a provider change with a test.

## 13. Routes, business hours and the start hook, on Twilio, on Telnyx and on the web chat

**Why.** routes.yaml (the guide's [routes.yaml](guide/02-the-files-one-by-one.md#routesyaml-optional)) decides as the call starts, once the caller is verified and after a form, on business hours, the number called, the call data, the facts the start hook wrote and a predicate. Each is held by unit tests and the engine's fixture's scripted calls at a fixed clock; none is yet seen on a live call: what each carrier sends as the number called, the latency the start hook adds at pickup, the hours on a server whose own time zone is not the hours', and a restart after the route after identity ran.

**Set.** A scratch copy of the engine's fixture `packages/dialogwright/src/testing/routed` (Example Service Line) served on each carrier (check 1 or 2's settings) and on the web chat (`CHAT=on`). Its `.env`: `SPANISH_LINE` set to a second number of yours on the carrier, as E.164; `AFTER_HOURS_DESK`, `VIP_DESK` and `MAIN_LINE` to phones you can answer; `SESSION_STORE=file:sessions`. Run the server with `TZ` set to a zone other than `America/New_York` (for example `TZ=Europe/Berlin`). Edit app.yaml's `hours` so its open hours end (and the billing desk's close) a few minutes from now, in New York time.

**Do.**
1. Call the main number while the line is open: the greeting. Call the Spanish line's number: the greeting in Spanish (app.yaml's `voice.numbers`, `env.SPANISH_LINE: es`: the server's start log names `numbers by language: …NNNN (SPANISH_LINE) starts in es`). Call from the vip account's number (set `ACCOUNTS[1].phone` to your phone, E.164): straight to `VIP_DESK`.
2. With the region parameter (`startParameters: { region: env.REGION }`, `REGION=north`): the outage notice before the greeting. With `REGION=down`: the greeting, and the server's log names no failure of the call (the lookup failed soft).
3. Ask for a person a minute before and a minute after the billing desk's close: `MAIN_LINE`, then `AFTER_HOURS_DESK`. Call a minute after the line's close: the closed line and goodbye, no greeting.
4. Check on a request as Avery (past due): verified, then the payment plan first. Restart the server (check 7's planned restart) right after the plan's question, answer it after the carrier calls back: the plan is set up and the status follows, and the route after identity is not run again.
5. Move the hours to a holiday (add today to `closed`) and to the day daylight saving changes in New York (set the server's clock or the fixture's dates to it): closed on the holiday; open and closed at the right local hours across the change.
6. On the web chat: a start route that ends (closed), one that enters a form (add `then: form` with `greeting_offer`), and one that switches language (a `callData: { from: chat.lang }` key and a route on it).

**Look for.** The trace's start record's `routes` (`[{ point: 'start', rule: 3, outcome: 'continue' }]` for the outage notice, rule numbers as people count) and the audit's `route` rows, never a value. The number called as each carrier delivers it on the answer webhook (Twilio's `To`, Telnyx's; with or without `+`, a country code) matches `SPANISH_LINE` written as E.164: the start document's `<Parameter name="locale" value="es"/>`, and the Spanish line's outage notice in Spanish (no `set_language` frame: the call starts in it). The frame log's `{ routes: [...] }` line on each turn a route was taken, and replaying that log (`pnpm --filter <app> cli --replay <frames.jsonl>`) starting a Spanish-line call in Spanish (the setup frame's `locale` parameter is logged). The time from the carrier's setup to the first audio line with the start hook and without it (the hook runs before the greeting). The hours judged in New York time whatever the server's `TZ`. After the restart, the saved session's `identityRouted: true`.

**Record.** For each carrier: the number called as delivered, whether `voice.numbers` matched it, on Telnyx the Spanish-line call's setup frame's `customParameters.locale` in the frame log (`es`; the server's log says "the setup carries no locale parameter" where the carrier dropped the start document's parameters, and the call then starts in English), the start hook's added latency at pickup, each boundary's result (a minute either side), the holiday and the daylight saving change, the restart. A carrier that delivers the number called in a form `sameNumber` does not match is a change to `channel/callerNumber`'s reading with a test; a latency a caller would notice is a note in the guide's start hook section.

## 14. Several apps on one server: two numbers, on Twilio and on Telnyx

**Why.** A host file (`host.yaml`, the guide's [14.15](guide/14-running-it.md#1415-several-apps-on-one-server-hostyaml)) picks each call's app by the number called at the answer webhook, and names the app in the start document's custom parameter `dialogwright_app`, which the setup reads back (else its own number called). Twilio hands custom parameters back in the setup as the tests' frames do; that Telnyx hands back this one as it does callData's `dw_<key>` echoes is not yet seen on a live call.

**Set.** A host file over two apps (the clinic and the utility, say) with a number of each carrier pointing at each, the numbers in the server's settings file beside host.yaml, and `pnpm start --host host.yaml`.

**Do.** On each carrier, call each number, and once a number the host file does not list (or the default's alone).

**Look for.** Each call's greeting is its app's; the server's log has `/voice/<carrier> <call> from ...<last four> (app <id>)`; the call's frame log's setup frame has `dialogwright_app` among its custom parameters; its trace is in `TRACE_DIR/<app id>/` and its audit in `AUDIT_DIR/<app id>/`. The console's replay rows start with each app's name.

**Record.** For each carrier, whether `dialogwright_app` came back in the setup, and the number called as delivered. If Telnyx drops the parameter, the setup's own number still picks the app (the guide's 13.13): record it, and the fallback is what holds there.

## 15. The carrier fixes of 2026-10-13, on Telnyx (and Twilio unchanged)

**Why.** Fixes 1 to 4 of [the live findings](designs/2026-10-13-live-findings.md) were built from live calls and are held by tests on captured shapes; the next sitting checks them on each carrier.

**Do and look for.**

1. **A withheld number** (check 9 above, on Telnyx): the number kept with its flag and offered by default, `…0142 (withheld)` on the console, no whole copy of the number anywhere; with `withheld: ignore`, no offer and no lookup; then a reconnect, and a restart mid-call with `SESSION_STORE=file:sessions` (check 3), each still marked withheld. On an ordinary call, the frame log's `/cr-action` line shows `CallerId` and `FromSipUri` by their last four (`…0142@sip.telnyx.com`) and `ToSipUri` whole (the business's own).
2. **Telnyx's voice on the relay element.** An app with two locales, each with a Telnyx voice of its own (`voice.locales.<tag>.voices.telnyx`): the greeting is heard, in the start locale's voice, on a call to each locale's number; then switch language mid-call (`set_language`, "en español") and listen for the other locale's voice. Then the two limits: (a) one locale with a Telnyx voice and the other with none (`pnpm check` and the server's start warn of it): start in the voiced locale and switch; note whether the other language is read in the start language's voice or in Telnyx's default for it; (b) start in the locale with no voice: note which voice the greeting has, and whether any is heard at all. Write the answer into the guide's 13.3 and drop the warning if a switch never keeps the voice.
3. **The goodbye after the last line.** With `TELNYX_EVENTS="speaker-events tokens-played"`, end calls on a long goodbye and on a transfer's line, in the voice the line uses: each plays to its end before the hang-up or transfer, and the frame log has `{ "endAfter": "played", ... }`, never `timeout`. Note `endHeldMs` against `expectedMs` for each: the ratio says whether `END_PLAYBACK_FACTOR`'s default (2) is generous enough, or more than is needed.
4. **Barge-in per carrier.** A server with both carriers, `BARGE_IN=any` and `BARGE_IN_TELNYX=none`: the startup line says `barge-in any (telnyx none)`; on Telnyx a caller cannot talk over a line (the start document's `interruptible="none"`), and on Twilio they can, as before.

**Record.** One row per carrier and fix in the results log, and anything that differed in the design's As built.

## 16. The language fixes of 2026-10-13, on Twilio and on Telnyx

**Why.** Fixes 8 to 10 of [the live findings](designs/2026-10-13-live-findings.md) are held by tests on the documents and the lines; two things only a carrier settles are left: whether Telnyx takes a tag with no region, and whether a language with a recognizer of its own keeps it after a switch.

**Set.** A scratch copy of the routed fixture (check 13's settings), which now names `voice.locales.es` (`es-US` spoken and heard, Deepgram `nova-3-general` on Twilio) and its Spanish labels (`locale/es/intents.yaml`, `forms.yaml`). `pnpm diagnose` should say `ok  languages: en-US as en-US; es as es-US, ...`.

**Do and look for.**

1. **A regional tag.** Call the Spanish line on each carrier: the greeting in Spanish, no application error, and the start document's `<Language code="es-US" .../>`.
2. **A recognizer per language.** On Twilio, call the main number and switch to Spanish ("en español", or a Spanish line routed mid-call), then answer in Spanish: heard (the `prompt` frame's text), with no "Error connecting to Deepgram Flux" in the Twilio debugger and no reconnect in the frame log. Then take `recognition` out of the copy's `voice.locales.es`: `pnpm check` and the server's start warn of it, and a call that switches may fail as before (note whether it does). Then set it to `recognition: { twilio: {} }` (the `<Language code="es-US"/>` names nothing): note whether Twilio keeps the start language's recognizer after the switch (the error again) or gives Spanish a default of its own, and which (the Twilio debugger, the `prompt` frames).
3. **A bare tag.** Set the copy's `tts` and `transcription` to `es` and call the Spanish line on Telnyx (`pnpm diagnose` fails a bare `tts` where the server answers on Twilio). Note whether Telnyx takes it. Then, on Twilio, `tts: es-US` with `transcription: es` (a bare transcription alone, which `pnpm diagnose` only warns of): note whether Twilio takes the start document (`transcriptionLanguage="es"` on a call that starts in Spanish). Write both answers into the guide's 13.3, `bareTagFinding` in `channel/speechLanguages.ts` and diagnose's statuses.
4. **The English-only list.** Read `ENGLISH_ONLY_MODELS` (`channel/voiceProviders.ts`, `deepgram: ['flux']`) against Deepgram's own table of models and the languages each hears, and the recognizers Twilio's and Telnyx's references list: add each English-only model the carriers can be given, with where it says so, and correct the comment.
5. **Labels.** On the Spanish line: "Claro, le puedo ayudar a reportar un problema" (never the English label); for a past-due account checking on a request, the payment plan and the request it goes back to named in Spanish ("preparar un plan de pago", "revisar una solicitud").

**Record.** One row per carrier and step in the results log.

## 17. The language key from the greeting, on Twilio and on Telnyx

**Why.** Follow-up 17 of [the live findings](designs/2026-10-13-live-findings.md) takes a menu key from the greeting (`fromGreeting: true`). The tests hold that the engine takes the key from both carriers' frames, under every `BARGE_IN`; what the caller hears around it is the carrier's, and only a call says it.

**Set.** A scratch copy of the routed fixture (check 13's settings), with an informational `spanish` intent (`locale: es`, `promptId: switched_to_spanish`, the line in `prompts.yaml` and `locale/es/prompts.yaml`), a menu entry `{ digit: "9", intent: spanish, fromGreeting: true }`, and a greeting, written `interruptible: true`, that ends "Para español, oprima 9." `pnpm check` should say nothing of the 9. Call the main number (not the Spanish line).

**Do and look for.** On each carrier, with `BARGE_IN=any`, then `BARGE_IN=none` (and once `BARGE_IN_TELNYX=none` with `BARGE_IN=any`, to see the carrier's own):

1. **The key arrives.** Press 9 early in the greeting: the frame log has the `dtmf` frame while the greeting plays (between the greeting's `text` frame and any `info` or playback event that says it finished), the key's turn has `menuKey: { "digit": "9", "intent": "spanish" }`, and the console's call page says "menu key 9 taken before the menu was offered (spanish)".
2. **Whether the greeting stops.** Under `any`, the greeting should stop at the key; under `none`, it should play to its end. Note what was heard either way, and, on Telnyx, the order of the `dtmf` frame and any `interrupt` frame (a `dtmf` before the `interrupt` leaves the interrupt to be read by the next words; the engine clears it when the key is taken).
3. **The switch mid-line.** Under `none`, the `language` frame goes out while the greeting still plays: listen to whether the rest of the greeting stays in English and the Spanish lines follow in Spanish, in the Spanish voice, with no gap longer than a second and nothing cut; then answer in Spanish and look for the Spanish words in the next `prompt` frame (the recognizer switched).
4. **A double press.** Press 9 twice, quickly, under `none`: "Muy bien, seguimos en español." is said once.
5. **Another key.** Press 1 at the greeting: nothing happens (the 1 waits for the menu), and the call goes on as before.

**Record.** One row per carrier and barge-in in the results log; write what was heard into the guide's 13.3, in place of "documented rather than yet confirmed".

## 18. Speech over a line the caller cannot interrupt, on Telnyx and on Twilio

**Why.** `SPEECH_OVER_LINE` ([the guide's 13.16](guide/13-channels.md#1316-speech-over-a-line-the-caller-cannot-interrupt)) was built from one live Telnyx call with `BARGE_IN=none`, where background speech over the greeting and the re-asks put the caller through to a person. The tests hold it on captured frame shapes and timings; whether the start and the end it works out match what a caller hears is a call's to say.

**Set.** The utility example, `BARGE_IN=none`, `SPEECH_OVER_LINE` unset (the startup line says `speech over a line unless-miss`), `NO_INPUT_MS` as it is. On Telnyx, `TELNYX_EVENTS="speaker-events tokens-played"`. A speakerphone and a second person, or a radio, near the phone.

**Do and look for.** On each carrier:

1. **Noise over the greeting.** Call, and have the other person (or the radio) talk while the greeting plays, saying nothing the app does. The greeting plays to its end, nothing is said over it, and the question is asked again after the no-input wait from the greeting's end. The frame log has `{ "speechOverLine": { "mode": "unless-miss", "afterMs": ..., "expectedMs": ..., "start": ... } }` before each such prompt (`start: "speaking"` on Telnyx where it reported the speech, `partial` on Twilio where partial transcripts came first, else `arrival`), the turn's record a `speechOverLine` gate row `set_aside`, and the console the note under the greeting. Note `expectedMs` against how long the greeting really played.
2. **A request over the greeting.** Say what you want (the app's own words for a request) over the greeting: it is acted on at once, as before.
3. **After the line.** Wait for a question to finish, then say something the app does not do: the no-match line, as before, with no `speechOverLine` line.
4. **Three in a row.** Keep the noise going over the greeting and each line after it: the call is never put through to a person for `max-attempts` on noise alone.
5. **Just before the end.** Answer a yes-or-no question with a "yes" a moment before it finishes: note whether it was taken (it should be, a yes is no miss) and, for a miss said just before the end, how long until the question came again.
6. **Noise near a line's end.** Have the noise stop just before a question ends and answer just after it: the answer is a turn of its own (a miss is said), with no `speechOverLine` line.
7. **A line said again.** With a line Telnyx reports cut short and says again (check 15), answer just after the second playing's end: a turn, and the no-input wait from that end.
8. **`take` and `ignore`.** With `SPEECH_OVER_LINE=take`, step 1 is the old behaviour (each miss said over the line, counted); with `ignore`, step 2's request over the greeting is not taken, and the question comes after the no-input wait.
9. **The carrier's cut.** With barge-in by speech on (`BARGE_IN_<CARRIER>=speech`), on a line that sends a long `interruptible: false` line and an interruptible question after it together, speak over the end of the question with something the app does not do. The carrier cuts the question, and the no-match line is said at once: no silence until the no-input wait, and no `speechOverLine` line before the prompt (the server log says the estimate placed it over the lines and the carrier cut them). Seen 2026-11-25 on Telnyx before the fix: the estimate put the long line 2.6 s past its real end, and the miss was set aside.

**Record.** One row per carrier and step in the results log; any gap between `expectedMs` and the playback heard, and anything that differed, in the design's As built ([2026-11-08](designs/2026-11-08-speech-over-a-line.md)).

## 19. A correction at an agent app's read-back, on the phone

**Why.** An agent app's change with `readBackChange` ([the guide's 18.5](guide/18-agent-mode.md#185-the-read-back)) reads a correction back by its changed values alone, after the caller heard the full read-back and turned it down (the maintainer's decision, 2026-11-25, after a caller sat through the whole read-back again after each correction). The tests hold it on scripted models; whether the model leaves the corrected value to the short read-back, and how the short read-back sounds, is a call's to say.

**Set.** The wheel shop on the converse runtime (`apps/wheelshop-agent`), on Twilio and on Telnyx, a number on no dealership account.

**Do and look for.**

1. **A correction.** Set up a repair request and, at the read-back, say no and correct one detail ("It's a 2022 Toyota Tacoma"). The line says only the changed detail ("Got it, your 2022 Toyota Tacoma. Is everything else right?"), and the model says nothing of the value before it. Say yes: the request is sent with every value, the corrected one among them. The console's call view shows the short read-back; the trace's `readBack` has `changes: ["vehicle"]` and the audit's `confirmed` row `short: true`.
2. **A second correction.** At the short read-back, correct another detail (the window): only that one is said.
3. **Hear it all.** At a short read-back, ask to hear the whole request again: the full read-back is said.
4. **Cut in.** Speak over the full read-back early with a correction: the read-back after it is the full one (nothing heard to compare with).

**Record.** One row per carrier and step in the results log, and anything the model said of the value before the short read-back.

## 20. Answering the line at an agent app's root, on the phone

**Why.** At the root of an agent app with journeys, a turn that answers the line's own last question is never unclear ([the guide's 18.7](guide/18-agent-mode.md#187-journeys)), and the second guidance helps kindly rather than telling the caller they have not given what was asked (the amendment of 2026-11-25 to [the journeys design](designs/2026-11-12-journeys.md#amendment-2026-11-25-an-answer-to-the-line-is-never-unclear-and-kinder-guidance)). On 2026-11-25 live callers describing the damage to a wheel were read as unclear, and one was told off for it. The tests hold the rule on scripted readings; how the decision model reads real speech is a call's to say.

**Set.** The wheel shop on the converse runtime (`apps/wheelshop-agent`), on Telnyx and on Twilio, a number on no dealership account.

**Do and look for.**

1. **Start by describing the damage.** At the greeting, describe the damage to a wheel without asking for anything ("I've got curb rash on my car"). The request starts, or the line asks about it; it never guides you as if it could not follow.
2. **Answer the line's question.** Answer whatever the line asks next in a few words ("It's scratched up", "The two on the passenger side"). Never told off: the console's call view shows no unclear turn, and the trace's `route` has `answers` at 0.5 or above wherever `task` read none on top.
3. **Two turns it cannot follow.** Say two unrelated things in a row: the second reply says what the line can do and what to say, kindly, and never that you have not given what it asked for.

**Record.** One row per carrier and step in the results log, with each turn's `task` and `answers` readings from the trace.

## 21. A read-back said again held, on the phone

**Why.** On an agent app with `readBacks.holdAfterCut` on (the default; [the guide's 18.5](guide/18-agent-mode.md#185-the-read-back)), a read-back the caller spoke over before hearing it is said again whole and not interruptible when the model calls the same change again, the brief read-back (`readBackBrief`) where the action has one, and speech that began while it played is ignored, not held (the maintainer's decision, 2026-11-26: simulated callers who talk over every long reply never got a change confirmed, each read-back cut and read again until the turn limit). The tests hold it on scripted models and carriers; how each carrier treats a text frame sent `interruptible: false` (undocumented on Telnyx, [telnyx.ts](../packages/dialogwright/src/server/voice/telnyx.ts) note 7), and whether the line's estimate of the held line's end fits the voice (on Twilio, which reports nothing of a line's playback, the line counts it played at 85% of its estimate), is a call's to say.

**Set.** The wheel shop on the converse runtime (`apps/wheelshop-agent`), on Twilio and on Telnyx, a number on no dealership account.

**Do and look for.**

1. **Cut in, then talk over the second.** Set up a repair request and speak over its read-back early with "wait, what?". The model calls the request again: the brief read-back is said ("That's ..., your ..., ... Is that right?"). Talk over it: it plays on to its end, and nothing you said over it is answered. The frame log has `{ "ignoredOverHeld": <chars> }` for each utterance, and the console's call view shows "speech over a held line ignored (N chars)" on the next turn.
2. **The question follows, then a yes.** After it has played, say "yes": the request is sent. The trace's `readBack` has `held: true` and `brief: true`, and the audit's `confirmed` row `held: true`.
3. **Begin near the end.** Again, start speaking just before the held read-back ends and go on after it: the whole utterance is ignored (its speech began while it played), and the next thing you say is taken.
4. **A voice faster than the estimate (Twilio).** Wait for the held read-back's very end and say "yes" at once: it is taken. Note in the results log if it was ignored (the estimate's end fell after the voice's).
5. **Once.** Say "no" to the held read-back: the one after it can be talked over again.
6. **The carrier's own handling (Telnyx).** Talk over the held read-back and read the frame log: whether Telnyx sends an `interrupt` over a line sent `interruptible: false`, and whether it stops the audio (you hear the line stop). Either way nothing is acted on, and where it sends an `interrupt` with you heard speaking, the trace's next `heard` says `cutIn: true` and a yes confirms nothing. Note both in the results log: if Telnyx stops the audio, a caller who talks over the held line hears it cut and must be asked again.

**Record.** One row per carrier and step in the results log, with whether the carrier played the held line on over speech (on Telnyx, whether `interruptible: false` on a text frame held, whether it sent `interrupt` over it, and whether it stopped the audio), and how long after its real end the first answer was taken on Twilio.

## 22. A silence on an agent app's call

**Why.** On a call, an agent app answers a caller who says nothing for `silence.afterMs` (default 9 s) once its reply has played, and ends the call with `lines.silenceEnd` after `silence.reprompts` (default 1) such answers and one more silence ([the guide's 18.9](guide/18-agent-mode.md#189-on-the-phone); the maintainer's decision, 2026-11-26). The tests hold it on a fake clock; when a real voice's reply ends, and how the model answers a silence, is a call's to say.

**Set.** The wheel shop on the converse runtime (`apps/wheelshop-agent`), on Twilio and on Telnyx.

**Do and look for.**

1. **A re-prompt.** After the line asks you a question, say nothing. About 9 s after its words end, the line answers the silence in a short reply (the model's own words; `lines.silence` only where the model failed). The console's call view shows "no reply for 9 s (1 in a row)".
2. **The goodbye.** Stay quiet again: about 9 s after that reply ends, the line says its `silenceEnd` line and the call ends. The audit's `call_ended` row says `silence`.
3. **Thinking aloud.** Say "um" just before the 9 s, then nothing: the wait starts again from your "um" (no re-prompt 9 s after the line's words).
4. **After a read-back.** At a read-back, say nothing: the re-prompt comes about 9 s after it ends (a held one too). Then say yes: nothing runs until the change is read back again, and a yes to that read-back confirms it.
5. **Speaking as it answers.** Say nothing until about 9 s after a reply, then speak: where you began before the line's answer to the silence was sent, it says nothing of it and answers you.

**Record.** One row per carrier and step in the results log, with how long after the line's words ended the re-prompt came (on Twilio its estimate decides; note a voice slower than the estimate, which makes the wait shorter than 9 s).

## 23. Texts through Telnyx, on a call of the wheel shop agent

**Why.** An app's texts may go through Telnyx (`TEXT_PROVIDER=telnyx` with `TELNYX_API_KEY`, or that key alone) and come in at `POST /messages/telnyx` ([the guide's 13.17](guide/13-channels.md#1317-texts-sending-and-receiving)). The tests hold the request the sender makes, the webhook's signature and its `message.received` on a fake fetch and signed posts; Telnyx's real answer, its webhook's real payload, where its inbound media is kept (the engine keeps only `https://media.telnyx.com/`, as Telnyx's pages show it) and a 10DLC number's delivery are a live text's to say.

**Set.** The wheel shop on the converse runtime (`apps/wheelshop-agent`) on a Telnyx number on a messaging profile, with its 10DLC brand and campaign registered and the number assigned (US). `TEXT_FROM` that number, `TELNYX_API_KEY`, `TELNYX_PUBLIC_KEY`, `SHOP_PHONE` your own phone. The profile's inbound webhook URL is `https://<PUBLIC_HOST>/messages/telnyx`, API version 2 (`pnpm diagnose` prints it, and warns of a key not shaped as Telnyx's). Calls on Telnyx (`VOICE_PROVIDERS=telnyx`).

**Do and look for.**

1. **A text sent.** Call, ask for a repair, say yes to being texted and confirm the request. Your phone gets the photo request from the business's number, the shop's phone its summary. The audit's `text_sent` rows say `provider: telnyx`, a UUID id and `status: queued`; nothing in the log or the audit holds a number whole or the key.
2. **A photo texted back.** Reply to the photo request with a photo. The server's log has `/messages/telnyx <id> from ...<last four>: ... 1 media`, with no `not at the provider's own URLs dropped`; the audit's `text_received` says `provider: telnyx`, `media: 1`. The shop's phone gets the photo forwarded, and the shop page shows it. A photo counted as dropped means Telnyx kept it at another host: note the host (from Telnyx's message detail, never the log) for `TELNYX_MEDIA_PREFIX` in `texts/telnyx.ts`.
3. **A full-size photo.** Reply with a photo straight from a phone's camera (several MB). Note what the shop's phone gets and the forward's status on the shop page: `failed` (Telnyx refused it as it was sent), `queued` with nothing delivered (refused after), or delivered (resized by the carrier or the profile's MMS transcoding); and whether the profile has MMS transcoding on.
4. **The status events.** The log has `/messages/telnyx <id>: message.sent (sent), a text sent: set aside`, then `message.finalized (delivered)`, for each text sent; nothing more is done with them.
5. **The quote's reply.** On the shop page, quote the request; reply CONFIRM from your phone: the booking is made, as on Twilio.

**Record.** One row per step in the results log, with the media host seen and any field of Telnyx's answer or webhook the adapter did not expect.

## 24. A caller put through to a person, on a call of the wheel shop agent

**Why.** An agent app's model can put a caller who asks for a person through to agent.yaml's `transfer.number` (the runtime's `transfer_call`, [the guide's 18.9](guide/18-agent-mode.md#189-on-the-phone), decided 2026-11-26). The tests hold the end frame (its reason `transfer`), the audit and the trace on a fake carrier; that the carrier dials the number after the line's words have played, and that a real model calls it when a caller asks, are a live call's to say.

**Set.** The wheel shop on the converse runtime (`apps/wheelshop-agent`) on Telnyx (`VOICE_PROVIDERS=telnyx`), `SHOP_PHONE` a phone you can answer that is not the one you call from. Call while the shop is open by agent.yaml's `business.open` (weekdays, 7:30 am to 5:30 pm, the shop's time zone).

**Do and look for.**

1. **Asked for a person.** Call and say "Can I talk to someone at the shop?". The line says it is putting you through (the model's own words, or "One moment, we'll put you through to the shop."), and once that has played your call rings `SHOP_PHONE`. The audit has `converse_end` by `transfer_call` and `call_ended` with the reason `transfer`, by `request`; the frame log's end has `reasonCode: transfer` and `{ "ended": "transfer" }`; the console's call view says "call ended: put through to a person", and the Calls page lists it with a person.
2. **With a change not sent.** Start a repair request, turn its read-back down ("no, not yet"), then ask for a person: the line first asks whether you still want the request sent, and puts you through only after your answer.
3. **After hours.** Call outside the shop's hours and ask for a person: the line offers a callback note and does not put you through (`transfer.whenClosed`: callback, the default).
4. **Asked whether it is a person.** While open, ask "Am I talking to a real person?": the answer says it is an automated assistant and that someone at the shop can take the call over; after hours, that someone can call you back.

**Record.** One row per step in the results log, with how long after the line's words ended the call began to ring, and whether any of those words were cut.

## Results log

One row per check run. Keep earlier rows.

| Date | Check | Carrier or provider | Result | What changed because of it |
|---|---|---|---|---|
| 2026-11-26 | 2.11 and 2.12, with the wheel shop agent | Telnyx, Deepgram flux, Krisp | Passed, in a room with a loud television and two people talking nearby: 10 speech events reached the line, none cut a reply off, and the request was sent in nine turns. The same room on Twilio (flux, `interruptSensitivity` low, `ignoreBackchannel` on) gave 135 speech events and 7 replies cut off, the room's voices were transcribed as the caller's words, and the call could not go on. | Telnyx is the recommended carrier ([13.2](guide/13-channels.md#132-serving-voice-twilio-telnyx-or-both)); `pnpm configure` writes the three settings for an English app. |
