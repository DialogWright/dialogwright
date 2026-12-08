import { converseAppPolicy, type ConverseApp } from '../converse/app';
import type { ActionSpec, AgentBusiness } from '../converse/business/schema';
import { END_CALL, LOOK_UP, UNANSWERED_QUESTION, TEXT_MAX, TRANSFER_CALL, TRANSFER_LINE } from '../converse/business/schema';
import { ASK_AGAIN_AT, askAgainAt, GAP_QUESTION_PARAM, unansweredQuestionOffered, unansweredQuestionSpec } from '../converse/gaps';
import { CONSENT_ANSWER_PARAM, CONSENT_AT, CONSENT_NUMBER_PARAM, RECORD_TEXT_CONSENT, textConsentOn, textConsentSpec } from '../converse/consent';
import { LOOK_UP_AT, lookUpSpec, QUESTION_PARAM } from '../converse/knowledge';
import { hasJourneys } from '../converse/journeys';
import { RECALL_TIMEOUT_MS } from '../converse/recall';
import { confirmedFields, CALLER, gatedActions, NO_LOOKUPS } from '../converse/policy';
import { readRule } from '../define/ruleEntry';
import type { RuleEntryYaml } from '../define/schema/policy';
import type { PolicyAction, Rule } from '../gate/compiled';
import { confirmationHash } from '../gate/lines';
import type { GateFacts } from '../gate/types';
import { andList, cell, code, mermaidLabel, nodeId } from './generatedPage';
import { verdictText } from './policyMatrix';

/**
 * Test support: the pages written from an agent app's agent.yaml (docs/designs/2026-11-11-agent-runtime.md,
 * "Per-app obligations"): the policy matrix, the policy card and the app map, as a scripted app's pages are
 * (policyMatrix.ts, policyCard.ts, appMap.ts) and read from the same gate: each action's rules as agent.yaml
 * writes them, with `confirmed` over all of a change's params last (converse/policy.ts policyOf). The
 * commands `pnpm policy:matrix`, `pnpm policy:card` and `pnpm app:diagram` write them; the app's tests
 * (expectPolicyMatrix, expectPolicyCard, expectAppMap) compare them with what the app generates today.
 */

/** The day the gate is asked on: a fixed one, so the matrix does not move with the clock. */
const MATRIX_TODAY = '2026-11-11';

const pad = (s: string, n: number): string => s + ' '.repeat(Math.max(0, n - s.length));

/** The actions run after another's yes (agent.yaml's `then`), never offered to the model. */
function followOnsOf(b: AgentBusiness): Set<string> {
  return new Set(Object.values(b.actions).flatMap((a) => a.then ?? []));
}

/** A bound as it is written: today (plus days), a date, a number, or a lookup's value. */
function boundText(b: { kind: string; days?: number; date?: string; value?: string; ref?: { lookup: string; param: string; field?: string } }): string {
  switch (b.kind) {
    case 'today': return b.days === undefined ? 'today' : `today ${b.days > 0 ? '+' : '-'} ${Math.abs(b.days)} days`;
    case 'date': return b.date ?? '';
    case 'number': return b.value ?? '';
    default: return `${b.ref!.lookup}(${b.ref!.param})${b.ref!.field === undefined ? '' : `.${b.ref!.field}`}`;
  }
}

/** A range rule's bounds, in words: "not before 2026-12-01, not after today + 30 days". */
function boundsText(rule: Rule): string {
  if (rule.rule === 'dateInRange') {
    return [rule.notBefore ? `not before ${boundText(rule.notBefore)}` : '', rule.notAfter ? `not after ${boundText(rule.notAfter)}` : '', rule.within ? `within ${boundText({ kind: 'lookup', ref: rule.within })}` : ''].filter((x) => x !== '').join(', ');
  }
  if (rule.rule === 'limit') return [rule.min ? `at least ${boundText(rule.min)}` : '', rule.max ? `at most ${boundText(rule.max)}` : ''].filter((x) => x !== '').join(', ');
  return '';
}

/** A rule as agent.yaml wrote it, in words. */
function ruleWords(rule: Rule): string {
  switch (rule.rule) {
    case 'oneOf': return `${rule.field} must be one of ${rule.values.join(', ')}${rule.reason === undefined ? '' : ` (refused as ${rule.reason})`}`;
    case 'noneOf': return `${rule.field} must not be ${rule.values.join(', ')}${rule.reason === undefined ? '' : ` (refused as ${rule.reason})`}`;
    case 'fields': return `only ${rule.fields.join(', ')} may be sent`;
    case 'confirmed': return `the caller's yes to a read-back of ${rule.fields.join(', ') || 'no values'}`;
    case 'dateInRange': return `${rule.field} must be a day ${boundsText(rule) || 'in range'}`;
    case 'limit': return `${rule.field} must be a number ${boundsText(rule) || 'within its limit'}`;
    case 'callerNumber': return `${rule.field} must be the number calling${rule.else === 'confirmed' ? ', or one the caller confirmed' : ''}${rule.withheld === 'refuse' ? ' (refused where the caller withheld it)' : ''}`;
    case 'scope': return rule.subject === null ? 'scope (no subject)' : `${rule.subject.param} must be a subject the caller may act for`;
    default: return rule.rule;
  }
}

/** A rule as the matrix header writes it. */
function ruleHeader(rule: Rule): string {
  switch (rule.rule) {
    case 'confirmed': return `confirmed(${rule.fields.join(', ')})`;
    case 'fields': return `fields(${rule.fields.join(', ')})`;
    case 'oneOf': return `oneOf(${rule.field}: ${rule.values.join(', ')})`;
    case 'noneOf': return `noneOf(${rule.field}: ${rule.values.join(', ')})`;
    case 'dateInRange': return `dateInRange(${rule.field}: ${boundsText(rule)})`;
    case 'limit': return `limit(${rule.field}: ${boundsText(rule)})`;
    case 'callerNumber': return `callerNumber(${rule.field}${rule.else === 'confirmed' ? ', else confirmed' : ''}${rule.withheld === 'refuse' ? ', withheld refused' : ''})`;
    case 'scope': return rule.subject === null ? 'scope(no subject)' : `scope(${rule.subject.param})`;
    case 'custom': return `custom ${rule.id}`;
    default: return rule.rule;
  }
}

/** A value of a param of each type, for a call the matrix makes: the gate reads values by its rules, never by type. */
function sampleValue(spec: ActionSpec['params'][string]): string {
  switch (spec.type) {
    case 'date': return '2026-12-01';
    case 'phone': return '+15555550142';
    case 'number': return '1';
    case 'slot': return 'slot-1';
    case 'choice': return spec.options?.[0] ?? 'option';
    default: return 'sample';
  }
}

/** The value a listed param is tried with besides the ones listed. */
const OTHER = 'another value';

/** A day (YYYY-MM-DD) some days from another. */
function daysFrom(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

// ---------------------------------------------------------------------------------------------
// The matrix
// ---------------------------------------------------------------------------------------------

/** policy.matrix's text for an agent app: every action's verdict, with and without the caller's yes, and for the values its rules list. */
export function conversePolicyMatrixText(app: ConverseApp): string {
  const policy = converseAppPolicy(app);
  const out: string[] = [
    `# policy.matrix: what the gate of "${app.id}" decides, for every action.`,
    '# Written by `pnpm policy:matrix` from agent.yaml\'s actions (their rules as written, and, for a change,',
    '# `confirmed` over all its params last); a test fails when it differs. Never edit it by hand: a difference',
    '# here is a change in what the agent may do, to be reviewed as the policy is.',
    '#',
    '# Every call is made by a caller nobody has proven (level 0): agent.yaml has no identity. Under each',
    '# action (its level and its rules in the order they run), one line per kind of call, where a|b means',
    '# either value.',
    '# what a call carries',
    '#   confirmed   none; match (the caller said yes to a read-back of exactly these values); mismatch',
    '#   a param     for a param a rule lists or bounds: every value listed, the value at each bound and one beyond it (a bound a lookup gives is not tried), and another value',
    '# verdicts: ALLOW; BLOCK <reason>; STEP_UP to <level>; NEEDS_HUMAN <reason>',
  ];
  for (const [name, spec] of Object.entries(gatedActions(app.business, { lookUp: app.knowledge !== undefined }))) {
    const action: PolicyAction = policy.source.actions[name]!;
    out.push('', `${name} · level ${action.level} · ${action.rules.map(ruleHeader).join(', ') || 'no rules'}`);
    const base = Object.fromEntries(Object.entries(spec.params).map(([p, s]) => [p, sampleValue(s)]));
    // The params a rule bounds or lists: each tried with every value listed, at and beyond each bound, and another value.
    const tried = new Map<string, string[]>();
    const add = (field: string, ...values: string[]): void => void tried.set(field, [...new Set([...(tried.get(field) ?? []), ...values])]);
    for (const r of action.rules) {
      if (r.rule === 'oneOf' || r.rule === 'noneOf') add(r.field, ...r.values, OTHER);
      else if (r.rule === 'dateInRange') {
        for (const [bound, step] of [[r.notBefore, -1], [r.notAfter, 1]] as const) {
          const day = bound?.kind === 'today' ? daysFrom(MATRIX_TODAY, bound.days ?? 0) : bound?.kind === 'date' ? bound.date : undefined;
          if (day !== undefined) add(r.field, day, daysFrom(day, step));
        }
      } else if (r.rule === 'limit') {
        for (const [bound, step] of [[r.min, -1], [r.max, 1]] as const) {
          const n = bound?.kind === 'number' ? Number(bound.value) : NaN;
          if (Number.isFinite(n)) add(r.field, String(n), String(n + step));
        }
      }
    }
    let variants: Record<string, string>[] = [{}];
    for (const [field, values] of tried) variants = variants.flatMap((v) => values.map((value) => ({ ...v, [field]: value })));
    const confirmations = spec.kind === 'change' ? (['none', 'match', 'mismatch'] as const) : (['none'] as const);
    const lines: { cond: string; verdict: string }[] = [];
    for (const variant of variants) {
      const params = { ...base, ...Object.fromEntries(Object.entries(variant).map(([k, v]) => [k, v === OTHER ? 'x-other' : v])) };
      const byVerdict = new Map<string, string[]>();
      for (const c of confirmations) {
        const confirmedHash = c === 'none' ? null : c === 'match' ? confirmationHash(params, confirmedFields(spec)) : confirmationHash({}, confirmedFields(spec));
        const facts: GateFacts = { attempts: 0, confirmedHash, todayIso: MATRIX_TODAY };
        const text = verdictText(policy.evaluate({ tool: name, params }, CALLER, facts, NO_LOOKUPS));
        byVerdict.set(text, [...(byVerdict.get(text) ?? []), c]);
      }
      const named = Object.entries(variant).map(([k, v]) => `${k} ${v}`).join(', ');
      for (const [verdict, cs] of byVerdict) {
        const conf = spec.kind === 'change' ? (byVerdict.size === 1 ? '' : `confirmed ${cs.join('|')}`) : '';
        lines.push({ cond: [named, conf].filter((s) => s !== '').join(', ') || 'any call', verdict });
      }
    }
    const width = Math.max(...lines.map((l) => l.cond.length)) + 2;
    lines.forEach((l, i) => out.push(`  ${pad(i === 0 ? 'every caller' : '', 14)}${lines.length === 1 ? l.verdict : `${pad(l.cond, width)}${l.verdict}`}`));
  }
  const unlisted = policy.evaluate({ tool: '(unlisted)', params: {} }, CALLER, { attempts: 0, confirmedHash: null, todayIso: MATRIX_TODAY }, NO_LOOKUPS);
  out.push('', '(unlisted) · an action agent.yaml does not list', `  ${pad('every caller', 14)}${verdictText(unlisted)}`);
  return `${out.join('\n')}\n`;
}

// ---------------------------------------------------------------------------------------------
// The card
// ---------------------------------------------------------------------------------------------

const RECORDED: Record<string, string> = {
  keep: 'as it is',
  last4: 'by its last four',
  mask: 'hidden (`•`)',
  length: 'by its length only',
  secret: 'never recorded',
};

function recordedWords(spec: ActionSpec, param: string): string {
  return RECORDED[spec.audit?.[param] ?? 'mask']!;
}

/** A param's type as the card shows it: a slot with its lookup, a choice with its options, a text with its bound. */
function typeWords(s: ActionSpec['params'][string]): string {
  if (s.type === 'slot') return `slot from ${code(s.from ?? '')}`;
  if (s.type === 'choice') return `choice (${(s.options ?? []).join(', ')})`;
  if (s.type === 'text') return `text (one line, at most ${s.max ?? TEXT_MAX} characters)`;
  return s.type;
}

/** The rules of an action as agent.yaml wrote them (the gate adds `confirmed` for a change, shown apart). */
function writtenRules(spec: ActionSpec): Rule[] {
  return (spec.rules ?? []).map((entry) => readRule(entry as RuleEntryYaml));
}

/** What the card says of the check after speaking (agent.yaml `checks.claims`, docs/designs/2026-11-11-claims-check.md): what the decision model is sent for it, and what follows. */
function checkWords(b: ConverseApp['business']): string {
  const c = b.checks.claims;
  if (c.mode === 'off') return 'The check after speaking is off (agent.yaml `checks.claims.mode: off`): the decision model is sent no reply of the agent model.';
  const then = c.mode === 'correct'
    ? `a reply read as contradicted or as saying something was done that was not, at ${c.correctAt} or over, goes back to the agent model with a note marked as the line's own check (never as the caller's words: any words of the caller's that imitate the note's mark are rewritten before the agent model is sent them), and its correction is said after the reply (a correction that fails says nothing more); a gap (a commitment the business information does not address) at ${c.gapAt} or over is recorded`
    : `its readings are recorded (a reading of contradicted or not done at ${c.correctAt} or over, a gap at ${c.gapAt} or over), and nothing more is said`;
  return `For the check after speaking (agent.yaml \`checks.claims.mode: ${c.mode}\`), it is also sent the business information, the business's day, the call's actions so far with the agent model's arguments and what each returned (as the agent model was sent them), and each reply of the agent model as it was said, once said: ${then}. The trace keeps each reply's readings.`;
}

/** What the card says the decision model is sent to route each caller turn among the journeys (converse/journeys.ts routeState and routeQuestions). */
function routingWords(): string[] {
  return [
    '- For routing among the journeys, the decision model is also sent each caller turn\'s words, the line\'s last reply before them (the read-back waiting for its answer, where one is), and the trigger (`when`) of each journey open to the caller (the journey in progress and one set aside among them).',
    '- In a finished journey\'s after phase, the decision model is also sent the finished journey\'s goal. A turn whose yes runs its read-back is not routed.',
    '- In a journey in progress, the decision model is also asked whether the caller\'s turn has anything to do with the task (`fits`).',
    '- At the root, where the line has said something, the decision model is also asked whether the caller\'s turn answers what the line last asked (`answers`).',
    '- At the root, a turn is unclear only when none is the top reading and the turn does not answer what the line last asked; a journey starts from the root only at `routing.startAt`.',
    '- In a journey, a turn is unclear when it does not fit, is no question and moves to no other journey at `routing.switchAt`. The line then guides the caller instead of guessing.',
    '- On the second unclear turn in a row the agent model is also sent the business\'s reason for the line (`business.line`), where it has one.',
    '- In a journey in progress, the agent model is also sent the trigger (`when`) of each other journey open to the caller (not the one set aside), so it can say what else the line does and ask whether to switch.',
  ];
}

/** Where an action is offered, in words: the root and the journeys that name it. */
function offeredIn(b: AgentBusiness, name: string): string {
  const places = [...((b.root?.actions ?? []).includes(name) ? ['at the root'] : []), ...Object.entries(b.journeys ?? {}).filter(([, j]) => j.actions.includes(name)).map(([id]) => code(id))];
  return places.join(', ') || 'none';
}

/** Who a journey is open to and what starts it, in words. */
function journeyAudience(j: NonNullable<AgentBusiness['journeys']>[string]): string {
  const open = j.for === undefined ? 'Open to every caller.' : j.for.account === 'recognised' ? 'Open only where the number calling is on an account.' : 'Open only where the number calling is on no account.';
  return j.start === undefined ? open : `${open} Starts the call there.`;
}

/** The card's Journeys section: the root, then each journey's trigger, audience and actions. */
function journeyCardLines(b: AgentBusiness): string[] {
  const lines = [
    '## Journeys',
    '',
    '- Each caller turn, the decision model reads which journey (task) the caller wants now. The agent model is offered only the actions of the journey it is in (or the root\'s), and an action of another journey is refused as not offered, audited and not counted as a refusal of the action.',
    `- The root offers ${(b.root?.actions ?? []).length > 0 ? andList((b.root?.actions ?? []).map(code)) : 'no actions'}${b.root?.instructions === undefined ? '' : ' and has its own instructions'}.`,
    `- An unclear turn (see above) is answered with guidance, never a guess. While it is answered, only the lookups are offered to the agent model, so change actions are withheld: none is offered, and one called anyway is refused as not offered and audited. A turn that answers a read-back is never unclear: the caller is following the line, so the journey's actions stay offered and a correction can be read back again. The count of unclear turns in a row starts again on any turn that is not unclear. On the third in a row the line says \`lines.unclear\`, word for word ("${cell(b.lines.unclear?.en ?? b.lines.closing.en)}"${inChat(b.lines.unclear ?? b.lines.closing)}), and the call ends (audited as \`converse_end\` by \`unclear\`).`,
    '',
  ];
  for (const [id, j] of Object.entries(b.journeys ?? {})) {
    lines.push(`### ${code(id)}`, '', `- Trigger: ${cell(j.when)}`, `- ${journeyAudience(j)}`, `- Actions: ${j.actions.length > 0 ? andList(j.actions.map(code)) : 'none'}`);
    if (j.greeting !== undefined) lines.push(`- Greeting, said word for word where it starts the call: "${cell(j.greeting.en)}"${inChat(j.greeting)}`);
    if (j.completes !== undefined && j.completes.length === 0) lines.push('- Never done: no action ends it, so it stays in progress after each change runs on the caller\'s yes.');
    else if (j.completes !== undefined) lines.push(`- Done when ${andList(j.completes.map(code))} runs on the caller's yes.`);
    lines.push('');
  }
  return lines;
}

/**
 * The card's Knowledge base section, for an app with a kb/ folder (none otherwise): the runtime's look_up, where it is
 * offered, what it finds and returns, what the agent model is told of each passage's wording (its instruction alone,
 * never enforced: the maintainer's named exception, 2026-11-27), what is recorded, and which topics may be worded.
 */
function knowledgeCardLines(app: ConverseApp): string[] {
  const k = app.knowledge;
  if (k === undefined) return [];
  const b = app.business;
  const spec = lookUpSpec(b);
  const where = hasJourneys(b) && b.knowledge?.journeys !== undefined
    ? `at the root and in the journeys ${andList(b.knowledge.journeys.map(code))} (\`knowledge.journeys\`)`
    : 'on every turn, at the root and in every journey';
  const retrieval = k.kb.settings.retrieval;
  const how = retrieval.embedder === undefined ? 'by their keywords (kb.yaml names no embedder)' : `by their keywords and their meaning (kb.yaml's embedder, ${code(retrieval.embedder)}${retrieval.floor !== undefined ? `, floor ${retrieval.floor}` : ''})`;
  const topics = Object.values(k.kb.topics);
  return [
    '## Knowledge base',
    '',
    `- ${code(LOOK_UP)} is the runtime's own lookup in the app's knowledge base (its \`kb/\` folder), offered to the agent model ${where}, wherever a passage a person approved (\`pnpm kb:approve\`) is there to be found today; with none, it is not offered, and one called anyway is refused as not offered and audited. It is a lookup, open to every caller, with no rules and never confirmed, and it changes nothing. Its one param, ${code(QUESTION_PARAM)}, the caller's question in their words, is recorded ${recordedWords(spec, QUESTION_PARAM)} (\`knowledge.audit\`).`,
    `- It finds at most ${retrieval.cap} topics for the question ${how}, and the decision model (not the agent model) is asked which of them the question asks about, sent the question as the agent model wrote it, what the caller said in the turn where they said anything, and those topics' titles (the scripted topic slot's labels); a topic read at ${LOOK_UP_AT} or above answers. Its passage is returned only where a person approved it and nothing it was approved over has changed since: a passage never approved, stale or edited is withheld, exactly as in the scripted mode. Otherwise the agent model is told the business has no approved answer to the question.`,
    '- The agent model is sent the passage\'s text, its topic\'s title and its wording rule, and words the answer in its own reply, streamed as every reply is: nothing checks or judges that reply before it is said (the maintainer\'s named exception, decided 2026-11-27). A topic marked `risk: low` may be worded for the caller\'s question; every other topic\'s passage is to be given as written, by the agent model\'s instructions only: this is not enforced.',
    '- The audit records the gate\'s decision, the result as the agent model was sent it, and the passage returned or withheld (`kb_answer`: its id, version and short hashes). The trace records each lookup\'s candidates and their scores, the decision model\'s reading, and the passage returned or why none was.',
    '',
    ...(topics.length === 0
      ? ['`kb/topics.yaml` has no topics yet: a proposed topic and its draft passage wait in `kb/pending`, never read, until a person accepts the topic and approves the draft (`pnpm kb:review`).', '']
      : ['| Topic | Title | How the agent model may give its passage |', '| --- | --- | --- |', ...topics.map((t) => `| ${code(t.id)} | ${cell(t.title)} | ${t.risk === 'low' ? 'worded for the caller\'s question (`risk: low`)' : 'as written (by instruction only)'} |`), '']),
  ];
}

/** What the card says of a reply written beside a note: when the agent model is asked once more (gaps.askAgainAt). */
function askAgainSentence(b: AgentBusiness): string {
  const at = askAgainAt(b);
  if (at === null) return 'Written beside a reply with nothing else called, the agent model is not asked again for it (`gaps.askAgainAt`: off).';
  return `Written beside a reply with nothing else called, the agent model is asked once more only where the decision model reads that reply as only saying the line will check, at ${at}${at === ASK_AGAIN_AT && b.gaps?.askAgainAt === undefined ? ' (the default)' : ''} or above (\`gaps.askAgainAt\`); an answer with nothing in it then ends the turn on that reply.`;
}

/**
 * What the card says of the runtime's unanswered_question (decided 2026-11-27): offered on every turn but an unclear one, what it records and how its
 * question is recorded, that nothing is said or passed on by it, and that it takes no round of its own; or that it is off.
 */
function unansweredQuestionCardLine(b: AgentBusiness): string {
  if (!unansweredQuestionOffered(b)) return `- ${code(UNANSWERED_QUESTION)}, the runtime's note of a question the business could not answer, is off (\`gaps.note\`: off): it is not offered, and one called anyway is refused as not offered and audited.`;
  return `- ${code(UNANSWERED_QUESTION)} is the runtime's own action, offered to the agent model on every turn, on a call and in a chat, in every journey and at the root (\`gaps.note\`: on)${hasJourneys(b) ? ', but never on an unclear turn, whose words are no question the business could not answer' : ''}: it records a question the caller asked that neither the business information nor a lookup on the call answered in full, for the business to review (\`pnpm kb:gaps\` and the console), and changes nothing. It is a lookup, open to every caller, with no rules and never confirmed. Its one param, ${code(GAP_QUESTION_PARAM)}, the question in general terms, is recorded ${recordedWords(unansweredQuestionSpec(b), GAP_QUESTION_PARAM)} (\`gaps.audit\`), with what each of the turn's lookups found (its outcome and topic) and the journey the call is in (audited as \`converse_gap_note\`, and in the trace). Nothing is said by it and nothing of it is passed on during the call: it is no callback. ${askAgainSentence(b)} The agent model is told only that it was recorded.`;
}

/**
 * What the card says of the runtime's record_text_consent (decided 2026-12-07), where agent.yaml turns it on (nothing
 * otherwise): when it is offered, what the runtime records and how it decides the status, the say line word for word, what
 * is recorded where, and that the gate holds no rule for it.
 */
function textConsentCardLines(b: AgentBusiness): string[] {
  if (!textConsentOn(b)) return [];
  const spec = textConsentSpec();
  const say = b.texts?.consent?.say;
  return [
    `- ${code(RECORD_TEXT_CONSENT)} is the runtime's own action (\`texts.consent.record\`: on), offered to the agent model on every turn with the caller's words (never on a silence${hasJourneys(b) ? ', nor on an unclear turn, whose words the line could not follow' : ''}), on a call and in a chat, in every journey and at the root, where the app has a consent store (\`TEXT_CONSENT\` record or required; with it off, it is not offered, and one called anyway is refused as not offered and audited). The agent model calls it when the caller has just answered whether the business may text them, with ${code(CONSENT_ANSWER_PARAM)} (yes or no), recorded ${recordedWords(spec, CONSENT_ANSWER_PARAM)}, and ${code(CONSENT_NUMBER_PARAM)} (a phone: \`caller\` is the number calling; any other only a number the caller said on the call, else it is refused as invalid and nothing is recorded), recorded ${recordedWords(spec, CONSENT_NUMBER_PARAM)}. It is a lookup, open to every caller, with no rules and never read back: it records the caller's own words.`,
    `- The record is the runtime's, never the agent model's: the words asked are the line's last reply before the caller's words, as the caller heard it (on a call, what the carrier reported played, else the whole reply as sent, which the record marks; in a chat, the reply as shown), and the words answered are the caller's own, as recognised. The decision model (not the agent model) is sent those two and asked whether the caller agreed to be texted; the record is granted only where the agent model's answer is yes and that reading is at ${CONSENT_AT} or above, and declined otherwise (a reading that fails or is late included), which counts as no consent. The consent store keeps it whole (the number, the words, the readings) in its hash chain; the audit keeps a \`consent\` row (the record's id, the number by its last four) and the trace the same, never the words.`,
    say === undefined
      ? '- Nothing is said by it (`texts.consent.say` is not given). The agent model is told one short fact: whether consent was recorded.'
      : `- After a record granted, \`texts.consent.say\` is said word for word, after the agent model's own words of that round and in the same reply, kept in the record as sent (\`said\`) and in the conversation as the line's own words: "${cell(say.en)}"${/[.!?]$/.test(say.en.trim()) ? '' : '.'} On a call, the caller's next turn records whether it played (the audit's \`consent_said\`: the record's id, heard whole, cut or unknown, and whether the carrier reported it). The agent model is told one short fact, and that the line has already said the business's disclosure, never the line's words in its result.`,
    `- A round whose only calls are this record (or this record and ${code(UNANSWERED_QUESTION)}) is never the reply's end: the record is kept, the say line said where it was granted, and the agent model is always asked once more, with no reading of its words. Its answer may be empty, ending the turn on what was said, only where the round said something (its words, or the say line); a round of the record that said nothing is an ordinary round, so a failure after it says the recovery line and is counted. A store that cannot keep the record keeps nothing: the agent model is told so, nothing is said of it, and the audit's \`consent\` row is marked failed (the sender then finds no consent for the number).`,
  ];
}

/** A line's own words in the web chat, where it has them (agent.yaml's `chat` on a line), after its words on a call. */
/**
 * What the card says of the runtime's transfer_call, where agent.yaml names a transfer number (none otherwise): when it is
 * offered, what is said, the unsent rule, and that nothing of the call reaches the person. Never the number itself.
 */
function transferCardLines(b: AgentBusiness): string[] {
  const t = b.transfer;
  if (t === undefined) return [];
  const hours = b.business.open === undefined
    ? 'at any hour (agent.yaml gives no opening hours, `business.open`)'
    : t.whenClosed === 'transfer'
      ? 'at any hour, open or closed (`transfer.whenClosed`: transfer)'
      : 'only while the business is open by `business.open` (`transfer.whenClosed`: callback): while it is closed the agent model is not offered it';
  const line = b.lines.transfer === undefined ? `the runtime's own line, "${cell(TRANSFER_LINE)}"` : `\`lines.transfer\`, word for word ("${cell(b.lines.transfer.en)}")`;
  return [
    `- ${code(TRANSFER_CALL)} is the runtime's own action, offered to the agent model only on a call (never in a chat) and ${hours}. It puts the caller through to a person at agent.yaml's transfer number (\`transfer.number\`), and changes nothing: the agent model's own words written with it are said first, ${line} where it writes none, then the call goes to the number (audited as \`converse_end\` by \`${TRANSFER_CALL}\`, and the call's end as \`call_ended\` with the reason \`transfer\`, by \`request\`). It takes no params: nothing the model writes reaches the carrier, and nothing of the call (no summary, no values) is passed to the person. The unsent rule refuses it as it refuses ${code(END_CALL)}: the first after a read-back the caller did not confirm is refused and audited, and the agent model is told to ask whether the caller still wants the change. Called where it is not offered, it is refused as not offered and audited.`,
    `- A call the agent model has failed past \`limits.failuresPerCall\` is put through to the same number only where ${code(TRANSFER_CALL)} would be offered at that moment (the same rule: on a call, ${b.business.open === undefined || t.whenClosed === 'transfer' ? 'at any hour' : 'while the business is open'}): \`lines.handoff\`, then the transfer line, its \`call_ended\` the reason \`transfer\`, by \`handoff\`. Otherwise it ends as a handoff with no transfer number does (\`call_ended\` the reason \`handoff\`): \`lines.handoff\`, then on a call the closing line, and nothing is said of putting the caller through.`,
  ];
}

const inChat = (line: { chat?: { en: string } | undefined }): string => (line.chat === undefined ? '' : `, and in the web chat "${cell(line.chat.en)}"`);

/** The card's lines for a business with opening hours (agent.yaml `business.open`). */
function openCardWords(b: AgentBusiness): string[] {
  const after = b.lines.greetingAfterHours;
  return [
    '- The agent model is told, on every request, whether the business is open now (from `business.open`, in the business\'s time zone) and when it closes or next opens. The agent model is told never to promise a callback for a time the business information does not give, the opening time included.',
    ...(after === undefined ? [] : [`- A call that starts while the business is closed hears \`lines.greetingAfterHours\`, word for word, in place of the greeting (and of a journey's): "${cell(after.en)}"${inChat(after)}`]),
  ];
}

/**
 * What the card says of a returning caller (docs/designs/2026-12-08-returning-callers.md), where agent.yaml has a returning
 * greeting or the app's code a recall (nothing otherwise): the returning greetings word for word, and that the agent
 * model is sent what the app's code returns about the number calling.
 */
function returningCardLines(app: ConverseApp): string[] {
  const b = app.business;
  const open = b.lines.greetingReturning;
  const after = b.lines.greetingReturningAfterHours;
  if (open === undefined && after === undefined && app.recall === undefined) return [];
  const said = [
    ...(open === undefined ? [] : [`\`lines.greetingReturning\`${b.business.open === undefined ? '' : ' (while the business is open)'}: "${cell(open.en)}"${inChat(open)}`]),
    ...(after === undefined ? [] : [`\`lines.greetingReturningAfterHours\` (while it is closed): "${cell(after.en)}"${inChat(after)}`]),
  ];
  return [
    `- As a call (or a chat with a number) starts, before the greeting, the app's own code is asked what its records hold about the number calling (its recall, within ${RECALL_TIMEOUT_MS} ms; one that fails or is late is logged and the call goes on as if nothing were known). The agent model is sent, on every request for the whole call, what that code returns about the number (its \`about\`), told that the records recognise a phone and not a person: so the app's code returns only what the model may see, as an action's result is. It never proves who is speaking: caller ID is never an identity factor. The trace marks the start turn \`recalled\`, never its values; nothing is audited, as nothing is done.`,
    ...(said.length === 0 ? [] : [`- A caller the recall knows hears a returning greeting in place of the greeting, word for word, each {placeholder} filled with a value the recall returned, where every one has a value of one line (else the greeting as it would have been${hasJourneys(b) ? '; a journey that starts the call keeps its own greeting while the business is open' : ''}): ${said.join('; ')}`]),
  ];
}

/**
 * The silence wait on the card (agent.yaml's `silence`): when the line answers a caller who says nothing, what it says
 * where the model fails, and the line it ends the call on, word for word; or that it is off.
 */
function silenceCardLine(b: AgentBusiness): string {
  const s = b.silence;
  if (s === 'off') return '- On a call (`silence`: off), the line waits for the caller as long as the call lasts.';
  const secs = `${Math.round(s.afterMs / 1000)} s`;
  const failed = b.lines.silence === undefined ? 'the recovery line' : `\`lines.silence\`, word for word: "${cell(b.lines.silence.en)}"`;
  const end = b.lines.silenceEnd === undefined ? `the closing line, word for word ("${cell(b.lines.closing.en)}")` : `\`lines.silenceEnd\`, word for word ("${cell(b.lines.silenceEnd.en)}")`;
  return `- On a call (\`silence\`: after ${secs}, ${s.reprompts} re-prompt${s.reprompts === 1 ? '' : 's'}), when the caller says nothing for ${secs} once the line's last reply has played, the agent model is told so and answers it (where it fails, ${failed}); after ${s.reprompts} such in a row, one more ends the call with ${end}, audited as \`converse_end\` by \`silence\`, a change not confirmed included (it was never done). Where the line answers a silence, a read-back waiting for the caller's yes no longer waits: it is not confirmed, no refusal of it is counted, and their yes needs it read back again. Any speech of the caller's starts the count again. A chat has no silence wait.`;
}

/** The policy card for an agent app, as Markdown. */
/**
 * A change's short read-back (agent.yaml's readBackChange) on the card, beside its full read-back: its frame, the
 * phrase of each param it may say, and where the full read-back is said instead, so a reviewer sees every fixed
 * line said before a yes. None where the action has no short read-back.
 */
function shortReadBackCard(spec: ActionSpec): string[] {
  const short = spec.readBackChange?.en;
  if (short === undefined) return [];
  const joining = short.and === undefined ? 'joined by commas' : `joined by commas and the last two by "${cell(short.and)}"`;
  const phrased = Object.keys(spec.params).filter((k) => Object.hasOwn(short.params, k));
  const without = Object.keys(spec.params).filter((k) => !Object.hasOwn(short.params, k));
  return [
    `A correction is read back by its changed values alone, after the caller heard the full read-back and did not confirm it, in these words: "${cell(short.say)}", {changes} the phrase of each param changed, in this order, ${joining}:`,
    '',
    '| Param | Phrase |',
    '| --- | --- |',
    ...phrased.map((k) => `| ${code(k)} | "${cell(short.params[k]!)}" |`),
    '',
    `Read back in full instead where ${without.length > 0 ? `a param with no phrase here (${without.map(code).join(', ')}) changed, ` : ''}a value was cleared, or the values are the same as the last read-back (the caller asked to hear it all). The yes to a short read-back confirms every value, as the yes to the full one does.`,
    '',
  ];
}

export function conversePolicyCardText(app: ConverseApp): string {
  const b = app.business;
  const followOns = followOnsOf(b);
  const parentsOf = (name: string): string[] => Object.entries(b.actions).filter(([, a]) => a.then?.includes(name)).map(([n]) => n);
  const levels = [...new Set(Object.values(converseAppPolicy(app).source.actions).map((a) => a.level))];
  const accounts = (b.sources.accounts ?? []).length > 0;
  const identityLine = levels.length === 1 && levels[0] === 0
    ? `Every action is open to a caller nobody has proven (level 0): this app has no identity.${accounts ? ' The number a caller calls from may recognise a known account; it is never proof of who is speaking.' : ''}`
    : `The actions are at levels ${levels.join(', ')}; the runtime asks for every call as a caller nobody has proven (level 0).`;
  const lines: string[] = [
    `# Policy card: ${b.business.name}`,
    '',
    '*Generated from `agent.yaml`\'s actions by `pnpm policy:card`: do not edit it by hand. Change the file, write the card again, and review the diff. A test fails when this page and the file disagree.*',
    '',
    '## How the gate decides',
    '',
    '- A model leads the conversation, but it acts only through the actions below, and every action goes through the gate. Each decision, allowed or refused, is written to the audit.',
    '- Anything not listed under Actions is refused.',
    `- ${identityLine}`,
    '- The rules of an action run in the order shown, and the first one that fails decides.',
    '- Every change is read back in the business\'s fixed words with exactly the values it will run with. The caller\'s answer is read as a yes or a no by the decision model (not the agent model), and the change runs only on a clear yes (the gate\'s `confirmed` rule, over all of the change\'s params, runs last). A lookup is never confirmed.',
    ...(Object.values(b.actions).some((a) => a.readBackChange !== undefined) ? ['- Where a change gives a short read-back (`readBackChange`), a correction after a full read-back the caller heard and did not confirm is read back by its changed values alone, in the business\'s own phrases (shown with each action below): the caller heard every other value in that full read-back, and a yes confirms every value, as the gate\'s `confirmed` rule over all of the change\'s params requires.'] : []),
    b.readBacks.holdAfterCut
      ? '- On a call (`readBacks.holdAfterCut`: on), once the caller has spoken over a read-back of a change before hearing it (cut in before 85% of it, or spoke as it began), every later read-back of that change is said whole and cannot be talked over (the agent model\'s words before it can be), until the change is confirmed, withdrawn or its journey no longer offers it; its first read-back can always be talked over. Speech that began before a held read-back finished playing is ignored, recorded by its length only, never its words, and where the carrier cuts the reply all the same (an interrupt, over the read-back or the words before it), it counts as cut in on and the yes after it confirms nothing. Where a change gives a brief read-back (`readBackBrief`, shown with each action below), a held read-back says it, naming every value the full one names, and a correction\'s short read-back is held too; the yes to either confirms them all. A chat is unchanged.'
      : '- On a call (`readBacks.holdAfterCut`: off), every read-back can be talked over, as on any line: one the caller spoke over before hearing it is read back again, as the agent model calls its change again.',
    '- One confirmation at a time: a call made while a read-back waits for its answer is not run, and is no refusal of its action (it counts toward no limit below).',
    '- Anything but a clear yes runs nothing: the agent model is told that nothing was changed and what the caller said.',
    ...(b.lines.notConfirmed === undefined ? [] : [`- A clear no that says nothing of what should be different (read by the decision model) is answered by \`lines.notConfirmed\`, word for word ("${cell(b.lines.notConfirmed.en)}"${inChat(b.lines.notConfirmed)}), and the agent model is told the line asked; it answers what the caller says next.`]),
    '- A follow-on action runs only after its parent ran on the caller\'s yes, with the values read back there, through the gate with its own confirmation hash; it has no read-back of its own.',
    `- After ${b.limits.refusalsPerAction} refusals of the same action on a call (\`limits.refusalsPerAction\`), the agent model is told to offer the caller a person rather than try again.`,
    silenceCardLine(b),
    `- ${code(END_CALL)} is the runtime's own action, offered to the model on every call: it ends the call on the model's own goodbye (the closing line where the model writes none), and changes nothing. The first ${code(END_CALL)} after a read-back the caller did not confirm (turned down, spoken over or not read) is refused and audited, and the call goes on: a goodbye written with it has been said, and the agent model is told the change was never done and to ask whether the caller still wants it, unless they have said they do not. Any later ${code(END_CALL)} in that turn is refused too, and the caller's next turn decides: there, the next ${code(END_CALL)} ends the call. No change is kept where the decision model reads that the caller withdrew it (in their answer to the read-back, or on a later turn), or once the journey no longer offers its action.`,
    ...transferCardLines(b),
    unansweredQuestionCardLine(b),
    ...textConsentCardLines(b),
    '',
    '## What a model is sent and what is recorded',
    '',
    '- The agent model is sent, in full: the caller\'s words, its own replies, the fixed lines said, the arguments of its own action calls, each read-back as it was said (the caller\'s own values among it), and what each action returned, as the action returned it. Nothing checks an action\'s result: there is no closed-form check on a converse action\'s reply, so an action returns only what the model may see. This app has no identity factors to withhold.',
    `- The decision model (not the agent model) is sent each read-back as it was said, the caller's own words in answer to it and the business's day (today's date, in words), to read a yes or a no, whether the caller says what should be different, and whether they withdraw it. While a change the caller did not confirm is kept, each later caller turn's words, the line's last reply and what the change is for (its action's \`about\`, never its values) are also sent, to read whether the caller no longer wants it. ${checkWords(b)}`,
    ...(hasJourneys(b) ? routingWords() : []),
    ...(b.business.open === undefined ? [] : openCardWords(b)),
    ...returningCardLines(app),
    '- The caller\'s number reaches the agent model only by its last four digits, so it can say them; the whole number goes only to the actions\' code (a phone param the model writes as `caller` is resolved by the runtime).',
    '- Only the reason the gate refused a call is scrubbed before the agent model is told it: any value of a param that is recorded hidden is replaced by its recorded form. The reason a call\'s values were not valid for their types, and the words an action failed with, go to the agent model as written.',
    '- The trace and the audit record each action\'s params as its `audit` says, hidden (`•`) where it says nothing (see each action\'s table below). Only the audit records an action\'s result, as the model is sent it, with the values of hidden params replaced and cut to 600 characters; the trace records whether it ran (and the words it failed with, those values replaced), not what it returned.',
    '- The caller\'s own words, typed or spoken, are kept as they said them in the trace and the frame log, as in the scripted mode.',
    '',
    ...(hasJourneys(b) ? journeyCardLines(b) : []),
    ...knowledgeCardLines(app),
    '## Actions',
    '',
    hasJourneys(b) ? '| Action | Kind | Offered to the model | Journeys | Rules | Follow-on actions |' : '| Action | Kind | Offered to the model | Rules | Follow-on actions |',
    hasJourneys(b) ? '| --- | --- | --- | --- | --- | --- |' : '| --- | --- | --- | --- | --- |',
  ];
  for (const [name, spec] of Object.entries(b.actions)) {
    const rules = writtenRules(spec).map(ruleHeader);
    const all = spec.kind === 'change' ? [...rules, `confirmed(${confirmedFields(spec).join(', ')})`] : rules;
    lines.push(`| ${code(name)} | ${spec.kind} | ${followOns.has(name) ? `no: follows ${andList(parentsOf(name).map(code))}` : hasJourneys(b) && offeredIn(b, name) === 'none' ? 'no: named by no journey' : 'yes'} | ${hasJourneys(b) ? `${followOns.has(name) ? 'none' : offeredIn(b, name)} | ` : ''}${cell(all.map(code).join(', ') || 'none')} | ${spec.then?.map(code).join(', ') ?? 'none'} |`);
  }
  for (const [name, spec] of Object.entries(b.actions)) {
    lines.push('', `### ${code(name)}: ${spec.kind === 'change' ? 'a change' : 'a lookup'}`, '', cell(spec.about.trim().replace(/\s+/g, ' ')), '');
    if (followOns.has(name)) lines.push(`Never offered to the model, and it has no read-back of its own: it runs after the caller's yes to ${andList(parentsOf(name).map(code))}, whose confirmation stands in for it, with the values read back there.`, '');
    if (spec.kind === 'change' && !followOns.has(name)) {
      const frame = spec.readBack?.en ?? '';
      lines.push(`Read back before it runs, in these words: "${frame}"${/\[[^[\]]*\]/.test(frame) ? ' (a part in square brackets is said only when its value is given)' : ''}`, '');
      lines.push(...shortReadBackCard(spec));
      const brief = spec.readBackBrief?.en;
      if (brief !== undefined) lines.push(`Said again held, after the caller spoke over it before hearing it, in these words: "${cell(brief)}"${/\[[^[\]]*\]/.test(brief) ? ' (a part in square brackets is said only when its value is given)' : ''}`, '');
    }
    const written = writtenRules(spec);
    lines.push('Rules, in the order they run:', '');
    written.forEach((r) => lines.push(`- ${ruleWords(r)}`));
    if (spec.kind === 'change') lines.push(followOns.has(name) ? `- the caller's yes to the read-back of ${andList(parentsOf(name).map(code))} (its values for ${confirmedFields(spec).join(', ') || 'no values'} are the ones read back there)` : `- ${ruleWords({ rule: 'confirmed', fields: confirmedFields(spec) })}`);
    if (written.length === 0 && spec.kind === 'lookup') lines.push('- none: a lookup reads and returns a result; it is open to every caller');
    if (spec.then !== undefined && spec.then.length > 0) lines.push('', `After the caller's yes it is followed by ${andList(spec.then.map(code))}, each through the gate.`);
    const params = Object.entries(spec.params);
    if (params.length > 0) {
      lines.push('', '| Param | Type | Recorded |', '| --- | --- | --- |');
      for (const [p, s] of params) lines.push(`| ${code(p)} | ${typeWords(s)} | ${recordedWords(spec, p)} |`);
    }
  }
  return `${lines.join('\n')}\n`;
}

// ---------------------------------------------------------------------------------------------
// The map
// ---------------------------------------------------------------------------------------------

/** The app map for an agent app, as Markdown: its actions, what follows what, where a value must come from, and its sources. */
export function converseAppMapText(app: ConverseApp): string {
  const b = app.business;
  const followOns = followOnsOf(b);
  const names = Object.keys(b.actions);
  const lines: string[] = [
    `# App map: ${b.business.name}`,
    '',
    '*Generated from the app\'s `agent.yaml` by `pnpm app:diagram`: do not edit it by hand. A test fails when this page and the file disagree.*',
    '',
    '**This is the structure of the app, not a script for a call.** A model holds the conversation and chooses which action to call; the map shows what each action takes, what runs after a confirmed change, and where a value must come from.',
    '',
    '## What the agent can do',
    '',
    '| Action | Kind | Takes | Value from |',
    '| --- | --- | --- | --- |',
  ];
  for (const [name, spec] of Object.entries(b.actions)) {
    const takes = Object.keys(spec.params).map(code).join(', ') || 'nothing';
    const from = [...new Set(Object.values(spec.params).filter((p) => p.type === 'slot').map((p) => p.from ?? ''))].map(code).join(', ') || 'the caller';
    lines.push(`| ${code(name)} | ${spec.kind}${followOns.has(name) ? ', a follow-on' : ''} | ${cell(takes)} | ${from} |`);
  }
  lines.push('', '## Actions, follow-ons and sources', '', '```mermaid', 'flowchart LR');
  const calendar = b.sources.calendar;
  const accounts = b.sources.accounts;
  if (calendar !== undefined || (accounts !== undefined && accounts.length > 0)) {
    lines.push('  subgraph sources["Sources"]');
    if (calendar !== undefined) lines.push(`    src_calendar[${mermaidLabel('calendar', `${calendar.kind}: ${calendar.days.length} days`, `windows: ${calendar.windows.map((w) => w.name).join(', ') || 'none'}`)}]`);
    if (accounts !== undefined && accounts.length > 0) lines.push(`    src_accounts[${mermaidLabel('accounts', `${accounts.length} recognised by the number calling`)}]`);
    lines.push('  end');
  }
  for (const [name, spec] of Object.entries(b.actions)) {
    const shape = spec.kind === 'lookup' ? ['[', ']'] : ['[[', ']]'];
    lines.push(`  ${nodeId('a', name)}${shape[0]}${mermaidLabel(name, spec.kind === 'lookup' ? 'lookup' : followOns.has(name) ? 'change (follow-on)' : 'change: read back, then yes')}${shape[1]}`);
  }
  lines.push(`  ${nodeId('a', END_CALL)}(${mermaidLabel(END_CALL, 'ends the call')})`);
  if (b.transfer !== undefined) lines.push(`  ${nodeId('a', TRANSFER_CALL)}(${mermaidLabel(TRANSFER_CALL, 'puts the call through to a person')})`);
  if (app.knowledge !== undefined) lines.push(`  ${nodeId('a', LOOK_UP)}(${mermaidLabel(LOOK_UP, 'looks a question up in the knowledge base')})`);
  if (unansweredQuestionOffered(b)) lines.push(`  ${nodeId('a', UNANSWERED_QUESTION)}(${mermaidLabel(UNANSWERED_QUESTION, 'records a question the business could not answer')})`);
  if (textConsentOn(b)) lines.push(`  ${nodeId('a', RECORD_TEXT_CONSENT)}(${mermaidLabel(RECORD_TEXT_CONSENT, 'records the caller\'s answer about texts')})`);
  for (const [name, spec] of Object.entries(b.actions)) {
    for (const [p, s] of Object.entries(spec.params)) if (s.type === 'slot' && s.from !== undefined && names.includes(s.from)) lines.push(`  ${nodeId('a', s.from)} -->|${mermaidLabel(p).slice(1, -1)}| ${nodeId('a', name)}`);
    for (const t of spec.then ?? []) lines.push(`  ${nodeId('a', name)} ==>|"then, after the yes"| ${nodeId('a', t)}`);
  }
  lines.push('```', '', 'A thin arrow is a value the lookup returned: the param must be one of its results on this call. A thick arrow is a follow-on action, run after the caller\'s yes with the values read back.');
  if (hasJourneys(b)) {
    lines.push('', '## Journeys', '', 'Each caller turn, the decision model reads which journey the caller wants; the agent model is offered only that journey\'s actions (or the root\'s).', '', '```mermaid', 'flowchart LR', '  root(["Root"])', '  subgraph journeys["Journeys"]');
    for (const [id, j] of Object.entries(b.journeys ?? {})) lines.push(`    ${nodeId('j', id)}[${mermaidLabel(id, j.when)}]`);
    lines.push('  end');
    const used = new Set<string>([...(b.root?.actions ?? []), ...Object.values(b.journeys ?? {}).flatMap((j) => j.actions)]);
    for (const n of [...used]) for (const t of b.actions[n]?.then ?? []) used.add(t);
    for (const n of names.filter((x) => used.has(x))) lines.push(`  ${nodeId('a', n)}${b.actions[n]!.kind === 'lookup' ? '[' : '[['}${mermaidLabel(n)}${b.actions[n]!.kind === 'lookup' ? ']' : ']]'}`);
    for (const id of Object.keys(b.journeys ?? {})) lines.push(`  root --> ${nodeId('j', id)}`);
    for (const n of b.root?.actions ?? []) lines.push(`  root --> ${nodeId('a', n)}`);
    for (const [id, j] of Object.entries(b.journeys ?? {})) for (const n of j.actions) lines.push(`  ${nodeId('j', id)} --> ${nodeId('a', n)}`);
    for (const n of names.filter((x) => used.has(x))) for (const t of b.actions[n]!.then ?? []) lines.push(`  ${nodeId('a', n)} ==>|"then, after the yes"| ${nodeId('a', t)}`);
    lines.push('```');
  }
  return `${lines.join('\n')}\n`;
}
