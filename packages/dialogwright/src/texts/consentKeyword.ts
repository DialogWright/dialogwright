import type { ConsentStatus } from './consent';

/**
 * Words that take consent back, as carriers read them (the whole text, trimmed, case-folded, and any run of white
 * space inside it read as one space). They follow the carriers' default opt-out keywords (STOP, STOPALL,
 * UNSUBSCRIBE, CANCEL, END, QUIT) and the examples the FCC's 2024 order on revoking consent gives (revoke, opt out),
 * with `optout` written as one word (final review, decided 2026-12-07). A request in other words ("please stop texting
 * me") is not read here: only these words are kept, and the carrier's own STOP handling still applies.
 */
const STOP_WORDS: ReadonlySet<string> = new Set(['stop', 'stopall', 'unsubscribe', 'cancel', 'end', 'quit', 'revoke', 'optout', 'opt out']);
/** Words that give it again. A `yes` is a reply to something, never an opt-in. */
const START_WORDS: ReadonlySet<string> = new Set(['start', 'unstop']);

/** What a text that comes in says of consent by its words alone: `revoked` (a STOP word), `granted` (a START word), or null. */
export function consentKeyword(body: string): Extract<ConsentStatus, 'granted' | 'revoked'> | null {
  const word = body.trim().toLowerCase().replace(/\s+/g, ' ');
  if (STOP_WORDS.has(word)) return 'revoked';
  if (START_WORDS.has(word)) return 'granted';
  return null;
}
