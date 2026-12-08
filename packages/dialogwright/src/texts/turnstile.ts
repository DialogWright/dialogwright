/**
 * Cloudflare Turnstile, the opt-in page's check that a person sent the form (texts/optIn.ts): the token the
 * page's widget put in the form, checked with Cloudflare's siteverify by the site's secret key
 * (TURNSTILE_SECRET_KEY). A token is good once: Cloudflare refuses it a second time (`timeout-or-duplicate`).
 * Tests give a fetch of their own: no test asks Cloudflare.
 */

/** Cloudflare's siteverify, which a token is checked with. */
export const TURNSTILE_VERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

/** Where the page loads the widget's script from (the page's Content-Security-Policy allows it, on that page only). */
export const TURNSTILE_SCRIPT_URL = 'https://challenges.cloudflare.com/turnstile/v0/api.js';

/** The action the page's widget names (data-action), which Cloudflare's answer must give back. */
export const TURNSTILE_ACTION = 'optin';

/** How long Cloudflare is given to answer before the token counts as not checked. */
const VERIFY_TIMEOUT_MS = 5000;

/**
 * What Cloudflare said of a token: whether it passed, its error codes (`unreachable` where it did not answer),
 * and, where it gave them, the hostname the widget was shown on and the action it named, which the page
 * holds to its own.
 */
export interface TurnstileVerdict {
  readonly ok: boolean;
  readonly codes: string[];
  readonly hostname?: string;
  readonly action?: string;
}

/** A token's check, as the page asks it: the secret, the token, and the address it came from (null where unknown). */
export type TurnstileVerify = (secret: string, token: string, ip: string | null) => Promise<TurnstileVerdict>;

/**
 * Asks Cloudflare whether `token` passed: a form post of the secret, the token and the address. Never throws:
 * an answer that is not a success, an HTTP error, or no answer at all is not ok, so the page refuses.
 */
export async function verifyTurnstile(secret: string, token: string, ip: string | null, fetchImpl: typeof fetch = fetch): Promise<TurnstileVerdict> {
  const body = new URLSearchParams({ secret, response: token, ...(ip !== null ? { remoteip: ip } : {}) });
  try {
    const res = await fetchImpl(TURNSTILE_VERIFY_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
      signal: AbortSignal.timeout(VERIFY_TIMEOUT_MS),
    });
    if (!res.ok) return { ok: false, codes: [`http-${res.status}`] };
    const answer = (await res.json().catch(() => null)) as { success?: unknown; 'error-codes'?: unknown; hostname?: unknown; action?: unknown } | null;
    const codes = Array.isArray(answer?.['error-codes']) ? answer['error-codes'].filter((c): c is string => typeof c === 'string') : [];
    return {
      ok: answer?.success === true, codes,
      ...(typeof answer?.hostname === 'string' ? { hostname: answer.hostname } : {}),
      ...(typeof answer?.action === 'string' ? { action: answer.action } : {}),
    };
  } catch {
    return { ok: false, codes: ['unreachable'] };
  }
}
