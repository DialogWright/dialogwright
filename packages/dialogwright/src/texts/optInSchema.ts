import { z } from 'zod';
import { checkAlways, matching, text } from '../define/schema/common';

/**
 * texts.optIn's schema (the opt-in page, texts/optIn.ts), and what it reads at run time of the numbers it
 * takes: a file of its own, free of server code, so app.yaml's and agent.yaml's schemas import it alone.
 */

const STOP = /\bSTOP\b/;
const HELP = /\bHELP\b/;
const RATES = /rates may apply/i;
const NOT_A_CONDITION = /\bnot a condition of (any )?purchase\b/i;

/** The numbers the page takes: `us-ca`, +1 numbers of the US, its territories and Canada (the default); `any`, every number. */
export const OPT_IN_NUMBERS = ['us-ca', 'any'] as const;
export type OptInNumbers = (typeof OPT_IN_NUMBERS)[number];

/**
 * The +1 area codes that are neither the US, its territories nor Canada: the other NANP countries' (each
 * charged as an international text, and a target of SMS pumping), and the NANP's non-geographic codes,
 * none of which is a person's mobile (500-series personal numbers, 600 and 622 Canadian non-geographic, 700
 * carrier services, 710 the US government, the 8YY toll-free codes, and 900 premium rate). From the NANP's
 * country list (NANPA, nationalnanpa.com, "Area Codes by Geographic Region"; Wikipedia, "North American
 * Numbering Plan", its table of countries and territories, read 2026-12-07): Anguilla 264, Antigua and
 * Barbuda 268, the Bahamas 242, Barbados 246, Bermuda 441, the British Virgin Islands 284, the Cayman
 * Islands 345, Dominica 767, the Dominican Republic 809, 829 and 849, Grenada 473, Jamaica 876 and 658,
 * Montserrat 664, Saint Kitts and Nevis 869, Saint Lucia 758, Saint Vincent and the Grenadines 784, Sint
 * Maarten 721, Trinidad and Tobago 868, the Turks and Caicos Islands 649. The US territories (Puerto Rico
 * 787 and 939, the US Virgin Islands 340, Guam 671, the Northern Mariana Islands 670, American Samoa 684)
 * are taken. A new NANP country's code is added here.
 */
export const NANP_NOT_US_CA: ReadonlySet<string> = new Set([
  // Other NANP countries.
  '242', '246', '264', '268', '284', '345', '441', '473', '649', '658', '664', '721', '758', '767', '784', '809', '829', '849', '868', '869', '876',
  // Non-geographic codes: personal numbers, Canadian non-geographic, carrier and government services, toll-free, premium rate.
  '500', '521', '522', '523', '524', '525', '526', '527', '528', '529', '533', '544', '566', '577', '588',
  '600', '622', '700', '710',
  '800', '833', '844', '855', '866', '877', '888',
  '900',
]);

/** Whether the page takes `e164` (a number consentNumber gave) under `numbers`: `us-ca` takes +1 numbers whose area code is the US's, its territories' or Canada's. */
export function optInTakes(e164: string, numbers: OptInNumbers = 'us-ca'): boolean {
  if (numbers === 'any') return true;
  const m = /^\+1(\d{3})\d{7}$/.exec(e164);
  return m !== null && !NANP_NOT_US_CA.has(m[1]!);
}

const httpsAddress = () => matching(/^https:\/\/[^\s<>"']+$/, 'is not an https address', 'write the page\'s whole address, starting https://');

/**
 * texts.optIn, in app.yaml (a scripted app) and agent.yaml (an agent app) alike: the opt-in page's words,
 * each the app's own, said word for word. `pnpm check` refuses `wording`, `confirmation` or `help` without
 * STOP or the rates notice, `confirmation` or `help` without HELP, `help` without "not a condition of purchase",
 * and a confirmation without the business's name.
 */
export const textsOptInSchema = z
  .strictObject({
    business: text().describe('The business\'s name, as the page\'s title and heading show it, and as the confirmation text must name it.'),
    purpose: text().describe('What the business texts about, shown under its name (for example "Texts about your visits: reminders and updates when something changes.").'),
    wording: text().describe('The consent wording, word for word: the label of the box a person ticks, shown unticked. It must say STOP (in capitals) and "rates may apply" (for example "I agree to receive texts from Example Co about my visits. Message frequency varies. Msg & data rates may apply. Reply HELP for help, STOP to opt out.").'),
    confirmation: text().describe('The text sent once a consent is kept, word for word. It must name the business and say HELP and STOP (in capitals) and "rates may apply".'),
    terms: httpsAddress().describe('The business\'s terms page, linked under the form.'),
    privacy: httpsAddress().describe('The business\'s privacy page, linked under the form.'),
    help: text().describe('The disclosures under the box, word for word: how often texts come, "Msg & data rates may apply", "Reply HELP for help, STOP to opt out" and "Consent is not a condition of purchase.". It must say HELP and STOP (in capitals), "rates may apply" and "not a condition of purchase".'),
    version: text().max(40, { error: 'is too long: at most 40 characters' }).describe('The page\'s wording version (for example "2026-12-07"), kept in each consent the page takes: change it whenever the wording changes.'),
    numbers: z
      .enum(OPT_IN_NUMBERS)
      .optional()
      .describe('The numbers the page takes. "us-ca": +1 numbers of the US, its territories and Canada; a number of another NANP country (the Caribbean\'s, Bermuda\'s), a non-geographic +1 code (toll-free, premium rate) or another country\'s is refused, nothing kept and nothing texted, as numbers that invite SMS pumping. "any": every number. Default "us-ca" (decided 2026-12-07).'),
  })
  .check(checkAlways((value, ctx) => {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return;
    const v = value as Record<string, unknown>;
    const issue = (path: string, message: string, fix: string): void => ctx.addIssue({ code: 'custom', path: [path], message, params: { fix } });
    for (const field of ['wording', 'confirmation', 'help'] as const) {
      const s = v[field];
      if (typeof s !== 'string' || s === '') continue;
      if (!STOP.test(s)) issue(field, 'does not say STOP (in capitals), the word a person texts to stop the texts', `add "Reply STOP to opt out" to ${field}`);
      if (!RATES.test(s)) issue(field, 'does not say "rates may apply", the message and data rates notice', `add "Msg & data rates may apply" to ${field}`);
      if (field !== 'wording' && !HELP.test(s)) issue(field, 'does not say HELP (in capitals), the word a person texts for help', `add "Reply HELP for help" to ${field}`);
    }
    // The disclosures say consent is not a condition of purchase, as a carrier's 10DLC review asks of an opt-in page (decided 2026-12-07).
    const help = v.help;
    if (typeof help === 'string' && help !== '' && !NOT_A_CONDITION.test(help)) issue('help', 'does not say "Consent is not a condition of purchase", the disclosure that no one has to agree to texts to buy', 'add "Consent is not a condition of purchase." to help');
    const confirmation = v.confirmation;
    const business = v.business;
    if (typeof confirmation === 'string' && confirmation !== '' && typeof business === 'string' && business !== '' && !confirmation.toLowerCase().includes(business.toLowerCase())) {
      issue('confirmation', `does not name the business, "${business}"`, `begin confirmation with "${business}: "`);
    }
  }))
  .describe('The opt-in page, /<app id>/texts: a public page where a person gives a number and ticks a box to be texted, the consent kept in the consent store (TEXT_CONSENT) and a confirmation texted (TEXT_FROM). Default: none.');

export type TextsOptIn = z.output<typeof textsOptInSchema>;
