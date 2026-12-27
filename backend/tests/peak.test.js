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

describe('sharing the peak endpoint', () => {
  const KEY = 'k'.repeat(32);
  const YEAR = '/stations/8518750/peak?start=2012-01-01&end=2012-12-31'; // 12 NOAA requests
  const newApp = (env = {}) => buildApp({ env: { MONITOR_KEY: KEY, TRUST_PROXY: '1', ...env } });
  // .then() sends the request now rather than when it is awaited
  const callAs = (app, ip, path = YEAR) => request(app).get(path).set('X-Forwarded-For', ip).then((r) => r);
  const callMonitor = (app, path = YEAR) => request(app).get(path).set('Authorization', `Bearer ${KEY}`).then((r) => r);

  /** NOAA requests that wait until answered, and fail when aborted, as fetch does. */
  function heldNoaa() {
    const held = [];
    vi.stubGlobal('fetch', (url, { signal }) => new Promise((resolve, reject) => {
      const call = { begin: new URL(url).searchParams.get('begin_date'), station: new URL(url).searchParams.get('station'), open: true };
      const answer = (body) => () => { call.open = false; resolve({ ok: true, json: async () => body }); };
      call.answer = answer({ data: [row('2012-01-01 00:00', '4')] });
      call.fail = answer({ error: { message: 'Service unavailable' } });
      signal.addEventListener('abort', () => { call.open = false; reject(signal.reason); });
      held.push(call);
    }));
    return held;
  }
  const open = (held) => held.filter((c) => c.open);
  const until = (check) => vi.waitFor(() => expect(check()).toBe(true));
  async function finish(held, ...calls) {
    let done = false;
    const all = Promise.all(calls).finally(() => { done = true; });
    while (!done) {
      open(held).forEach((c) => c.answer());
      await new Promise((r) => setTimeout(r, 1));
    }
    return all;
  }

  test('public callers get two slots, one each, and the monitor still gets three', async () => {
    const held = heldNoaa();
    const app = newApp();
    const first = callAs(app, '1.1.1.1');
    const second = callAs(app, '2.2.2.2');
    await until(() => open(held).length === 12);

    const again = await callAs(app, '1.1.1.1');
    expect([again.status, again.headers['retry-after']]).toEqual([429, '10']);
    const third = await callAs(app, '3.3.3.3');
    expect([third.status, third.headers['retry-after']]).toEqual([503, '10']);

    const results = await finish(held, first, second, callMonitor(app), callMonitor(app), callMonitor(app));
    expect(results.map((r) => r.status)).toEqual([200, 200, 200, 200, 200]);
    expect((await finish(held, callAs(app, '3.3.3.3')))[0].status).toBe(200); // the slots came back
  });

  test('the monitor can use every slot but no more, with 12 NOAA requests at once', async () => {
    const held = heldNoaa();
    const app = newApp();
    const calls = Array.from({ length: 6 }, () => callMonitor(app));
    expect((await Promise.race(calls)).status).toBe(503);
    await until(() => open(held).length === 12);
    await new Promise((r) => setTimeout(r, 20));
    expect(open(held)).toHaveLength(12);
    const statuses = (await finish(held, ...calls)).map((r) => r.status).sort();
    expect(statuses).toEqual([200, 200, 200, 200, 200, 503]);
  });

  test("the monitor's NOAA requests go before waiting public ones", async () => {
    const held = heldNoaa();
    const app = newApp();
    const calls = [callAs(app, '1.1.1.1'), callAs(app, '2.2.2.2')];
    await until(() => open(held).length === 12);
    calls.push(callMonitor(app, YEAR.replace('8518750', '8531680')));
    await new Promise((r) => setTimeout(r, 50)); // its 6 requests are waiting
    open(held).slice(0, 6).forEach((c) => c.answer());
    await until(() => held.length === 18);
    expect(held.slice(12).map((c) => c.station)).toEqual(Array(6).fill('8531680'));
    await finish(held, ...calls);
  });

  test('a caller that disconnects frees its slot and stops its NOAA requests', async () => {
    const held = heldNoaa();
    const app = newApp();
    const server = app.listen(0);
    try {
      const leaving = new AbortController();
      const { get: httpGet } = await import('node:http');
      const req = httpGet({ port: server.address().port, path: YEAR, signal: leaving.signal });
      req.on('error', () => {});
      await until(() => open(held).length === 6);
      leaving.abort();
      await until(() => open(held).length === 0);
      expect(held).toHaveLength(6); // the other 6 were never sent
    } finally {
      server.close();
    }
  });

  test('one failed request stops the rest', async () => {
    const held = heldNoaa();
    const call = callAs(newApp(), '1.1.1.1');
    await until(() => open(held).length === 6);
    held[0].fail();
    expect((await call).status).toBe(502);
    expect(open(held)).toHaveLength(0);
    expect(held).toHaveLength(6);
  });

  test('a lookup NOAA leaves hanging ends after 30 seconds with a 504', async () => {
    const held = heldNoaa();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const call = callAs(newApp(), '1.1.1.1');
      while (open(held).length < 6) await new Promise((r) => setImmediate(r));
      vi.advanceTimersByTime(29_999);
      expect(open(held)).toHaveLength(6);
      vi.advanceTimersByTime(1);
      const res = await call;
      expect(res.status).toBe(504);
      expect(res.body.error).toMatch(/30 seconds/);
      expect(open(held)).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });

  test('allows 6 peaks a minute per caller; the monitor is not limited', async () => {
    stubNoaa(() => [row('2012-01-01 00:00', '4')]);
    const app = newApp({ RATE_LIMIT: '7' });
    const day = '/stations/8518750/peak?start=2012-01-01&end=2012-01-01';
    for (let i = 0; i < 6; i++) expect((await callAs(app, '1.1.1.1', day)).status).toBe(200);
    const res = await callAs(app, '1.1.1.1', day);
    expect([res.status, res.body.error]).toEqual([429, 'too many peak requests: the limit is 6 per minute']);
    expect((await callAs(app, '2.2.2.2', day)).status).toBe(200);
    for (let i = 0; i < 9; i++) expect((await callMonitor(app, day)).status).toBe(200);
  });

  test('counts one IPv6 network as one caller, and IPv4 addresses separately', async () => {
    const held = heldNoaa();
    const app = newApp();
    const first = callAs(app, '2001:db8:1:1::1');
    await until(() => open(held).length === 6);
    expect((await callAs(app, '2001:db8:1:1:ffff::2')).status).toBe(429);
    await finish(held, first);

    const a = callAs(app, '::ffff:1.1.1.1');
    const b = callAs(app, '::ffff:2.2.2.2');
    expect((await finish(held, a, b)).map((r) => r.status)).toEqual([200, 200]);

    stubNoaa(() => [row('2012-01-01 00:00', '4')]);
    const day = '/stations/8518750/peak?start=2012-01-01&end=2012-01-01';
    const statuses = [];
    for (let i = 1; i <= 7; i++) statuses.push((await callAs(app, `2001:db8:2:1::${i}`, day)).status);
    expect(statuses).toEqual([200, 200, 200, 200, 200, 200, 429]);
  });

  test('refuses a wrong key, on a server with or without one, and a short MONITOR_KEY', async () => {
    const calls = stubNoaa(() => []);
    for (const env of [{ MONITOR_KEY: KEY }, {}]) {
      const res = await request(buildApp({ env })).get(YEAR).set('Authorization', 'Bearer wrong');
      expect(res.status).toBe(401);
      expect(res.body.error).toMatch(/monitor key/);
    }
    expect(calls).toHaveLength(0);
    expect(() => buildApp({ env: { MONITOR_KEY: 'short' } })).toThrow(/32 characters/);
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
