/**
 * Google DeepMind WeatherNext 3 precipitation forecasts, read from BigQuery.
 *
 * Part of the "Latest" feature's auxiliary data (docs/plan.md): next-hours
 * precipitation at each gauge. The data is an experimental dataset under
 * experimental terms of use, so every response says so.
 *
 * Cost: BigQuery bills on-demand queries by bytes scanned, and this table is big.
 * Dry-run estimates (free) are roughly 1.5 GB to find the latest forecast run and
 * ~110 GB to read precipitation for one run, whatever the number of points (the
 * table is columnar, so cost follows the columns read, not the rows kept). The
 * real bill can be lower, since the estimate is an upper bound, but don't rely on that.
 * So every query here:
 *   1. is dry-run first (free), and is refused if the estimate exceeds the cap;
 *   2. then runs with `maximumBytesBilled` set to the cap, so BigQuery itself
 *      refuses to bill more.
 * The cap comes from WN_MAX_GB and defaults to 0, so nothing is ever billed
 * unless you raise it on purpose. `dryRun: true` returns the estimates without running.
 * Results are cached per forecast run, so repeat calls don't bill again.
 *
 * Config (backend/.env): WN_PROJECT (the project queries are billed to),
 * WN_DATASET (the linked WeatherNext dataset, e.g. weathernext_3), WN_MAX_GB.
 * Auth: Application Default Credentials (`gcloud auth application-default login`).
 * Tests pass a fake client, so nothing here touches BigQuery during tests.
 */

import { BigQuery } from '@google-cloud/bigquery';

export const SOURCE = 'Google DeepMind WeatherNext 3 (0.1°, ensemble percentiles)';
export const TERMS = 'experimental: WeatherNext real-time data is under experimental terms of use';

const TABLE_NAME = 'weathernext_3_0_0_0p1deg';
// The grid is 0.1° (~11 km). A gauge's nearest cell centre is within ~8 km of it.
const CELL_RADIUS_M = 8000;
// Forecast runs are looked for this far back. Keeps the "latest run" query small,
// since the table is partitioned on init_time.
const INIT_LOOKBACK_HOURS = 36;
export const MAX_HOURS = 240;
// The table stores precipitation in metres (ERA5 convention); we serve inches, like NOAA's english units.
const M_TO_IN = 39.3700787;
const GB = 1e9;
// A forecast run is cached this long before we look for a newer one.
const INIT_TTL_MS = 60 * 60 * 1000;

/** Raised when a query's estimate exceeds the cap. Nothing was billed. */
export class CostCapError extends Error {
  constructor(label, bytes, capBytes) {
    super(
      `WeatherNext ${label} query would scan ~${(bytes / GB).toFixed(1)} GB, over the ` +
      `${(capBytes / GB).toFixed(1)} GB cap (WN_MAX_GB). Not run, nothing billed.`
    );
    this.name = 'CostCapError';
    this.bytes = bytes;
    this.capBytes = capBytes;
  }
}

function config(env = process.env) {
  const { WN_PROJECT: project, WN_DATASET: dataset } = env;
  if (!project || !dataset) throw new Error('WeatherNext is not configured: set WN_PROJECT and WN_DATASET');
  const maxGb = Number(env.WN_MAX_GB ?? 0);
  if (!Number.isFinite(maxGb) || maxGb < 0) throw new Error('WN_MAX_GB must be a number of GB, 0 or more');
  return { project, table: `\`${project}.${dataset}.${TABLE_NAME}\``, capBytes: Math.floor(maxGb * GB) };
}

let defaultClient = null;
const clientFor = (project) => (defaultClient ??= new BigQuery({ projectId: project }));

const cache = { init: null, initAt: 0, forecasts: new Map() };
/** Forget cached runs and forecasts (for tests). */
export function clearCache() {
  cache.init = null;
  cache.initAt = 0;
  cache.forecasts.clear();
}

/** Free dry run: the bytes the query would scan. */
async function estimate(client, query, params) {
  const [job] = await client.createQueryJob({ query, params, dryRun: true, location: 'US' });
  return Number(job.metadata.statistics.totalBytesProcessed);
}

/**
 * Dry-run, check against the cap, then run with BigQuery's own billing cap.
 * With `dryRun`, returns { bytes } and runs nothing.
 */
async function guardedQuery(client, cfg, label, query, params, dryRun) {
  const bytes = await estimate(client, query, params);
  if (dryRun) return { bytes };
  if (bytes > cfg.capBytes) throw new CostCapError(label, bytes, cfg.capBytes);
  const [rows] = await client.query({
    query,
    params,
    location: 'US',
    maximumBytesBilled: String(cfg.capBytes),
  });
  return { bytes, rows };
}

const latestInitSql = (table) => `
  SELECT MAX(init_time) AS init
  FROM ${table}
  WHERE init_time >= TIMESTAMP_SUB(CURRENT_TIMESTAMP(), INTERVAL ${INIT_LOOKBACK_HOURS} HOUR)`;

// Nearest grid cell to each point, then that cell's hourly precipitation percentiles.
// Only `hours` and the three precipitation percentiles are read from `forecast`
// (each column costs about the same), plus `geography` to find the cell.
const precipSql = (table) => `
  WITH pts AS (
    SELECT id, ST_GEOGPOINT(@lngs[OFFSET(i)], @lats[OFFSET(i)]) AS pt
    FROM UNNEST(@ids) AS id WITH OFFSET i
  ),
  cells AS (
    SELECT p.id, t.geography, t.forecast
    FROM ${table} t
    JOIN pts p ON ST_DWITHIN(t.geography, p.pt, ${CELL_RADIUS_M})
    WHERE t.init_time = @init
    QUALIFY ROW_NUMBER() OVER (PARTITION BY p.id ORDER BY ST_DISTANCE(t.geography, p.pt)) = 1
  )
  SELECT
    c.id,
    ST_Y(c.geography) AS cell_lat,
    ST_X(c.geography) AS cell_lng,
    f.hours,
    f.total_precipitation_1hr_p10 AS p10,
    f.total_precipitation_1hr_p50 AS p50,
    f.total_precipitation_1hr_p90 AS p90
  FROM cells c, UNNEST(c.forecast) f
  WHERE f.hours BETWEEN 1 AND @hours
  ORDER BY c.id, f.hours`;

// BigQuery returns TIMESTAMPs as { value: ISO string }
const isoOf = (ts) => new Date(ts?.value ?? ts).toISOString();
const inches = (m) => (m === null || m === undefined ? null : Math.round(m * M_TO_IN * 1000) / 1000);

async function latestInit(client, cfg, dryRun) {
  if (!dryRun && cache.init && Date.now() - cache.initAt < INIT_TTL_MS) return { init: cache.init, bytes: 0 };
  const res = await guardedQuery(client, cfg, 'latest-run', latestInitSql(cfg.table), {}, dryRun);
  if (dryRun) return { init: null, bytes: res.bytes };
  const init = res.rows[0]?.init ? isoOf(res.rows[0].init) : null;
  if (!init) throw new Error(`no WeatherNext forecast run in the last ${INIT_LOOKBACK_HOURS} hours`);
  cache.init = init;
  cache.initAt = Date.now();
  return { init, bytes: res.bytes };
}

/**
 * Hourly precipitation forecast (inches, ensemble p10/p50/p90) at each point's
 * nearest grid cell, from the latest WeatherNext run.
 *
 * @param {Array<{id: string, lat: number, lng: number}>|{lat: number, lng: number}} points
 *   Gauges (or one point). All points share one query, so the cost doesn't grow with them.
 * @param {object} [opts]
 * @param {number} [opts.hours=24] Lead time, 1 to 240 hours.
 * @param {boolean} [opts.dryRun=false] Only estimate the cost (free); runs nothing.
 * @param {object} [opts.client] A BigQuery client (tests pass a fake).
 * @param {object} [opts.env] Config source, defaults to process.env.
 */
export async function fetchPrecipitation(points, { hours = 24, dryRun = false, client, env } = {}) {
  const list = (Array.isArray(points) ? points : [{ id: 'point', ...points }]).map((p, i) => ({
    id: String(p.id ?? i),
    lat: Number(p.lat),
    lng: Number(p.lng),
  }));
  if (list.length === 0) throw new Error('no points given');
  for (const p of list) {
    if (!(Math.abs(p.lat) <= 90 && Math.abs(p.lng) <= 180)) throw new Error(`invalid coordinates for ${p.id}`);
  }
  if (!Number.isInteger(hours) || hours < 1 || hours > MAX_HOURS) {
    throw new Error(`hours must be a whole number from 1 to ${MAX_HOURS}`);
  }

  const cfg = config(env);
  const bq = client ?? clientFor(cfg.project);

  const run = await latestInit(bq, cfg, dryRun);
  // A dry run needs some run time to plan against; any recent one gives the same estimate.
  const init = run.init ?? new Date(Date.now() - 24 * 3600 * 1000).toISOString().slice(0, 10) + 'T00:00:00Z';
  const params = {
    ids: list.map((p) => p.id),
    lats: list.map((p) => p.lat),
    lngs: list.map((p) => p.lng),
    init: new Date(init),
    hours,
  };

  const key = JSON.stringify([init, hours, list]);
  if (!dryRun && cache.forecasts.has(key)) return cache.forecasts.get(key);

  const res = await guardedQuery(bq, cfg, 'precipitation', precipSql(cfg.table), params, dryRun);
  if (dryRun) {
    return { dryRun: true, estimatedGb: { latestRun: run.bytes / GB, precipitation: res.bytes / GB }, capGb: cfg.capBytes / GB };
  }

  const initMs = Date.parse(init);
  const byId = new Map(list.map((p) => [p.id, { id: p.id, lat: p.lat, lng: p.lng, cell: null, forecast: [] }]));
  for (const r of res.rows) {
    const s = byId.get(r.id);
    if (!s) continue;
    s.cell ??= { lat: r.cell_lat, lng: r.cell_lng };
    s.forecast.push({
      t: new Date(initMs + r.hours * 3600 * 1000).toISOString(), // end of the hour the total covers
      hours: r.hours,
      p10: inches(r.p10),
      p50: inches(r.p50),
      p90: inches(r.p90),
    });
  }

  // Percentiles are per hour: summing hourly p90s is not the p90 of the total, so no totals are given.
  const result = {
    source: SOURCE,
    terms: TERMS,
    init,
    hours,
    units: 'in',
    points: [...byId.values()],
  };
  cache.forecasts.set(key, result);
  return result;
}
