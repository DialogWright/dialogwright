import { existsSync, readdirSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { readEnvFiles, resolveEnvFiles } from '../server/envFile';
import { consentNumber, fileConsentStore, verifyConsentDir, walkConsentFile } from './consent';
import { consentDirChecked } from './settings';

export const CONSENT_USAGE = [
  'usage: [ENV_FILE=<path>[,<path>...]] pnpm consent:verify [dir]',
  '       [ENV_FILE=<path>[,<path>...]] pnpm consent:show <number> [--app <id>] [--dir <dir>]',
  '  dir: the consent records (default: TEXT_CONSENT_DIR, an absolute path, from the environment or the settings files ENV_FILE names)',
  '  consent:verify: each app\'s day files, their hash chains walked; exit 1 at the first break',
  '  consent:show: every record for one number, oldest first, with its day file\'s chain checked. It prints the number whole, since it exists to answer for one number: a local command only, never one to run where others can read the output.',
].join('\n');

export interface ConsentIo {
  out(line: string): void;
  env: NodeJS.ProcessEnv;
  /** Where relative paths are from (pnpm's INIT_CWD). */
  cwd: string;
}

/**
 * The folder the commands read: the argument (a relative one from where the command runs), else TEXT_CONSENT_DIR (the
 * environment over the ENV_FILE files), which must be absolute, as the server holds it (consentDirChecked: throws). Null
 * where neither is set.
 */
function consentDir(arg: string | undefined, io: ConsentIo): string | null {
  if (arg !== undefined) return isAbsolute(arg) ? arg : resolve(io.cwd, arg);
  let named = io.env.TEXT_CONSENT_DIR?.trim();
  if (!named && io.env.ENV_FILE?.trim()) named = readEnvFiles(resolveEnvFiles(io.env.ENV_FILE, io.cwd)).TEXT_CONSENT_DIR?.trim();
  if (!named) return null;
  return consentDirChecked(named);
}

/** consentDir, a refused TEXT_CONSENT_DIR said (exit 2). */
function consentDirOr(arg: string | undefined, io: ConsentIo): string | null | { refused: string } {
  try {
    return consentDir(arg, io);
  } catch (e) {
    return { refused: e instanceof Error ? e.message : String(e) };
  }
}

const NO_DIR = 'no consent folder: name one, or set TEXT_CONSENT_DIR (in the environment or a file ENV_FILE names)';

/** `dialogwright consent:verify` and `consent:show`; returns the exit code. */
export function main(command: 'consent:verify' | 'consent:show', argv: readonly string[], io: ConsentIo): number {
  const positional: string[] = [];
  let app: string | undefined;
  let dirArg: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === '--app' || a === '--dir') {
      const v = argv[++i];
      if (v === undefined) { io.out(CONSENT_USAGE); return 2; }
      if (a === '--app') app = v; else dirArg = v;
    } else if (a.startsWith('--')) { io.out(CONSENT_USAGE); return 2; }
    else positional.push(a);
  }
  if (command === 'consent:verify') {
    if (positional.length > 1 || app !== undefined) { io.out(CONSENT_USAGE); return 2; }
    const dir = consentDirOr(positional[0] ?? dirArg, io);
    if (dir === null) { io.out(NO_DIR); return 2; }
    if (typeof dir !== 'string') { io.out(dir.refused); return 2; }
    const r = verifyConsentDir(dir);
    for (const l of r.lines) io.out(l);
    return r.ok ? 0 : 1;
  }
  if (positional.length !== 1) { io.out(CONSENT_USAGE); return 2; }
  const number = consentNumber(positional[0]!);
  if (number === null) { io.out(`"${positional[0]}" is not a phone number (E.164, or ten digits)`); return 2; }
  const dir = consentDirOr(dirArg, io);
  if (dir === null) { io.out(NO_DIR); return 2; }
  if (typeof dir !== 'string') { io.out(dir.refused); return 2; }
  const store = fileConsentStore(dir);
  const apps = app !== undefined ? [app] : existsSync(dir) ? readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort() : [];
  let bad = false;
  let shown = 0;
  for (const a of apps) {
    const records = store.history(a, number);
    for (const r of records) {
      io.out(`${r.at}  ${r.app}  ${r.number}  ${r.status}  ${r.source}  ${r.id}`);
      io.out(`  asked: ${r.asked}`);
      io.out(`  answered: ${r.answered}`);
      if (Object.keys(r.evidence).length > 0) io.out(`  evidence: ${JSON.stringify(r.evidence)}`);
      shown++;
    }
    // The chain of each day file the number appears in, so what was shown is known to be untouched.
    for (const day of new Set(records.map((r) => r.at.slice(0, 10)))) {
      const w = walkConsentFile(join(dir, a, `${day}.jsonl`));
      if (w.brokenAt === null) io.out(`${a}/${day}.jsonl: ${w.entries} records, chain intact`);
      else { bad = true; io.out(`${a}/${day}.jsonl: BROKEN at line ${w.brokenAt} of ${w.entries} (${w.why})`); }
    }
  }
  if (shown === 0) io.out(`no consent records for ${number}`);
  return bad ? 1 : 0;
}

/** The command's entry from the one command line (define/cli.ts). */
export const commandLine = (command: 'consent:verify' | 'consent:show') => (argv: readonly string[]): number =>
  main(command, argv, { out: (l) => console.log(l), env: process.env, cwd: process.env.INIT_CWD?.trim() || process.cwd() });
