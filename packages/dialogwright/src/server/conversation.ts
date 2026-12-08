import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { safeFileStem } from './fileStem';
import { isConverseRecord } from '../trace/types';
import type { S3TraceReader } from '../trace/store';
import type { CallTurn } from '../converse/app';

/**
 * A reader of one agent call's conversation from its trace: the turns in order, what the caller said and
 * what the line said, or null where there is no record of that call (no trace, or one that is not an agent
 * call's). It reads the trace store where the app has one, else the trace file, the files a call's trace is
 * written to (`<traceDir>/<safeFileStem(callId)>.jsonl`). An app's pages are given it as `readCall`, so a
 * page can show the call a record was made on.
 */
export function callReader(o: { traceDir: string; traces?: S3TraceReader }): (callId: string) => Promise<CallTurn[] | null> {
  return async (callId) => {
    const stem = safeFileStem(callId);
    let lines: string[];
    if (o.traces !== undefined) {
      const joined = await o.traces.read(stem);
      if (joined === null) return null;
      lines = joined.trace;
    } else {
      try {
        lines = (await readFile(join(o.traceDir, `${stem}.jsonl`), 'utf8')).split('\n');
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
        throw err;
      }
    }
    const turns: CallTurn[] = [];
    for (const line of lines) {
      if (line.trim() === '') continue;
      let record: unknown;
      try {
        record = JSON.parse(line);
      } catch {
        continue; // a half-written last line
      }
      if (isConverseRecord(record)) turns.push({ turn: record.turnIndex, at: record.ts, said: record.said, replies: record.replies });
    }
    if (turns.length === 0) return null;
    return turns.sort((a, b) => a.turn - b.turn);
  };
}
