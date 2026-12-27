import { appendFile, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createPoller } from '../src/poller.js';
import { openFileStore } from '../src/readingStore.js';

const BATTERY = '8518750';
const NO_DATA = { error: { message: 'No data was found.' } };
let dir, file, urls, respond;

// respond(product, station) -> NOAA body
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'], now: new Date('2026-11-11T12:00:00Z') });
  dir = await mkdtemp(join(tmpdir(), 'poller-'));
  file = join(dir, 'readings.jsonl');
  urls = [];
  vi.stubGlobal('fetch', async (url) => {
    const q = new URL(url).searchParams;
    urls.push(q);
    return { ok: true, json: async () => respond(q.get('product'), q.get('station')) };
  });
});
afterEach(async () => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  await rm(dir, { recursive: true });
});

const row = (t, v, q = 'p') => ({ t: `2026-11-11 ${t}`, v, s: '0.05', f: '0,0,0,0', q });
const only6min = (...rows) => (product) => (product === 'water_level' ? { data: rows } : NO_DATA);
const saved = async () => (await readFile(file, 'utf8')).trim().split('\n').map((l) => JSON.parse(l));
const sixMin = (results) => results.find((r) => r.resolution === '6min');
const begin6min = () => urls.findLast((q) => q.get('product') === 'water_level').get('begin_date');

test('saves every reading in the window once, with when it was seen', async () => {
  respond = only6min(row('11:48', '1.0'), row('11:54', '1.2'));
  const poller = createPoller({ stations: [BATTERY], store: await openFileStore(file) });

  expect(sixMin(await poller.pollOnce())).toMatchObject({ added: 2, revised: 0, stale: false, latest: { v: 1.2 } });
  expect(sixMin(await poller.pollOnce())).toMatchObject({ added: 0, revised: 0 });

  const rows = await saved();
  expect(rows).toHaveLength(2);
  expect(rows[0]).toEqual({
    station: BATTERY, datum: 'MSL', units: 'english', t: '2026-11-11T11:48:00.000Z', v: 1, s: 0.05,
    f: '0,0,0,0', q: 'p', resolution: '6min', observedAt: '2026-11-11T12:00:00.000Z',
  });
});

test('keeps the old version when NOAA revises a reading', async () => {
  const poller = createPoller({ stations: [BATTERY], store: await openFileStore(file) });
  respond = only6min(row('11:54', '1.2'));
  await poller.pollOnce();
  respond = only6min(row('11:54', '1.3', 'v'));
  expect(sixMin(await poller.pollOnce())).toMatchObject({ added: 0, revised: 1 });
  expect((await saved()).map((r) => [r.v, r.q])).toEqual([[1.2, 'p'], [1.3, 'v']]);
});

test('backfills from the last stored reading after a restart', async () => {
  respond = only6min(row('11:54', '1.2'));
  await createPoller({ stations: [BATTERY], store: await openFileStore(file) }).pollOnce();
  expect(begin6min()).toBe('20261111 09:00');

  vi.setSystemTime(new Date('2026-11-13T12:00:00Z'));
  await createPoller({ stations: [BATTERY], store: await openFileStore(file) }).pollOnce();
  expect(begin6min()).toBe('20261111 11:54');
});

test('reports when it was off too long to backfill', async () => {
  respond = only6min(row('11:54', '1.2'));
  const poller = createPoller({ stations: [BATTERY], store: await openFileStore(file) });
  await poller.pollOnce();
  vi.setSystemTime(new Date('2027-03-01T12:00:00Z'));
  expect(sixMin(await poller.pollOnce()).unfilledFrom).toBe('2026-11-11T11:54:00.000Z');
});

test('re-reads stored 6-minute readings once a day to pick up verification', async () => {
  const poller = createPoller({ stations: [BATTERY], store: await openFileStore(file) });
  respond = only6min(row('11:54', '1.2'));
  await poller.pollOnce();

  vi.setSystemTime(new Date('2026-12-20T12:00:00Z'));
  respond = only6min({ ...row('', '2.0'), t: '2026-12-20 11:54' });
  await poller.pollOnce(); // backfill; the daily re-read is done here too
  await poller.pollOnce();
  expect(begin6min()).toBe('20261220 09:00');

  vi.setSystemTime(new Date('2026-12-21T12:00:00Z'));
  await poller.pollOnce();
  expect(urls.filter((q) => q.get('product') === 'water_level').some((q, i) => i > 3 && q.get('begin_date') === '20261111 11:54')).toBe(true);
});

test('an outage is stale, not an error, and old readings are stale too', async () => {
  const poller = createPoller({ stations: [BATTERY], store: await openFileStore(file) });
  respond = () => NO_DATA;
  expect(sixMin(await poller.pollOnce())).toMatchObject({ latest: null, stale: true, added: 0 });
  respond = only6min(row('11:00', '1.2'), row('11:54', ''));
  expect(sixMin(await poller.pollOnce())).toMatchObject({ latest: { v: 1.2 }, stale: true, added: 2 });
});

test('one gauge failing does not stop the others', async () => {
  respond = (product, station) => (station === BATTERY ? { error: { message: 'boom' } } : { data: [row('11:54', '1.2')] });
  const poller = createPoller({ stations: [BATTERY, '8531680'], store: await openFileStore(file) });
  const results = await poller.pollOnce();
  expect(results.filter((r) => r.error).map((r) => r.station)).toEqual([BATTERY, BATTERY]);
  expect(await saved()).toHaveLength(2);
});

test('keeps polling after an error, and stops', async () => {
  let done;
  const next = () => new Promise((resolve) => (done = resolve));
  respond = () => ({ error: { message: 'boom' } });
  const poller = createPoller({ stations: [BATTERY], store: await openFileStore(file), intervalMs: 60_000, onPoll: (r) => done(r) });

  let polled = next();
  poller.start();
  expect(sixMin(await polled).error).toMatch('boom');

  respond = only6min(row('11:54', '1.2'));
  polled = next();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(sixMin(await polled).added).toBe(1);

  await poller.stop();
  const count = urls.length;
  await vi.advanceTimersByTimeAsync(300_000);
  expect(urls).toHaveLength(count);
});

test('recovers from a line cut off by a crash', async () => {
  respond = only6min(row('11:54', '1.2'));
  await createPoller({ stations: [BATTERY], store: await openFileStore(file) }).pollOnce();
  await appendFile(file, '{"station":"85');

  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const store = await openFileStore(file);
  expect(warn).toHaveBeenCalledOnce();
  warn.mockRestore();
  respond = only6min(row('11:54', '1.2'), row('12:00', '1.4'));
  await createPoller({ stations: [BATTERY], store }).pollOnce();
  expect(JSON.parse((await readFile(file, 'utf8')).trim().split('\n').at(-1)).v).toBe(1.4);
});
