import { test, describe, beforeEach, expect } from 'vitest';
import { fetchPrecipitation, clearCache, CostCapError, TERMS } from '../src/weatherNext.js';

const ENV = { WN_PROJECT: 'proj', WN_DATASET: 'weathernext_3', WN_MAX_GB: '200' };
const GAUGES = [
  { id: '8518750', lat: 40.700554, lng: -74.01417 },
  { id: '8531680', lat: 40.4669, lng: -74.0094 },
];

/** Fake BigQuery client: fixed dry-run estimates and results, every call recorded. */
function fakeClient({ initGb = 1.5, precipGb = 106, init = '2026-11-26T12:00:00.000Z', rows = [] } = {}) {
  const calls = [];
  const isInit = (q) => q.includes('MAX(init_time)');
  return {
    calls,
    async createQueryJob(opts) {
      calls.push({ kind: 'dry', ...opts });
      const gb = isInit(opts.query) ? initGb : precipGb;
      return [{ metadata: { statistics: { totalBytesProcessed: String(gb * 1e9) } } }];
    },
    async query(opts) {
      calls.push({ kind: 'run', ...opts });
      return [isInit(opts.query) ? [{ init: { value: init } }] : rows];
    },
  };
}

beforeEach(() => clearCache());

describe('fetchPrecipitation', () => {
  test('a dry run only estimates and never runs a query', async () => {
    const client = fakeClient();
    const res = await fetchPrecipitation(GAUGES, { dryRun: true, client, env: ENV });
    expect(res).toEqual({ dryRun: true, estimatedGb: { latestRun: 1.5, precipitation: 106 }, capGb: 200 });
    expect(client.calls.every((c) => c.kind === 'dry' && c.dryRun === true)).toBe(true);
  });

  test('the default cap of 0 refuses before anything is billed', async () => {
    const client = fakeClient();
    const env = { WN_PROJECT: 'proj', WN_DATASET: 'weathernext_3' };
    await expect(fetchPrecipitation(GAUGES, { client, env })).rejects.toBeInstanceOf(CostCapError);
    expect(client.calls.some((c) => c.kind === 'run')).toBe(false);
  });

  test('refuses the precipitation query when its estimate is over the cap', async () => {
    const client = fakeClient({ precipGb: 500 });
    await expect(fetchPrecipitation(GAUGES, { client, env: ENV })).rejects.toThrow(/~500\.0 GB, over the 200\.0 GB cap/);
    // Only the small latest-run query ran
    expect(client.calls.filter((c) => c.kind === 'run')).toHaveLength(1);
  });

  test('every real query carries BigQuery\'s own billing cap', async () => {
    const client = fakeClient();
    await fetchPrecipitation(GAUGES, { client, env: ENV });
    const runs = client.calls.filter((c) => c.kind === 'run');
    expect(runs).toHaveLength(2);
    for (const r of runs) expect(r.maximumBytesBilled).toBe(String(200e9));
  });

  test('queries the latest run at the gauges\' nearest cells, one query for all gauges', async () => {
    const client = fakeClient();
    await fetchPrecipitation(GAUGES, { hours: 12, client, env: ENV });
    const run = client.calls.filter((c) => c.kind === 'run')[1];
    expect(run.query).toContain('`proj.weathernext_3.weathernext_3_0_0_0p1deg`');
    expect(run.params).toEqual({
      ids: ['8518750', '8531680'],
      lats: [40.700554, 40.4669],
      lngs: [-74.01417, -74.0094],
      init: new Date('2026-11-26T12:00:00.000Z'),
      hours: 12,
    });
  });

  test('returns hourly percentiles in inches per gauge, flagged as experimental', async () => {
    const rows = [
      { id: '8518750', cell_lat: 40.7, cell_lng: -74.0, hours: 1, p10: 0, p50: 0.001, p90: 0.00254 },
      { id: '8518750', cell_lat: 40.7, cell_lng: -74.0, hours: 2, p10: 0, p50: 0.002, p90: 0.005 },
    ];
    const res = await fetchPrecipitation(GAUGES, { hours: 2, client: fakeClient({ rows }), env: ENV });
    expect(res.terms).toBe(TERMS);
    expect(res.init).toBe('2026-11-26T12:00:00.000Z');
    expect(res.units).toBe('in');
    expect(res.points[0]).toEqual({
      id: '8518750', lat: 40.700554, lng: -74.01417, cell: { lat: 40.7, lng: -74.0 },
      forecast: [
        { t: '2026-11-26T13:00:00.000Z', hours: 1, p10: 0, p50: 0.039, p90: 0.1 },
        { t: '2026-11-26T14:00:00.000Z', hours: 2, p10: 0, p50: 0.079, p90: 0.197 },
      ],
    });
    // A gauge with no cell in range comes back empty, not missing
    expect(res.points[1]).toMatchObject({ id: '8531680', cell: null, forecast: [] });
  });

  test('repeat calls reuse the cached run and forecast instead of billing again', async () => {
    const client = fakeClient();
    await fetchPrecipitation(GAUGES, { client, env: ENV });
    await fetchPrecipitation(GAUGES, { client, env: ENV });
    expect(client.calls).toHaveLength(4); // 2 dry + 2 runs, all from the first call
  });

  test('takes a single point', async () => {
    const client = fakeClient();
    await fetchPrecipitation({ lat: 40.7, lng: -74.0 }, { dryRun: true, client, env: ENV });
    expect(client.calls[1].params.ids).toEqual(['point']);
  });

  test('rejects bad input before touching BigQuery', async () => {
    const client = fakeClient();
    await expect(fetchPrecipitation({ lat: 91, lng: 0 }, { client, env: ENV })).rejects.toThrow(/invalid coordinates/);
    await expect(fetchPrecipitation(GAUGES, { hours: 0, client, env: ENV })).rejects.toThrow(/hours/);
    await expect(fetchPrecipitation(GAUGES, { client, env: {} })).rejects.toThrow(/not configured/);
    expect(client.calls).toHaveLength(0);
  });
});
