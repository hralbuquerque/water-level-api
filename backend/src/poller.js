/**
 * Polls NOAA for new readings and records them in a store (see readingStore.js).
 *
 * Each poll fetches a window, not just the newest reading: gauges transmit in
 * batches of about 6 minutes, so reading only the latest would miss the peaks in
 * between. The window reaches back to the last stored reading, so time the
 * poller or a gauge was offline is backfilled.
 */

import { fetchReadings } from './noaa.js';
import { datumFor } from './stations.js';

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;

// 6min can later be verified; 1min is fresher but always preliminary
export const POLL_RESOLUTIONS = ['1min', '6min'];
// Always re-read this much, to catch late rows and quick corrections
const LOOKBACK_MS = 3 * 60 * MINUTE_MS;
// How far back one poll can reach (1min is capped by RESOLUTIONS in noaa.js)
const MAX_BACKFILL_MS = { '1min': 30 * DAY_MS, '6min': 60 * DAY_MS };
// Once a day, re-read the stored 6-minute readings from the whole backfill window:
// NOAA verifies them weeks after we first see them.
const RECHECK_MS = DAY_MS;
// Normal lag is 5-10 minutes, so past this a gauge is probably offline
export const STALE_MS = 20 * MINUTE_MS;

const isNoData = (err) => /no data was found/i.test(err.message);
const changed = (a, b) => ['v', 's', 'f', 'q'].some((k) => a[k] !== b[k]);
const toMinute = (ms) => new Date(ms).toISOString().slice(0, 16);

/**
 * @param {Object} options
 * @param {string[]} options.stations - NOAA station IDs
 * @param {Object} options.store - See readingStore.js
 * @param {string} [options.datum] - 'MSL' or 'NAVD88'; defaults to each station's own
 * @param {number} [options.intervalMs] - Wait between the end of one poll and the start of the next
 * @param {(results: Array) => void} [options.onPoll] - Called with each poll's results
 */
export function createPoller({ stations, store, datum, intervalMs = MINUTE_MS, onPoll = () => {} }) {
  // Resolved up front so an unknown station or datum fails at startup
  const allSeries = stations.flatMap((id) =>
    POLL_RESOLUTIONS.map((resolution) => ({ station: String(id), datum: datumFor(id, datum), resolution }))
  );
  const recheckedAt = new Map(); // series -> when its stored readings were last re-read

  async function pollSeries(series) {
    const now = Date.now();
    const { station, resolution } = series;
    const oldest = now - MAX_BACKFILL_MS[resolution];

    const last = await store.lastTime(series);
    let from = Math.min(now - LOOKBACK_MS, last ? Date.parse(last) : Infinity);
    const unfilledFrom = from < oldest ? last : null;
    from = Math.max(from, oldest);

    const recheck = resolution === '6min' && now - (recheckedAt.get(series) ?? -Infinity) >= RECHECK_MS;
    if (recheck) {
      const [first] = await store.currentSince(series, new Date(oldest).toISOString());
      if (first) from = Math.min(from, Date.parse(first.t));
    }

    const readings = await fetchReadings(station, toMinute(from), toMinute(now), resolution, series.datum).catch((err) => {
      if (isNoData(err)) return []; // gauge outage: reported as stale below
      throw err;
    });
    const observedAt = new Date().toISOString();

    const known = new Map((await store.currentSince(series, `${toMinute(from)}:00.000Z`)).map((r) => [r.t, r]));
    const rows = readings
      .filter((r) => !known.has(r.t) || changed(known.get(r.t), r))
      .map((r) => ({ ...r, resolution, observedAt }));
    await store.append(rows);
    if (recheck) recheckedAt.set(series, now);

    const revised = rows.filter((r) => known.has(r.t)).length;
    const latest = readings.findLast((r) => r.v !== null) ?? null;
    return {
      ...series,
      added: rows.length - revised,
      revised,
      latest, // newest reading with a value, or null
      stale: !latest || now - Date.parse(latest.t) > STALE_MS,
      // Set when the poller was off longer than it can backfill: readings between
      // this time and the start of the window are not in the store
      ...(unfilledFrom && { unfilledFrom }),
    };
  }

  /** Poll every gauge once. A failure is reported as `error` and doesn't affect the others. */
  async function pollOnce() {
    const settled = await Promise.allSettled(allSeries.map(pollSeries));
    return settled.map((o, i) => (o.status === 'fulfilled' ? o.value : { ...allSeries[i], error: o.reason.message }));
  }

  let stopped = true;
  let timer = null;
  let current = Promise.resolve();

  // The next poll is scheduled only when this one ends, so polls never overlap
  async function run() {
    onPoll(await pollOnce());
    if (!stopped) timer = setTimeout(() => (current = run()), intervalMs);
  }

  return {
    pollOnce,
    start() {
      if (!stopped) return;
      stopped = false;
      current = run();
    },
    /** Stop polling; resolves once a poll in progress has finished saving. */
    async stop() {
      stopped = true;
      clearTimeout(timer);
      await current;
    },
  };
}
