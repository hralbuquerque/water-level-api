import { test, describe, afterEach, expect, vi } from 'vitest';
import request from 'supertest';
import { buildApp } from '../src/app.js';

afterEach(() => vi.unstubAllGlobals());

const get = (path) => request(buildApp({ env: {} })).get(path);
const NO_DATA = { error: { message: 'No data was found. This product may not be offered at this station at the requested time.' } };

/** Stub NOAA: `reply(begin_date)` gives each request's rows, or an error body. Returns the requests made. */
function stubNoaa(reply) {
  const calls = [];
  vi.stubGlobal('fetch', async (url) => {
    const p = Object.fromEntries(new URL(url).searchParams);
    calls.push(p);
    const body = await reply(p.begin_date);
    return { ok: true, json: async () => (Array.isArray(body) ? { data: body } : body) };
  });
  return calls;
}
const row = (t, v, q = 'v') => ({ t, v, s: '0.05', f: '0,0,0,0', q });

describe('GET /stations/:id/peak', () => {
  test('returns the highest reading with its time, datum, status and coverage', async () => {
    const calls = stubNoaa(() => [row('2012-10-29 23:00', '9.5'), row('2012-10-29 23:06', '11.486', 'p'), row('2012-10-29 23:12', ''), row('2012-10-29 23:18', '11.486')]);
    const res = await get('/stations/8518750/peak?start=2012-10-29T23:00&end=2012-10-29T23:18&datum=NAVD88');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      station: '8518750', name: 'The Battery', resolution: '6min', datum: 'NAVD88', units: 'english',
      start: '2012-10-29T23:00', end: '2012-10-29T23:18', retrievedAt: expect.any(String),
      peak: { t: '2012-10-29T23:06:00.000Z', v: 11.486, q: 'p', datum: 'NAVD88' }, // the first of two equal readings
      coverage: { expected: 4, missing: 1 },
    });
    expect(calls[0]).toMatchObject({ product: 'water_level', datum: 'NAVD' });
  });

  test('covers a range longer than /historical allows, wherever the peak falls and whatever order NOAA answers in', async () => {
    let n = 0;
    const calls = stubNoaa(async (begin) => {
      await new Promise((r) => setTimeout(r, (n++ % 3) * 2));
      const day = `${begin.slice(0, 4)}-${begin.slice(4, 6)}-${begin.slice(6, 8)}`;
      return [row(`${day} 00:00`, begin.startsWith('2014') ? '-1.0' : '-3.0')];
    });
    const res = await get('/stations/8518750/peak?start=2012-01-01&end=2014-12-31');
    expect(res.status).toBe(200);
    expect(calls).toHaveLength(36); // 1,096 days in chunks of 31
    expect(res.body.peak.v).toBe(-1); // a negative peak is still a peak
    expect(res.body.peak.t.slice(0, 4)).toBe('2014');
  });

  test('an outage for the whole period is "no data", not an error', async () => {
    stubNoaa(() => NO_DATA);
    const res = await get('/stations/8531680/peak?start=2012-11-01&end=2012-11-01');
    expect(res.status).toBe(200);
    expect(res.body.peak).toBeNull();
    expect(res.body.coverage).toMatchObject({ expected: 240, missing: 240 });
  });

  test('an outage for part of the period keeps the peak and reports the gap', async () => {
    stubNoaa((begin) => (begin === '20120101' ? [row('2012-01-01 00:00', '4')] : NO_DATA));
    const res = await get('/stations/8518750/peak?start=2012-01-01&end=2012-03-01');
    expect(res.body.peak.v).toBe(4);
    expect(res.body.coverage.missing).toBe(res.body.coverage.expected - 1);
  });

  test('one failed request fails the whole call, never a peak from partial data', async () => {
    stubNoaa((begin) => (begin === '20120201' ? { error: { message: 'Service unavailable' } } : [row('2012-01-01 00:00', '4')]));
    const res = await get('/stations/8518750/peak?start=2012-01-01&end=2012-06-01');
    expect(res.status).toBe(502);
    expect(res.body).toEqual({ error: 'NOAA API error: Service unavailable' });
  });

  test('a "no data" message on a failed NOAA response is a failure, not an outage', async () => {
    vi.stubGlobal('fetch', async () => ({ ok: false, status: 500, statusText: 'Error', json: async () => NO_DATA }));
    expect((await get('/stations/8518750/peak?start=2012-01-01&end=2012-01-02')).status).toBe(502);
  });

  test('a gap that runs across two NOAA requests is reported once', async () => {
    stubNoaa((begin) => (begin === '20120101' ? [row('2012-01-31 23:42', '1')] : [row('2012-02-01 00:12', '2')]));
    const res = await get('/stations/8518750/peak?start=2012-01-01&end=2012-02-01');
    expect(res.body.coverage.gaps).toContainEqual({ start: '2012-01-31T23:48:00.000Z', end: '2012-02-01T00:06:00.000Z', missing: 4 });
  });

  test('limits the work across all callers, turns extra ones away, and recovers', async () => {
    let now = 0;
    let most = 0;
    stubNoaa(async () => {
      most = Math.max(most, ++now);
      await new Promise((r) => setTimeout(r, 5));
      now--;
      return [row('2012-01-01 00:00', '4')];
    });
    const app = buildApp({ env: {} });
    const call = () => request(app).get('/stations/8518750/peak?start=2012-01-01&end=2012-12-31');
    const results = await Promise.all(Array.from({ length: 14 }, call));
    const busy = results.filter((r) => r.status === 503);
    expect(busy).toHaveLength(10);
    expect(busy[0].headers['retry-after']).toBe('10');
    expect(results.filter((r) => r.status === 200)).toHaveLength(4);
    expect(most).toBe(12);
    expect((await call()).status).toBe(200);
  });

  test('rejects bad requests without calling NOAA', async () => {
    const calls = stubNoaa(() => []);
    const range = 'start=2012-01-01&end=2012-01-02';
    expect((await get(`/stations/nope/peak?${range}`)).status).toBe(404);
    for (const q of [`${range}&datum=MLLW`, 'start=2012-01-01', 'start=2012-01-02&end=2012-01-01', 'start=2999-01-01&end=2999-01-02', 'start=earliest&end=2012-01-01']) {
      expect((await get(`/stations/8518750/peak?${q}`)).status, q).toBe(400);
    }
    const tooLong = await get('/stations/8518750/peak?start=2010-01-01&end=2016-01-01');
    expect(tooLong.body.error).toBe('range is 2192 days; the maximum for a peak is 1830');
    expect(calls).toHaveLength(0);
  });
});

describe('full UTC timestamps', () => {
  const requested = async (start, end, route = 'peak') => {
    const calls = stubNoaa(() => [row('2012-10-29 23:06', '1')]);
    const res = await get(`/stations/8518750/${route}?start=${encodeURIComponent(start)}&end=${encodeURIComponent(end)}`);
    return res.status === 200 ? [calls[0].begin_date, calls.at(-1).end_date] : res.status;
  };

  test('a start rounds up and an end rounds down to the minute', async () => {
    expect(await requested('2012-10-29T23:00:00Z', '2012-10-30T01:00:59Z')).toEqual(['20121029 23:00', '20121030 01:00']);
    expect(await requested('2012-10-29T23:59:00.250Z', '2012-10-30T01:00:00.999Z')).toEqual(['20121030 00:00', '20121030 01:00']);
  });

  test('+00:00 works, as Python writes it; other offsets are refused', async () => {
    expect(await requested('2012-10-29T23:00:00.123456+00:00', '2012-10-30T01:00:00+00:00')).toEqual(['20121029 23:01', '20121030 01:00']);
    expect(await requested('2012-10-29T23:00:00-04:00', '2012-10-30T01:00:00Z')).toBe(400);
  });

  test('impossible dates and times are still refused', async () => {
    for (const start of ['2012-02-30T10:00:30Z', '2012-01-01T25:00:00Z', '2012-01-01T10:00:75Z']) {
      expect(await requested(start, '2012-10-30T01:00:00Z'), start).toBe(400);
    }
  });

  test('/historical and /predictions accept them too', async () => {
    for (const route of ['historical', 'predictions']) {
      expect(await requested('2012-10-29T23:00:00Z', '2012-10-30T01:00:00Z', route), route).toEqual(['20121029 23:00', '20121030 01:00']);
    }
  });
});
