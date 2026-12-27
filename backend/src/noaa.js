/**
 * NOAA Water Level Data API Integration
 *
 * Fetches historical water level readings from NOAA's CO-OPS Data API at one of
 * three resolutions, paging past NOAA's per-request limits.
 * Tests mock the global `fetch`, so nothing here calls NOAA during tests.
 */

import { runNoaaRequest, takePeakSlot } from './peakQueue.js';
import { STATIONS, datumFor } from './stations.js';

const NOAA_API_URL = 'https://api.tidesandcurrents.noaa.gov/api/prod/datagetter';

export const UNITS = 'english';
const DAY_MS = 24 * 60 * 60 * 1000;
const NOAA_TIMEOUT_MS = 60_000; // per request
// Observed products say "No data was found"; predictions say "No Predictions data was found"
const NO_DATA = /no (predictions )?data was found/i;

/**
 * The resolutions the API serves. `chunkDays` is NOAA's per-request limit (end
 * date inclusive); `maxDays` is our cap on one API call, chosen so a response
 * stays around 90k readings per station at most.
 *
 * - 1min:   observed 1-minute data. Always preliminary: NOAA never verifies it.
 *           Starts around 2008. NOAA serves at most 4 days per request.
 * - 6min:   observed 6-minute data. Preliminary within days, verified later.
 * - hourly: verified hourly heights. Lags real time by roughly a month.
 * - daily:  verified daily max and min. NOAA computes these from 6-minute data
 *           (keeps the true storm peak, mid-1990s onward) or from hourly data (goes
 *           back much further). Both are fetched and the 6-minute value wins for any
 *           day that has one. Lags real time by one to two months.
 */
export const RESOLUTIONS = {
  '1min': { product: 'one_minute_water_level', chunkDays: 4, maxDays: 31 },
  '6min': { product: 'water_level', chunkDays: 31, maxDays: 366 },
  hourly: { product: 'hourly_height', chunkDays: 365, maxDays: 3660 },
   daily: { product: 'daily_max_min', chunkDays: 3650, maxDays: Infinity },
};

// Ranges `auto` serves at each resolution before stepping down to the next.
// `auto` never picks 1min: it doesn't exist before ~2008 and is never verified,
// so it's opt-in (resolution=1min) and used by fetchLatest.
const AUTO_6MIN_MAX_DAYS = 92;
const AUTO_HOURLY_MAX_DAYS = 1100;

// Kept for callers that only deal in 6-minute data.
export const CHUNK_DAYS = RESOLUTIONS['6min'].chunkDays;
export const MAX_RANGE_DAYS = RESOLUTIONS['6min'].maxDays;

// Range bounds are a date ("2012-10-29") or a date and UTC time ("2012-10-29T14:30").
// A date-only start means 00:00 and a date-only end means the whole day (23:59).
const DATE_TIME = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2})?$/;
const datePart = (d) => d.slice(0, 10);
const timePart = (d) => (d.length > 10 ? d.slice(11, 16) : null);
// "2012-10-29" -> "20121029"; "2012-10-29T14:30" -> "20121029 14:30" (NOAA's format)
const toNoaaDate = (d) => d.replace('T', ' ').replaceAll('-', '');
const toIsoDate = (date) => date.toISOString().slice(0, 10);
const parseIsoDate = (d) => new Date(`${datePart(d)}T00:00:00Z`);

/** `start=earliest` asks for each station's full record instead of a fixed start date. */
export const EARLIEST = 'earliest';

// NOAA's `established` date is close to where a station's data begins, but not
// exact: Prudhoe Bay (9497645) has readings from 1988, two years before its listed
// 1990. So "earliest" starts looking this long before `established`; the empty
// stretch costs one or two cheap "no data" requests and is skipped.
const ESTABLISHED_MARGIN_YEARS = 10;
// For a station without an `established` date: older than any NOAA record (1853)
const FALLBACK_EARLIEST = '1850-01-01';

/**
 * The date to start searching from when a station's full record is requested.
 *
 * @param {string|null} established - YYYY-MM-DD from data/stations.json
 * @returns {string} YYYY-MM-DD
 */
export function probeStartFor(established) {
  if (!established) return FALLBACK_EARLIEST;
  const date = parseIsoDate(established);
  date.setUTCFullYear(date.getUTCFullYear() - ESTABLISHED_MARGIN_YEARS);
  return toIsoDate(date);
}

/** Inclusive number of calendar days in a range (times are ignored). */
export function countDays(startDate, endDate) {
  return (parseIsoDate(endDate) - parseIsoDate(startDate)) / DAY_MS + 1;
}

/**
 * Resolve a requested resolution (`auto` or a key of RESOLUTIONS) for a range.
 * Short ranges get full 6-minute detail; long ones step down so responses stay small.
 *
 * @returns {string|null} - A RESOLUTIONS key, or null if the request is not recognised
 */
export function pickResolution(startDate, endDate, requested = 'auto') {
  if (requested !== 'auto') return Object.hasOwn(RESOLUTIONS, requested) ? requested : null;
  const days = countDays(startDate, endDate);
  if (days <= AUTO_6MIN_MAX_DAYS) return '6min';
  if (days <= AUTO_HOURLY_MAX_DAYS) return 'hourly';
  return 'daily';
}

/**
 * Split an inclusive YYYY-MM-DD range into consecutive, non-overlapping chunks
 * of at most `chunkDays` calendar days.
 *
 * @returns {Array<[string, string]>} - [start, end] pairs, both inclusive
 */
export function splitDateRange(startDate, endDate, chunkDays = CHUNK_DAYS) {
  const chunks = [];
  const last = parseIsoDate(endDate); // parseIsoDate drops any time; fetchReadings puts the times back on
  for (let cur = parseIsoDate(startDate); cur <= last; cur = new Date(cur.getTime() + chunkDays * DAY_MS)) {
    const chunkEnd = new Date(Math.min(cur.getTime() + (chunkDays - 1) * DAY_MS, last.getTime()));
    chunks.push([toIsoDate(cur), toIsoDate(chunkEnd)]);
  }
  return chunks;
}

/**
 * Make one NOAA datagetter request and return its rows (`data`, or `predictions`
 * for that product). `params` holds the
 * request-specific fields (product, and begin_date/end_date or date); the station,
 * datum (already resolved by datumFor in stations.js), units, time zone and format
 * are always added here.
 * Returns null when NOAA reports no data (gauge outage, before the station existed,
 * not yet verified); throws on any other NOAA error.
 */
// The data API spells some datums differently from the metadata API we take
// station datums from: metadata says NAVD88, datagetter only accepts NAVD.
const NOAA_DATUM_PARAM = { NAVD88: 'NAVD' };

async function callNoaa(stationId, datum, params, signal = AbortSignal.timeout(NOAA_TIMEOUT_MS)) {
  const query = new URLSearchParams({
    station: stationId,
    ...params,
    datum: NOAA_DATUM_PARAM[datum] ?? datum,
    time_zone: 'gmt',
    units: UNITS,
    format: 'json',
    application: 'rhodex-water-level-api',
  });

  const response = await fetch(`${NOAA_API_URL}?${query.toString()}`, {
    signal, // without a time limit, a hung request would stall the poller for minutes
  });

  // NOAA can return an error as a non-2xx status or as a 200 with an `error` field.
  // The body may not be JSON at all (e.g. an HTML gateway page), so never let parsing throw.
  const data = await response.json().catch(() => null);
  const message = data?.error?.message?.trim();
  if (response.ok && message && NO_DATA.test(message)) return null;
  if (!response.ok || data?.error) {
    throw new Error(`NOAA API error: ${message || response.statusText}`);
  }
  // Observed products return their rows under `data`; the predictions product under `predictions`
  const rows = data?.data ?? data?.predictions;
  if (rows == null || typeof rows !== 'object') {
    throw new Error('Invalid NOAA response: missing data field');
  }
  return rows;
}

/** One date-range chunk of a product (see RESOLUTIONS). */
async function fetchChunk(stationId, datum, startDate, endDate, config, extra = {}, signal) {
  return callNoaa(stationId, datum, {
    product: config.product,
    ...extra,
    begin_date: toNoaaDate(startDate),
    end_date: toNoaaDate(endDate),
  }, signal);
}

/**
 * Fetch historical water level readings from NOAA for a station, paging past
 * NOAA's per-request limits. Chunks are fetched sequentially to stay polite to
 * NOAA. Any hard NOAA error fails the whole range. A chunk NOAA reports as "no
 * data" (a gauge outage, or before the station existed) is skipped, so the
 * readings can have holes: callers report them with findGaps, so missing data is
 * never silent.
 *
 * @param {string|number} stationId - The NOAA tide gauge ID
 * @param {string} startDate - YYYY-MM-DD, or YYYY-MM-DDTHH:mm (UTC) to start at a time (inclusive)
 * @param {string} endDate - YYYY-MM-DD (through end of day UTC), or YYYY-MM-DDTHH:mm (inclusive)
 * @param {string} [resolution='6min'] - A key of RESOLUTIONS
 * @param {string} [requestedDatum] - 'MSL' or 'NAVD88'; defaults to the station's datum
 * @returns {Promise<Array>} - Parsed readings, oldest first. Rejects with `code:
 *   'NO_DATA'` when NOAA answered for the whole range and had nothing (an outage).
 */
// Quality flag for rows that don't carry their own `q`. 6-minute rows always do.
const QUALITY_DEFAULTS = {
  '1min': 'p', // one_minute_water_level is never verified
  '6min': null,
  hourly: 'v', // hourly_height and daily_max_min are verified-only products
  daily: 'v',
};

export async function fetchReadings(stationId, startDate, endDate, resolution = '6min', requestedDatum) {
  const config = RESOLUTIONS[resolution];
  if (!config) throw new Error(`Unknown resolution: ${resolution}`);
  const datum = datumFor(stationId, requestedDatum);

  const meta = {
    station: String(stationId),
    datum,
    units: UNITS,
    defaultQuality: QUALITY_DEFAULTS[resolution],
  };
  const readings = [];
  for (const [chunkStart, chunkEnd] of chunkRange(startDate, endDate, config.chunkDays, { wholeDays: resolution === 'daily' })) {
    if (resolution === 'daily') {
      readings.push(...(await fetchDailyChunk(stationId, chunkStart, chunkEnd, config, meta)));
      continue;
    }
    const data = await fetchChunk(stationId, datum, chunkStart, chunkEnd, config);
    if (data !== null) readings.push(...parseReadings(data, meta));
  }
  if (readings.length === 0) {
    const err = new Error(`NOAA API error: No data was found for station ${stationId} between ${startDate} and ${endDate}`);
    throw Object.assign(err, { code: 'NO_DATA' });
  }
  return readings;
}

/**
 * The NOAA requests a range needs: whole-day chunks, with the requested times put
 * back on the first and last. Daily data has one value per day, so it uses `wholeDays`.
 */
function chunkRange(startDate, endDate, chunkDays, { wholeDays = false } = {}) {
  const chunks = splitDateRange(startDate, endDate, chunkDays);
  if (!wholeDays) {
    if (timePart(startDate)) chunks[0][0] = startDate;
    if (timePart(endDate)) chunks.at(-1)[1] = endDate;
  }
  return chunks;
}

/** Like Promise.all(items.map(fn)), with at most `limit` running at once. Stops starting new ones after a failure. */
async function mapWithLimit(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  let failed = false;
  const worker = async () => {
    while (next < items.length && !failed) {
      const i = next++;
      try {
        results[i] = await fn(items[i]);
      } catch (err) {
        failed = true;
        throw err;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

/** The longest range fetchPeak covers: a 5-year bond. */
export const PEAK_MAX_DAYS = 1830;
// Requests at once for one peak: enough for 3 years to finish within the deals repo monitor's 10 s timeout
const PEAK_CONCURRENCY = 6;
// Whole lookup. 5 years took 6 s; past this NOAA is stuck, and the monitor gave up at 10 s
const PEAK_DEADLINE_MS = 30_000;

/**
 * The highest 6-minute reading over a range, which is what a bond settles on.
 * NOAA having nothing for the whole range (an outage) gives `peak: null`. Any
 * failed request rejects instead: a peak from part of the data could be too low.
 * Each chunk is cut down to its peak and gaps as it arrives, since 5 years is
 * about 440k readings.
 *
 * Rejects with `code` 'BUSY' or 'CALLER_BUSY' when there is no slot (see peakQueue.js),
 * or 'TIMEOUT' after PEAK_DEADLINE_MS. However it ends, no NOAA request is left running.
 *
 * @param {{ caller?: Object, signal?: AbortSignal }} [options] - `caller` as for
 *   takePeakSlot; aborting `signal` stops the lookup
 * @returns {Promise<{ peak: Object|null, coverage: Object }>} `peak` is a reading (the
 *   earliest, if several tie); see findGaps for `coverage`
 */
export async function fetchPeak(stationId, startDate, endDate, requestedDatum, { caller = {}, signal } = {}) {
  const datum = datumFor(stationId, requestedDatum);
  signal?.throwIfAborted();
  const releaseSlot = takePeakSlot(caller);
  const stop = new AbortController();
  const onCallerAbort = () => stop.abort(signal.reason);
  signal?.addEventListener('abort', onCallerAbort);
  const deadline = setTimeout(() => {
    stop.abort(Object.assign(new Error(`the peak took longer than ${PEAK_DEADLINE_MS / 1000} seconds to load from NOAA`), { code: 'TIMEOUT' }));
  }, PEAK_DEADLINE_MS);

  const fetchPart = async ([from, to]) => {
    const data = await fetchChunk(stationId, datum, from, to, RESOLUTIONS['6min'], {}, stop.signal);
    const readings = data === null ? [] : parseReadings(data, { station: String(stationId), datum, units: UNITS });
    return { peak: highest(readings), coverage: findGaps(readings, from, to, '6min') };
  };
  try {
    const parts = await mapWithLimit(chunkRange(startDate, endDate, RESOLUTIONS['6min'].chunkDays), PEAK_CONCURRENCY, (chunk) =>
      runNoaaRequest(() => fetchPart(chunk), { monitor: caller.monitor, signal: stop.signal })
    );
    return { peak: highest(parts.map((p) => p.peak).filter(Boolean)), coverage: joinCoverage(parts.map((p) => p.coverage), STEP_MS['6min']) };
  } catch (err) {
    throw stop.signal.aborted ? stop.signal.reason : err; // an aborted fetch can surface as another error
  } finally {
    clearTimeout(deadline);
    signal?.removeEventListener('abort', onCallerAbort);
    stop.abort(); // after a failure, the other requests are still running
    releaseSlot();
  }
}

function highest(readings) {
  let top = null;
  for (const r of readings) if (r.v !== null && (top === null || r.v > top.v)) top = r;
  return top;
}

/** Combine findGaps results for back-to-back ranges, joining a gap that runs across a boundary. */
function joinCoverage(parts, step) {
  const total = { expected: 0, missing: 0, gaps: [] };
  for (const { expected, missing, gaps } of parts) {
    total.expected += expected;
    total.missing += missing;
    for (const gap of gaps) {
      const last = total.gaps.at(-1);
      if (last && Date.parse(gap.start) - Date.parse(last.end) === step) {
        last.end = gap.end;
        last.missing += gap.missing;
      } else {
        total.gaps.push({ ...gap });
      }
    }
  }
  return total;
}

// Spacing of readings at each resolution (daily is handled by date)
const STEP_MS = { '1min': 60_000, '6min': 360_000, hourly: 3_600_000 };

/**
 * Where a station's readings are missing over the requested range: timestamps
 * NOAA returned nothing for (an empty chunk, a dropped row) and rows with a null
 * value. A trigger check over data with gaps can't say a level was "never
 * reached", only that it wasn't reached in the data available.
 *
 * The expected readings run from the start (or the first reading, for
 * start=earliest) to the end, but never past now. Daily data is counted by UTC date.
 *
 * @param {Array} readings - From fetchReadings, oldest first
 * @param {string} startDate - As passed to fetchReadings
 * @param {string} endDate - As passed to fetchReadings
 * @param {string} resolution - A key of RESOLUTIONS
 * @param {{ fromFirstReading?: boolean, now?: number }} [options]
 * @returns {{ expected: number, missing: number, gaps: Array<{ start: string, end: string, missing: number }> }}
 *   Each gap's `start` and `end` are the first and last missing timestamps (inclusive).
 */
export function findGaps(readings, startDate, endDate, resolution, { fromFirstReading = false, now = Date.now() } = {}) {
  const daily = resolution === 'daily';
  const step = daily ? DAY_MS : STEP_MS[resolution];
  if (!step) throw new Error(`Unknown resolution: ${resolution}`);
  const present = new Set(
    readings.filter((r) => r.v !== null).map((r) => (daily ? r.t.slice(0, 10) : Date.parse(r.t)))
  );

  let startMs = Date.parse(`${datePart(startDate)}T${(!daily && timePart(startDate)) || '00:00'}:00Z`);
  if (fromFirstReading && readings.length) startMs = Math.max(startMs, Date.parse(readings[0].t));
  let endMs = Date.parse(`${datePart(endDate)}T${(!daily && timePart(endDate)) || '23:59'}:00Z`);
  endMs = Math.min(endMs, now);
  if (daily) {
    startMs = parseIsoDate(new Date(startMs).toISOString()).getTime();
    endMs = parseIsoDate(new Date(endMs).toISOString()).getTime();
  }

  const gaps = [];
  let expected = 0;
  let missing = 0;
  let open = null;
  for (let t = Math.ceil(startMs / step) * step; t <= endMs; t += step) {
    expected++;
    const key = daily ? toIsoDate(new Date(t)) : t;
    if (present.has(key)) {
      open = null;
      continue;
    }
    missing++;
    const iso = daily ? key : new Date(t).toISOString();
    if (open) {
      open.end = iso;
      open.missing++;
    } else {
      open = { start: iso, end: iso, missing: 1 };
      gaps.push(open);
    }
  }
  return { expected, missing, gaps };
}

/**
 * The station's most recent 1-minute reading (one_minute_water_level with
 * `date=latest`). 1-minute data is never verified, so it is always preliminary
 * (q: 'p') and has no sigma or flags (s and f are null).
 * Resolves to null when the gauge has reported nothing recently (outage or
 * decommissioned station); throws on any other NOAA error.
 *
 * @param {string|number} stationId - The NOAA tide gauge ID
 * @param {string} [requestedDatum] - 'MSL' or 'NAVD88'; defaults to the station's datum
 * @returns {Promise<Object|null>} - One reading in the same shape as fetchReadings
 */
/** The resolution fetchLatest reads; routes report it as the response's `resolution`. */
export const LATEST_RESOLUTION = '1min';

export async function fetchLatest(stationId, requestedDatum) {
  const datum = datumFor(stationId, requestedDatum);
  const latestData = await callNoaa(stationId, datum, { product: RESOLUTIONS[LATEST_RESOLUTION].product, date: 'latest' });
  if (latestData === null) return null;
  const [reading] = parseReadings(latestData, {
    station: String(stationId),
    datum,
    units: UNITS,
    defaultQuality: QUALITY_DEFAULTS[LATEST_RESOLUTION],
  });
  return reading ?? null;
}

/**
 * Tide prediction intervals (NOAA's `predictions` product). Predictions are the
 * astronomical tide only: no storm surge, wind, pressure or river flow, so they
 * show what the tide alone would do and can differ from observed water levels by
 * feet in a storm.
 *
 * NOAA serves up to 3655 days per request at any interval. `chunkDays` keeps each
 * request a manageable size; `maxDays` caps one API call at roughly 90k values per
 * station, like RESOLUTIONS. Harmonic stations support every interval; subordinate
 * stations only `hilo` (see predictionsError).
 */
export const PREDICTION_INTERVALS = {
  '1min': { interval: '1', chunkDays: 31, maxDays: 31 },
  '5min': { interval: '5', chunkDays: 92, maxDays: 310 },
  '6min': { interval: '6', chunkDays: 92, maxDays: 366 },
  '10min': { interval: '10', chunkDays: 365, maxDays: 620 },
  '15min': { interval: '15', chunkDays: 365, maxDays: 930 },
  '30min': { interval: '30', chunkDays: 365, maxDays: 1860 },
  hourly: { interval: 'h', chunkDays: 3650, maxDays: 3660 },
  hilo: { interval: 'hilo', chunkDays: 3650, maxDays: 3660 }, // each high and low tide, about 4 a day
};

/**
 * Why `station` can't give predictions at `interval`, or null if it can.
 *
 * @param {Object} station - An entry of STATIONS (with `predictions`)
 * @param {string} interval - A key of PREDICTION_INTERVALS
 */
export function predictionsError(station, interval) {
  if (!station.predictions) return `station ${station.id} has no tide predictions`;
  if (station.predictions === 'subordinate' && interval !== 'hilo') {
    return `station ${station.id} is a subordinate prediction station; only interval=hilo is available`;
  }
  return null;
}

/**
 * Fetch tide predictions for a station, chunked like fetchReadings. Dates may be
 * in the past or the future.
 *
 * @param {string|number} stationId - The NOAA tide gauge ID
 * @param {string} startDate - YYYY-MM-DD, or YYYY-MM-DDTHH:mm (UTC) (inclusive)
 * @param {string} endDate - YYYY-MM-DD (through end of day UTC), or YYYY-MM-DDTHH:mm (inclusive)
 * @param {string} [interval='6min'] - A key of PREDICTION_INTERVALS
 * @param {string} [requestedDatum] - 'MSL' or 'NAVD88'; defaults to the station's datum
 * @returns {Promise<Array>} - { station, datum, units, t, v } oldest first; hilo
 *   predictions also carry `type`: 'high' or 'low'
 */
export async function fetchPredictions(stationId, startDate, endDate, interval = '6min', requestedDatum) {
  const config = PREDICTION_INTERVALS[interval];
  if (!config) throw new Error(`Unknown prediction interval: ${interval}`);
  const datum = datumFor(stationId, requestedDatum); // throws for a station we don't serve
  const problem = predictionsError(STATIONS[String(stationId)], interval);
  if (problem) throw new Error(problem);

  const meta = { station: String(stationId), datum, units: UNITS };
  const predictions = [];
  for (const [chunkStart, chunkEnd] of chunkRange(startDate, endDate, config.chunkDays)) {
    const rows = await callNoaa(stationId, datum, {
      product: 'predictions',
      interval: config.interval,
      begin_date: toNoaaDate(chunkStart),
      end_date: toNoaaDate(chunkEnd),
    });
    if (rows !== null) predictions.push(...parsePredictions(rows, meta));
  }
  if (predictions.length === 0) {
    throw new Error(`NOAA API error: No predictions were found for station ${stationId} between ${startDate} and ${endDate}`);
  }
  return predictions;
}

const HILO_TYPES = { H: 'high', L: 'low' };

/** Parse NOAA prediction rows ({ t, v } plus `type` H/L for hilo). */
export function parsePredictions(rawData, meta = {}) {
  if (!Array.isArray(rawData)) throw new Error('Invalid NOAA response: non-array predictions field');
  return rawData.map((row) => ({
    station: meta.station ?? null,
    datum: meta.datum ?? null,
    units: meta.units ?? null,
    t: parseTimestamp(row.t),
    v: parseValue(row.v),
    ...(row.type && { type: HILO_TYPES[row.type] ?? row.type }),
  }));
}

/**
 * Daily max/min for one chunk: 6-minute-based where NOAA has it, hourly-based to
 * fill the days before 6-minute recording began (or any day it is missing).
 */
async function fetchDailyChunk(stationId, startDate, endDate, config, meta) {
  const fromSixMin = await fetchChunk(stationId, meta.datum, startDate, endDate, config, { interval: '6' });
  const fromHourly = await fetchChunk(stationId, meta.datum, startDate, endDate, config);

  const byDate = new Map();
  for (const r of fromHourly ? parseDailyMaxMin(fromHourly, meta) : []) byDate.set(r.t.slice(0, 10), r);
  for (const r of fromSixMin ? parseDailyMaxMin(fromSixMin, meta) : []) byDate.set(r.t.slice(0, 10), r);
  return [...byDate.values()].sort((a, b) => (a.t < b.t ? -1 : 1));
}

/**
 * Parse raw NOAA 6-minute or hourly rows into structured readings.
 *
 * @param {Array} rawData - Raw NOAA `data` array
 * @param {Object} meta - Station, datum and units to stamp onto each reading
 * @returns {Array} - Parsed reading objects
 */
export function parseReadings(rawData, meta = {}) {
  if (!Array.isArray(rawData)) throw new Error('Invalid NOAA response: non-array data field');
  return rawData.map((row) => parseSingleReading(row, meta));
}

function parseSingleReading(row, meta) {
  return {
    station: meta.station ?? null,
    datum: meta.datum ?? null,
    units: meta.units ?? null,
    t: parseTimestamp(row.t),
    v: parseValue(row.v),
    s: parseValue(row.s), // standard deviation of the 1-second samples
    f: row.f ?? null,
    // 6-minute rows carry their own flag; hourly_height has none because it is a verified-only product
    q: row.q || (meta.defaultQuality ?? null),
  };
}

/**
 * Parse NOAA's daily_max_min response into one reading per day. NOAA returns
 * the maxima and minima as separate arrays (possibly split across several objects);
 * they are joined by date. `t`/`v` are the day's maximum, which is what a surge
 * trigger cares about. The minimum rides along as `tMin`/`vMin`.
 */
export function parseDailyMaxMin(rawData, meta = {}) {
  const blocks = Array.isArray(rawData) ? rawData : [rawData];
  const merged = Object.assign({}, ...blocks);
  const maxRows = merged.dailyMax6Min ?? merged.dailyMaxHourly;
  const minRows = merged.dailyMin6Min ?? merged.dailyMinHourly ?? [];
  if (!Array.isArray(maxRows)) throw new Error('Invalid NOAA response: missing daily maxima');

  const source = merged.dailyMax6Min ? '6min' : 'hourly';
  const pick = (row, field) => row[`${field}6Min`] ?? row[`${field}Hourly`];
  const minByDate = new Map(minRows.map((row) => [pick(row, 'date'), row]));

  return maxRows.map((row) => {
    const date = pick(row, 'date');
    const min = minByDate.get(date);
    return {
      station: meta.station ?? null,
      datum: meta.datum ?? null,
      units: meta.units ?? null,
      t: parseTimestamp(`${date} ${pick(row, 'time')}`),
      v: parseValue(pick(row, 'value')),
      tMin: min ? parseTimestamp(`${date} ${pick(min, 'time')}`) : null,
      vMin: min ? parseValue(pick(min, 'value')) : null,
      complete: parseValue(pick(row, 'pcComplete')), // % of the day's data NOAA had
      f: pick(row, 'flag') ?? null,
      q: 'v', // daily_max_min is a verified-only product
      source, // which NOAA data the max/min were computed from
    };
  });
}

function parseTimestamp(ts) {
  // "2012-10-29 23:00" -> "2012-10-29T23:00:00.000Z" (explicit UTC)
  return new Date(ts.replace(' ', 'T') + ':00Z').toISOString();
}

/**
 * Parse a NOAA value to a number, or null if empty or non-numeric.
 */
function parseValue(val) {
  const num = Number.parseFloat(val);
  return Number.isFinite(num) ? num : null;
}

/**
 * Explain why a date range is invalid, or return null if it is valid.
 * Bounds are inclusive YYYY-MM-DD or YYYY-MM-DDTHH:mm, in UTC.
 *
 * @param {string} from - Start date
 * @param {string} to - End date
 * @param {string} [resolution='6min'] - A key of RESOLUTIONS; sets the maximum span
 * @returns {string|null}
 */
export function getDateRangeError(from, to, resolution = '6min') {
  return getObservedRangeError(from, to) ?? getSpanError(from, to, RESOLUTIONS[resolution].maxDays, `at ${resolution} resolution`);
}

/** The checks for observed data at any length: a well-formed range, not in the future. */
export function getObservedRangeError(from, to) {
  const formatError = getDateFormatError(from, to);
  if (formatError) return formatError;

  const now = Date.now();
  // The end may be later today (NOAA returns what exists so far), but not a future day
  const startAt = Date.parse(`${datePart(from)}T${timePart(from) ?? '00:00'}:00Z`);
  if (startAt > now || parseIsoDate(to).getTime() > now) return 'dates cannot be in the future';
  return null;
}

/** Why a well-formed range is too long, or null. `context` completes "the maximum ... is". */
export function getSpanError(from, to, maxDays, context) {
  const days = countDays(from, to);
  return days > maxDays ? `range is ${days} days; the maximum ${context} is ${maxDays}` : null;
}

/**
 * The checks every range shares, observed or predicted: both bounds present,
 * well-formed, real dates and times, and in order. Future dates are allowed here.
 *
 * @returns {string|null} - What's wrong, or null if the range is well-formed
 */
export function getDateFormatError(from, to) {
  if (!from || !to) return 'start and end are required';
  if (!DATE_TIME.test(from) || !DATE_TIME.test(to)) return 'dates must be YYYY-MM-DD, YYYY-MM-DDTHH:mm or a full UTC timestamp like 2012-10-29T14:30:00Z';

  for (const d of [from, to]) {
    const date = parseIsoDate(d);
    // Catches impossible dates like 2012-13-45 and rollovers like 2012-02-30
    if (Number.isNaN(date.getTime()) || toIsoDate(date) !== datePart(d)) return `invalid date: ${d}`;
    const time = timePart(d);
    if (time && (Number(time.slice(0, 2)) > 23 || Number(time.slice(3)) > 59)) return `invalid time: ${d}`;
  }

  // Compare instants: a date-only start is 00:00, a date-only end is 23:59
  const startAt = Date.parse(`${datePart(from)}T${timePart(from) ?? '00:00'}:00Z`);
  const endAt = Date.parse(`${datePart(to)}T${timePart(to) ?? '23:59'}:00Z`);
  if (startAt > endAt) return 'start must be on or before end';
  return null;
}

/**
 * @returns {boolean} - True if the range is valid (see getDateRangeError)
 */
export function validateDateRange(from, to, resolution = '6min') {
  return getDateRangeError(from, to, resolution) === null;
}
