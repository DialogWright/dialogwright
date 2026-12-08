import type { ConsentStatus } from './consent';

/** Words that take consent back, as carriers read them (the whole text, trimmed and case-folded). */
const STOP_WORDS: ReadonlySet<string> = new Set(['stop', 'stopall', 'unsubscribe', 'cancel', 'end', 'quit']);
/** Words that give it again. A `yes` is a reply to something, never an opt-in. */
const START_WORDS: ReadonlySet<string> = new Set(['start', 'unstop']);

/** What a text that comes in says of consent by its words alone: `revoked` (a STOP word), `granted` (a START word), or null. */
export function consentKeyword(body: string): Extract<ConsentStatus, 'granted' | 'revoked'> | null {
  const word = body.trim().toLowerCase();
  if (STOP_WORDS.has(word)) return 'revoked';
  if (START_WORDS.has(word)) return 'granted';
  return null;
}
