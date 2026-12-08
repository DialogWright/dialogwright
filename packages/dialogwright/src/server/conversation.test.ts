import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { callReader } from './conversation';
import { FakeS3 } from '../testing/fakeS3';
import { S3TraceStore, traceStoreSettingOf } from '../trace/store';

const dirs: string[] = [];
const fakes: FakeS3[] = [];
afterEach(async () => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  for (const f of fakes.splice(0)) await f.close();
});

function folder(): string {
  const d = mkdtempSync(join(tmpdir(), 'conversation-'));
  dirs.push(d);
  return d;
}

const turn = (sessionId: string, turnIndex: number, said: string | null, replies: string[]): Record<string, unknown> => ({
  v: 3, kind: 'converse', sessionId, turnIndex, ts: `2026-12-08T10:00:0${turnIndex}.000Z`, said, replies, tools: [],
});
const lines = (rs: Record<string, unknown>[]): string => rs.map((r) => JSON.stringify(r)).join('\n') + '\n';

describe('callReader', () => {
  it("reads a call's turns in order from its trace file", async () => {
    const dir = folder();
    writeFileSync(join(dir, 'c1.jsonl'), lines([turn('c1', 1, 'Is it open?', ['Yes, until five.']), turn('c1', 0, null, ['Hello.'])]));
    expect(await callReader({ traceDir: dir })('c1')).toEqual([
      { turn: 0, at: '2026-12-08T10:00:00.000Z', said: null, replies: ['Hello.'] },
      { turn: 1, at: '2026-12-08T10:00:01.000Z', said: 'Is it open?', replies: ['Yes, until five.'] },
    ]);
  });

  it('finds a call whose id has a colon', async () => {
    const dir = folder();
    writeFileSync(join(dir, 'v3_abc-123.jsonl'), lines([turn('v3:abc-123', 0, null, ['Hello.'])]));
    expect(await callReader({ traceDir: dir })('v3:abc-123')).toHaveLength(1);
  });

  it('returns null for a call with no record, and for a scripted call\'s trace', async () => {
    const dir = folder();
    writeFileSync(join(dir, 'CA9.jsonl'), lines([{ v: 2, sessionId: 'CA9', turnIndex: 0, ts: '2026-12-08T10:00:00.000Z' }]));
    const read = callReader({ traceDir: dir });
    expect(await read('nothing')).toBeNull();
    expect(await read('CA9')).toBeNull();
  });

  it('skips a half-written last line', async () => {
    const dir = folder();
    writeFileSync(join(dir, 'c2.jsonl'), lines([turn('c2', 0, null, ['Hello.'])]) + '{"v":3,"kind":"conv');
    expect(await callReader({ traceDir: dir })('c2')).toHaveLength(1);
  });

  it('reads from the trace store where the app has one', async () => {
    const keys = { accessKeyId: 'AKIDCONVERSATION', secretAccessKey: 'a-secret-the-fake-store-checks' };
    const s3 = await FakeS3.start({ bucket: 'call-traces', region: 'us-east-1', credentials: keys });
    fakes.push(s3);
    const setting = traceStoreSettingOf({ TRACE_STORE: 's3://call-traces/prod/traces', S3_ENDPOINT: s3.endpoint, S3_REGION: 'us-east-1', S3_ACCESS_KEY_ID: keys.accessKeyId, S3_SECRET_ACCESS_KEY: keys.secretAccessKey, S3_FORCE_PATH_STYLE: 'on' })!;
    const store = new S3TraceStore(setting, { server: 'web-1' });
    const sink = store.open('v3_abc-123', () => 0);
    sink.trace.write(turn('v3:abc-123', 0, null, ['Hello.']) as never);
    sink.trace.write(turn('v3:abc-123', 1, 'Hi', ['Welcome.']) as never);
    await store.flush();
    const read = callReader({ traceDir: folder(), traces: store.reader() });
    expect(await read('v3:abc-123')).toEqual([
      { turn: 0, at: '2026-12-08T10:00:00.000Z', said: null, replies: ['Hello.'] },
      { turn: 1, at: '2026-12-08T10:00:01.000Z', said: 'Hi', replies: ['Welcome.'] },
    ]);
    expect(await read('missing')).toBeNull();
  });
});
