/**
 * Data logic for the station map (#/map), kept out of the components so it can be
 * checked on its own: position wrapping, marker classes, filtering, region views
 * and the deep link into the readings page.
 */
import { addDays, todayUtc } from '../historical/time.js';

/**
 * A station as served by GET /stations (backend/src/stations.js).
 * @typedef {{ id: string, name: string, state: string, lat: number, lng: number,
 *   established: string|null, datum: string, datums: string[], predictions: 'harmonic'|'subordinate'|null }} Station
 */

/**
 * Longitude moved onto one continuous strip west of Greenwich. Guam, Wake and
 * Kwajalein sit just east of the antimeridian (lng > 0); drawn as-is they land on
 * the far side of the world from Midway and Alaska. Shifting them by -360 keeps
 * every US station on one side, so "fit all" is a single sensible view.
 */
export const wrapLng = (lng) => (lng > 0 ? lng - 360 : lng);

/** Marker class by datum: stations with NAVD88 (always also MSL) vs MSL only. */
export const datumClass = (s) => (s.datums?.includes('NAVD88') ? 'navd' : 'msl');

/** Whether NOAA publishes tide predictions for the station (any kind). */
export const hasPredictions = (s) => s.predictions != null;

export const PREDICTION_LABEL = {
  harmonic: 'Harmonic (full tide curve, every interval)',
  subordinate: 'Subordinate (high/low times only)',
};

// Filter choices, in chip order. `test` returns true when a station passes.
export const DATUM_FILTERS = [
  { id: 'any', label: 'Any datum', test: () => true },
  { id: 'navd', label: 'Has NAVD88', test: (s) => datumClass(s) === 'navd' },
  { id: 'msl', label: 'MSL only', test: (s) => datumClass(s) === 'msl' },
];
export const PREDICTION_FILTERS = [
  { id: 'any', label: 'Any', test: () => true },
  { id: 'yes', label: 'Has predictions', test: hasPredictions },
  { id: 'no', label: 'No predictions', test: (s) => !hasPredictions(s) },
];

/** Lower-cased text a search matches against: name, state and ID. */
const haystack = (s) => `${s.name} ${s.state ?? ''} ${s.id}`.toLowerCase();

/**
 * Stations passing the search and both filters. Every word typed must appear
 * somewhere ("sandy nj" finds Sandy Hook), as in the readings page's picker.
 *
 * @param {Station[]} stations
 * @param {{ query?: string, datum?: string, predictions?: string }} filters
 */
export function filterStations(stations, { query = '', datum = 'any', predictions = 'any' } = {}) {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  const byDatum = (DATUM_FILTERS.find((f) => f.id === datum) ?? DATUM_FILTERS[0]).test;
  const byPred = (PREDICTION_FILTERS.find((f) => f.id === predictions) ?? PREDICTION_FILTERS[0]).test;
  return stations.filter((s) => byDatum(s) && byPred(s) && terms.every((t) => haystack(s).includes(t)));
}

/**
 * [[south, west], [north, east]] around the stations (wrapped longitudes), or
 * null for an empty list.
 */
export function boundsOf(stations) {
  if (!stations.length) return null;
  let s = Infinity, w = Infinity, n = -Infinity, e = -Infinity;
  for (const st of stations) {
    const lng = wrapLng(st.lng);
    s = Math.min(s, st.lat); n = Math.max(n, st.lat);
    w = Math.min(w, lng); e = Math.max(e, lng);
  }
  return [[s, w], [n, e]];
}

// Fixed region views (wrapped longitudes). "All" and the location views are
// computed from the stations instead.
export const REGIONS = [
  { id: 'all', label: 'All stations' },
  { id: 'nyc', label: 'New York City' },
  { id: 'conus', label: 'Lower 48', bounds: [[24, -125], [49.5, -66.5]] },
  { id: 'alaska', label: 'Alaska', bounds: [[51, -180], [71.5, -130]] },
  { id: 'hawaii', label: 'Hawaii', bounds: [[18.7, -160.6], [22.4, -154.7]] },
  { id: 'pacific', label: 'Pacific islands', bounds: [[-15, -216], [29, -169]] },
  { id: 'caribbean', label: 'Puerto Rico & USVI', bounds: [[17.6, -68.1], [18.8, -64.4]] },
];

/** Readings-page range a map link opens: the last 7 days, like that page's preset. */
export function readingsRange(today = todayUtc()) {
  return { start: addDays(today, -6), end: today };
}

/**
 * Deep link into the readings page for a station or a location, in the format
 * ReadingsPage reads (#/historical?target=station:ID&start=...&end=...&resolution=auto).
 * Tide predictions are turned off for a station NOAA publishes none for, so the
 * page doesn't ask for something that can't exist.
 *
 * @param {{ type: 'station'|'location', id: string }} target
 * @param {{ predictions?: boolean, today?: string }} [opts]
 */
export function readingsHref(target, { predictions = true, today } = {}) {
  const { start, end } = readingsRange(today);
  const p = new URLSearchParams({ target: `${target.type}:${target.id}`, start, end, resolution: 'auto' });
  if (!predictions) p.set('predictions', '0');
  return `#/historical?${p}`;
}

/** NOAA's own page for the station (metadata, datums, photos). */
export const noaaStationUrl = (id) => `https://tidesandcurrents.noaa.gov/stationhome.html?id=${encodeURIComponent(id)}`;

/** One-line text summary of what the map shows, for screen readers and sighted users alike. */
export function summarize(shown, total) {
  const navd = shown.filter((s) => datumClass(s) === 'navd').length;
  const pred = shown.filter(hasPredictions).length;
  const places = new Set(shown.map((s) => s.state)).size;
  if (!shown.length) return `No stations match (of ${total}).`;
  return `Showing ${shown.length} of ${total} stations across ${places} states and territories: ` +
    `${navd} with NAVD88 as well as MSL, ${pred} with NOAA tide predictions.`;
}

// ---- URL state: #/map?station=8518750 ------------------------------------------

/** The station ID in the current #/map URL, or null. */
export function readSelectedFromHash(hash = window.location.hash) {
  const query = hash.split('?')[1];
  return query ? new URLSearchParams(query).get('station') : null;
}

/** Record the selected station in the URL without a hashchange or a history entry. */
export function writeSelectedToHash(id) {
  const next = id ? `#/map?station=${encodeURIComponent(id)}` : '#/map';
  if (window.location.hash !== next) window.history.replaceState(null, '', next);
}
