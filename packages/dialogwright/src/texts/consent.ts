import { createHash } from 'node:crypto';
import { appendFileSync, chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { GENESIS } from '../audit/log';
import { canonicalJson } from '../jev/cassette';

/**
 * The consent store: proof that a number agreed to be texted, kept as a hash chain like the audit.
 * Each record holds the number whole, the question as the person heard or saw it (`asked`), their answer in
 * their own words as recognised or given (`answered`: on a call or a chat, the caller's words of that turn,
 * which may hold more than the answer), and the evidence of how it was given. It is the one place the number
 * is kept whole, and is read with consent:show on the server's own machine.
 *
 * `declined` is a no, or a record whose readings disagree (it counts as no consent); `revoked` is a
 * consent taken back (a STOP).
 */
export type ConsentStatus = 'granted' | 'declined' | 'revoked';

/** Where the answer came from: the opt-in page, a call, a chat, or a keyword (STOP, START) sent by text. */
export type ConsentSource = 'web' | 'voice' | 'chat' | 'keyword';

/** What a caller of the store gives: the record before it has an id, a time or a place in the chain. */
export interface ConsentDraft {
  app: string;
  /** The number, E.164 (consentNumber); the store refuses what is not one. */
  number: string;
  status: ConsentStatus;
  source: ConsentSource;
  /** The words of the asking, as said or shown. */
  asked: string;
  /** The answer, as given. */
  answered: string;
  /** Anything else that shows how the answer was given (a page's address, a call's id, the readings). */
  evidence: Readonly<Record<string, string | number | boolean>>;
}

/** A draft as kept: `id` is `<app>-<YYYYMMDD>-<seq>`, `at` the UTC time, and `hash` covers every other field. */
export interface ConsentRecord extends ConsentDraft {
  v: 1;
  id: string;
  at: string;
  prevHash: string;
  hash: string;
}

export interface ConsentStore {
  /** Keep a draft at `atMs`, linked to the record before it in its day's chain. Throws for a number that is not a phone number. */
  append(d: ConsentDraft, atMs: number): ConsentRecord;
  /** The newest record for the number in the app, or null where none. */
  latest(app: string, number: string): ConsentRecord | null;
  /** Every record for the number in the app, oldest first. */
  history(app: string, number: string): ConsentRecord[];
}

/**
 * A number as E.164: "+" and 8 to 15 digits, or ten digits, or eleven with a leading 1 (both read as +1),
 * any spaces, dots, dashes and brackets set aside. Null for anything else.
 */
export function consentNumber(raw: string): string | null {
  const s = raw.trim().replace(/[\s().-]/g, '');
  if (/^\+[1-9]\d{7,14}$/.test(s)) return s;
  if (/^[2-9]\d{9}$/.test(s)) return `+1${s}`;
  if (/^1[2-9]\d{9}$/.test(s)) return `+${s}`;
  return null;
}

const APP_ID = /^[a-z][a-z0-9_-]*$/;

const hashOf = (r: Omit<ConsentRecord, 'hash'>): string => createHash('sha256').update(canonicalJson(r), 'utf8').digest('hex');

/** The draft's number as E.164; throws for a number or an app that is refused, before anything is written. */
function checked(d: ConsentDraft): string {
  const number = consentNumber(d.number);
  if (number === null) throw new Error(`consent: "${d.number}" is not a phone number (E.164, or ten digits)`);
  if (!APP_ID.test(d.app)) throw new Error(`consent: "${d.app}" is not an app id`);
  return number;
}

/** The record a draft makes as the `seq`th of its day, after `prevHash`. */
function recordOf(d: ConsentDraft, atMs: number, seq: number, prevHash: string): ConsentRecord {
  const number = checked(d);
  const at = new Date(atMs).toISOString();
  const base: Omit<ConsentRecord, 'hash'> = {
    v: 1, id: `${d.app}-${at.slice(0, 10).replaceAll('-', '')}-${seq}`, at, app: d.app, number, status: d.status, source: d.source,
    asked: d.asked, answered: d.answered, evidence: { ...d.evidence }, prevHash,
  };
  return { ...base, hash: hashOf(base) };
}

const forNumber = (records: readonly ConsentRecord[], number: string): ConsentRecord[] => {
  const n = consentNumber(number);
  return n === null ? [] : records.filter((r) => r.number === n);
};

/** A store in memory, for tests: one chain per app and UTC day, as the files have. */
export function memoryConsentStore(): ConsentStore {
  const days = new Map<string, ConsentRecord[]>();
  const history = (app: string, number: string): ConsentRecord[] => {
    const keys = [...days.keys()].filter((k) => k.startsWith(`${app}/`)).sort();
    return forNumber(keys.flatMap((k) => days.get(k)!), number);
  };
  return {
    append(d, atMs) {
      const day = new Date(atMs).toISOString().slice(0, 10);
      const key = `${d.app}/${day}`;
      const kept = days.get(key) ?? [];
      const r = recordOf(d, atMs, kept.length + 1, kept.at(-1)?.hash ?? GENESIS);
      days.set(key, [...kept, r]);
      return r;
    },
    history,
    latest: (app, number) => history(app, number).at(-1) ?? null,
  };
}

const readLines = (file: string): string[] => readFileSync(file, 'utf8').split('\n').filter(Boolean);

/** A day file as read: its size and modified time when read (to know it changed), and its records. */
interface DayRead {
  size: number;
  mtimeMs: number;
  records: ConsentRecord[];
}

/** An app's records as a store keeps them in memory: each day file's, and every record by its number, oldest first. */
interface AppIndex {
  files: Map<string, DayRead>;
  byNumber: Map<string, ConsentRecord[]>;
}

/**
 * A store in files: `<dir>/<app>/<YYYY-MM-DD>.jsonl`, one line a record, each day its own chain (its first
 * record links to GENESIS), the day the server's UTC day as the audit's. Folders are mode 700 and files 600.
 * The files are the record; reads come from a map of each app's records by number, loaded at its first read
 * and kept up to date by each append (final review, decided 2026-12-07), a day file read again only where it
 * changed since (its size or modified time: written by another store or process, or edited). A file that does
 * not parse is never mapped: every read throws, and a sender reads a throw as no consent.
 */
export function fileConsentStore(dir: string): ConsentStore {
  const secure = (path: string): void => {
    mkdirSync(path, { recursive: true, mode: 0o700 });
    chmodSync(path, 0o700);
  };
  const dayFiles = (app: string): string[] => {
    const folder = join(dir, app);
    return existsSync(folder) ? readdirSync(folder).filter((n) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(n)).sort().map((n) => join(folder, n)) : [];
  };
  /** A day file's records; a line that does not parse throws, naming the file and line (a sender reads a throw as no consent). */
  const recordsOf = (file: string): ConsentRecord[] =>
    readLines(file).map((line, i) => {
      try {
        return JSON.parse(line) as ConsentRecord;
      } catch {
        throw new Error(`consent: ${file} line ${i + 1} is not a record (torn or edited): run consent:verify`);
      }
    });
  const stamp = (file: string): { size: number; mtimeMs: number } => {
    const st = statSync(file);
    return { size: st.size, mtimeMs: Math.floor(st.mtimeMs) };
  };
  const same = (a: DayRead | undefined, b: { size: number; mtimeMs: number }): a is DayRead => a !== undefined && a.size === b.size && a.mtimeMs === b.mtimeMs;
  const indexes = new Map<string, AppIndex>();
  /** The app's map, its day files read again where any changed since it was made; throws (and keeps no map) where one does not parse. */
  const indexOf = (app: string): AppIndex => {
    const was = indexes.get(app);
    const stamps = dayFiles(app).map((f) => [f, stamp(f)] as const);
    if (was !== undefined && stamps.length === was.files.size && stamps.every(([f, st]) => same(was.files.get(f), st))) return was;
    indexes.delete(app);
    const files = new Map<string, DayRead>();
    for (const [f, st] of stamps) {
      const before = was?.files.get(f);
      files.set(f, same(before, st) ? before : { ...st, records: recordsOf(f) });
    }
    const byNumber = new Map<string, ConsentRecord[]>();
    for (const day of files.values()) for (const r of day.records) byNumber.set(r.number, [...(byNumber.get(r.number) ?? []), r]);
    const made = { files, byNumber };
    indexes.set(app, made);
    return made;
  };
  const history = (app: string, number: string): ConsentRecord[] => {
    if (!APP_ID.test(app)) return [];
    const n = consentNumber(number);
    return n === null ? [] : [...(indexOf(app).byNumber.get(n) ?? [])];
  };
  return {
    append(d, atMs) {
      checked(d);
      const file = join(dir, d.app, `${new Date(atMs).toISOString().slice(0, 10)}.jsonl`);
      secure(dir);
      secure(join(dir, d.app));
      const kept = existsSync(file) ? recordsOf(file) : [];
      const r = recordOf(d, atMs, kept.length + 1, kept.at(-1)?.hash ?? GENESIS);
      // A file whose last line lacks its newline (edited by hand) gets one first, so no record is joined to it.
      const open = existsSync(file) && !readFileSync(file, 'utf8').endsWith('\n');
      appendFileSync(file, (open ? '\n' : '') + JSON.stringify(r) + '\n', { mode: 0o600 });
      chmodSync(file, 0o600);
      // Into the map, where it holds this day's file as it was before the append; else the map is made again at the next read.
      const index = indexes.get(d.app);
      const before = index?.files.get(file);
      if (index !== undefined && (before?.records.length ?? 0) === kept.length) {
        index.files.set(file, { ...stamp(file), records: [...kept, r] });
        index.byNumber.set(r.number, [...(index.byNumber.get(r.number) ?? []), r]);
      } else indexes.delete(d.app);
      return r;
    },
    history,
    latest: (app, number) => history(app, number).at(-1) ?? null,
  };
}

/** One day file's chain walked: the 1-based line of its first bad record, or null where it is intact. */
export function walkConsentFile(file: string): { entries: number; brokenAt: number | null; why: string } {
  const lines = readLines(file);
  let prev = GENESIS;
  for (const [i, line] of lines.entries()) {
    let r: ConsentRecord;
    try {
      r = JSON.parse(line) as ConsentRecord;
    } catch {
      return { entries: lines.length, brokenAt: i + 1, why: 'not JSON' };
    }
    const { hash, ...rest } = r;
    if (r.prevHash !== prev) return { entries: lines.length, brokenAt: i + 1, why: 'broken link' };
    if (hashOf(rest) !== hash) return { entries: lines.length, brokenAt: i + 1, why: 'hash mismatch' };
    prev = hash;
  }
  return { entries: lines.length, brokenAt: null, why: '' };
}

/** Every app folder's day files under `dir`, each chain walked; `ok` is false at any break. */
export function verifyConsentDir(dir: string): { ok: boolean; lines: string[] } {
  if (!existsSync(dir)) return { ok: true, lines: [`no consent records in ${dir}`] };
  const lines: string[] = [];
  let ok = true;
  for (const app of readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort()) {
    for (const f of readdirSync(join(dir, app)).filter((n) => n.endsWith('.jsonl')).sort()) {
      const r = walkConsentFile(join(dir, app, f));
      if (r.brokenAt === null) lines.push(`${app}/${f}: ${r.entries} records, chain intact`);
      else {
        ok = false;
        lines.push(`${app}/${f}: BROKEN at line ${r.brokenAt} of ${r.entries} (${r.why})`);
      }
    }
  }
  return { ok, lines };
}
