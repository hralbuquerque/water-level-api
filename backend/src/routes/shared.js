// Helpers shared by more than one route module.
import { STATIONS, getDatumError, missingDatumError, unsupportedStationError } from '../stations.js';

/**
 * Response fields every readings endpoint includes. Every reading also carries
 * datum/units, but these make the basis explicit at the top level; retrievedAt
 * records when NOAA's preliminary/verified flags were observed, which matters
 * for settlement.
 */
export const meta = (resolution, datum) => ({
  resolution,
  datum, // the station's datum; for a location, the one its gauges share (null if they differ)
  units: 'english',
  timeZone: 'GMT',
  retrievedAt: new Date().toISOString(),
});

/**
 * Read the optional `?datum=` (MSL or NAVD88). Without it each station uses its
 * default (MSL where it has one). `datumOf(station)` is the datum a station's
 * readings will be on; `shared` is the one all the stations use, or null.
 *
 * @returns {{ error: string } | { requested?: string, datumOf: Function, shared: string|null }}
 */
export function parseDatumQuery(query, stations) {
  const requested = query.datum;
  const error = getDatumError(requested);
  if (error) return { error };
  const datumOf = (s) => requested ?? s.datum;
  const all = stations.map(datumOf);
  return { requested, datumOf, shared: all.every((d) => d === all[0]) ? all[0] ?? null : null };
}

/**
 * The station and datum a /stations/:id route is asked for. (Location routes use
 * parseDatumQuery instead: there, a gauge without the datum gets its own `error`.)
 *
 * @returns {{ status: number, error: string } | { station: Object, datum: Object }}
 *   `datum` is parseDatumQuery's result
 */
export function parseStationRequest(req) {
  const station = STATIONS[req.params.id];
  if (!station) return { status: 404, error: unsupportedStationError(req.params.id) };
  const datum = parseDatumQuery(req.query, [station]);
  if (datum.error) return { status: 400, error: datum.error };
  if (!station.datums.includes(datum.shared)) return { status: 400, error: missingDatumError(station, datum.shared) };
  return { station, datum };
}

const TIMESTAMP = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2})(?::([0-5]\d(?:\.\d+)?))?(?:Z|[+ ]00:00)?$/; // an unescaped "+" arrives as a space

/**
 * `start` and `end` with full UTC timestamps (seconds, `Z` or `+00:00`) cut to the
 * minutes NOAA works in. A start rounds up and an end rounds down, so the range
 * never takes in a reading from outside the one asked for. Anything else is left
 * as it is, for getDateFormatError to accept or reject.
 */
export function parseBounds({ start, end }) {
  const toMinute = (value, roundUp) => {
    const [, minute, seconds] = TIMESTAMP.exec(value) ?? [];
    if (!minute) return value;
    const ms = Date.parse(`${minute}:00Z`);
    const isReal = !Number.isNaN(ms) && new Date(ms).toISOString().startsWith(minute); // not Feb 30
    return roundUp && isReal && Number(seconds) > 0 ? new Date(ms + 60_000).toISOString().slice(0, 16) : minute;
  };
  return { start: toMinute(start, true), end: toMinute(end, false) };
}
