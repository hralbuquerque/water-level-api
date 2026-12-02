/**
 * Station map page (#/map): every NOAA water-level station the API serves, placed
 * from the lat/lng in backend/data/stations.json (via GET /stations).
 *
 * Layout: a search + filter + list column (the keyboard path, and the text
 * alternative to the map) beside the map, with the selected station's details
 * under the map. The selected station is kept in the URL (#/map?station=ID) so a
 * link reopens it.
 */
import { useEffect, useMemo, useState } from 'react';
import { fetchDirectory } from '../api.js';
import { ActionButton, Tag } from '../theme/Primitives.jsx';
import Section from '../components/Section.jsx';
import { formatDate } from '../historical/time.js';
import StationMap from './StationMap.jsx';
import { Glyph, markerFor } from './markers.jsx';
import {
  DATUM_FILTERS,
  PREDICTION_FILTERS,
  PREDICTION_LABEL,
  REGIONS,
  boundsOf,
  filterStations,
  hasPredictions,
  noaaStationUrl,
  readSelectedFromHash,
  readingsHref,
  summarize,
  writeSelectedToHash,
} from './stations.js';
import '../historical/readings.css'; // shared form controls and chips (hx-input, hx-chip)
import './map.css';

/** A row of single-choice chips (radio group), styled like the readings page presets. */
function ChipGroup({ label, options, value, onChange }) {
  return (
    <div className="mp-chips" role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button
          key={o.id}
          type="button"
          role="radio"
          aria-checked={value === o.id}
          className="hx-chip"
          onClick={() => onChange(o.id)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** What the map's symbols mean. */
function Legend() {
  return (
    <ul className="mp-legend" aria-label="Map legend">
      <li><Glyph kind="msl" filled /> MSL only</li>
      <li><Glyph kind="navd" filled /> MSL and NAVD88</li>
      <li><Glyph kind="msl" filled={false} /> Hollow: no NOAA tide predictions</li>
      <li><Glyph kind="msl" filled ringed /> Ringed: New York City gauge</li>
    </ul>
  );
}

/** The selected station's card, with links to its readings. */
function StationDetails({ station, location }) {
  if (!station) {
    return <p className="app-muted mp-hint">Hover a marker for its name; click one, or pick a station from the list, for its details and a link to its readings.</p>;
  }
  const preds = hasPredictions(station);
  return (
    <article className="mp-details" aria-live="polite">
      <div className="mp-details-head">
        <Glyph {...markerFor(station, Boolean(location))} />
        <div>
          <h3 className="mp-details-name">{station.name}</h3>
          <p className="app-muted mp-details-sub app-num">{station.state} · station {station.id}</p>
        </div>
        {location && <Tag className="mp-tag">{location.name} gauge</Tag>}
      </div>
      <dl className="mp-facts">
        <div><dt>Established</dt><dd className="app-num">{station.established ? formatDate(station.established) : 'Not listed'}</dd></div>
        <div>
          <dt>Datums</dt>
          <dd className="app-num">
            {station.datums.join(', ')} <span className="app-muted">(readings default to {station.datum})</span>
          </dd>
        </div>
        <div><dt>Tide predictions</dt><dd>{preds ? PREDICTION_LABEL[station.predictions] ?? station.predictions : 'None published by NOAA'}</dd></div>
        <div><dt>Position</dt><dd className="app-num">{station.lat.toFixed(4)}, {station.lng.toFixed(4)}</dd></div>
      </dl>
      <div className="mp-actions">
        <ActionButton as="a" href={readingsHref({ type: 'station', id: station.id }, { predictions: preds })} tone="primary" size="px-4 py-2 text-xs">
          Readings, last 7 days
        </ActionButton>
        {location && (
          <ActionButton as="a" href={readingsHref({ type: 'location', id: location.id })} tone="ghost" size="px-4 py-2 text-xs">
            All {location.name} gauges
          </ActionButton>
        )}
        <a className="sec-link mp-noaa" href={noaaStationUrl(station.id)} target="_blank" rel="noreferrer">NOAA station page ↗</a>
      </div>
    </article>
  );
}

export default function MapPage() {
  const [directory, setDirectory] = useState({ status: 'loading', locations: [], stations: [] });
  const [attempt, setAttempt] = useState(0); // bumps to retry a failed load
  const [query, setQuery] = useState('');
  const [datum, setDatum] = useState('any');
  const [predictions, setPredictions] = useState('any');
  const [selectedId, setSelectedId] = useState(() => readSelectedFromHash());
  const [region, setRegion] = useState('all');
  const [fit, setFit] = useState(null);
  const [focus, setFocus] = useState(null);

  // The station list and named locations, fetched once (the API is rate limited)
  useEffect(() => {
    const ctl = new AbortController();
    setDirectory((d) => ({ ...d, status: 'loading' }));
    fetchDirectory({ signal: ctl.signal })
      .then((d) => setDirectory({ status: 'ok', ...d }))
      .catch((e) => e.name !== 'AbortError' && setDirectory({ status: 'error', message: e.message, locations: [], stations: [] }));
    return () => ctl.abort();
  }, [attempt]);

  const { stations, locations } = directory;
  const byId = useMemo(() => new Map(stations.map((s) => [s.id, s])), [stations]);
  // Station id -> the named location it belongs to (NYC today)
  const locationOf = useMemo(() => {
    const m = new Map();
    for (const l of locations) for (const s of l.stations) m.set(s.id, l);
    return m;
  }, [locations]);
  const ringedIds = useMemo(() => new Set(locationOf.keys()), [locationOf]);

  const shown = useMemo(() => filterStations(stations, { query, datum, predictions }), [stations, query, datum, predictions]);
  const visibleIds = useMemo(() => new Set(shown.map((s) => s.id)), [shown]);
  // List order: location gauges first, then by name
  const listed = useMemo(
    () => [...shown].sort((a, b) => (ringedIds.has(b.id) - ringedIds.has(a.id)) || a.name.localeCompare(b.name)),
    [shown, ringedIds],
  );

  const selected = byId.get(selectedId) ?? null;

  // First view once stations arrive: the linked station, or everything
  useEffect(() => {
    if (directory.status !== 'ok') return;
    const linked = byId.get(readSelectedFromHash());
    if (linked) {
      setRegion(null); // the view is the linked station, not a region
      setFocus({ id: linked.id, n: Date.now(), animate: false });
    }
    // The first view jumps straight there rather than swooping in from the default
    else setFit({ bounds: boundsOf(stations), n: Date.now(), animate: false });
  }, [directory.status, byId, stations]);

  useEffect(() => {
    if (directory.status === 'ok') writeSelectedToHash(selected?.id ?? null);
  }, [selected, directory.status]);

  const goRegion = (id) => {
    setRegion(id);
    const r = REGIONS.find((x) => x.id === id);
    const bounds = r.bounds
      ?? (id === 'nyc' ? boundsOf(stations.filter((s) => locationOf.get(s.id)?.id === 'nyc')) : boundsOf(shown.length ? shown : stations));
    if (bounds) setFit({ bounds, n: Date.now() });
  };

  const pickFromList = (id) => {
    setSelectedId(id);
    setRegion(null);
    setFocus({ id, n: Date.now() });
  };

  const clearFilters = () => {
    setQuery('');
    setDatum('any');
    setPredictions('any');
  };
  const filtering = query || datum !== 'any' || predictions !== 'any';

  return (
    <main className="hx-main mp-main">
      <header className="page-head">
        <div className="page-head-top">
          <a href="#/" className="page-back">← Rhodex.</a>
        </div>
        <h1 className="page-title">Station map</h1>
        <p className="page-sub">Every NOAA water-level gauge the API serves. Pick one to see its datums and open its readings.</p>
      </header>

      <Section number={1} title="Water-level stations" bodyClassName="mp-body" aria-busy={directory.status === 'loading'}>
        {directory.status === 'error' && (
          <div className="mp-status" role="alert">
            <p>Couldn't load the station list: {directory.message}</p>
            <ActionButton tone="ghost" onClick={() => setAttempt((n) => n + 1)}>Try again</ActionButton>
          </div>
        )}
        {directory.status === 'loading' && <p className="mp-status app-muted" aria-live="polite">Loading stations...</p>}

        <div className="mp-grid">
          {/* Search, filters and the list: the keyboard path through the stations */}
          <div className="mp-side">
            <label className="sec-label" htmlFor="mp-search">Search</label>
            <input
              id="mp-search"
              className="hx-input"
              type="search"
              placeholder="Name, state or station ID"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              disabled={directory.status !== 'ok'}
            />
            <p className="sec-label">Datum</p>
            <ChipGroup label="Datum" options={DATUM_FILTERS} value={datum} onChange={setDatum} />
            <p className="sec-label">Tide predictions</p>
            <ChipGroup label="Tide predictions" options={PREDICTION_FILTERS} value={predictions} onChange={setPredictions} />

            <div className="mp-count">
              <span className="app-num app-muted" aria-live="polite">{shown.length} of {stations.length}</span>
              {filtering && <button type="button" className="sec-link" onClick={clearFilters}>Clear filters</button>}
            </div>
            <ul className="mp-list" aria-label="Stations">
              {listed.map((s) => {
                const loc = locationOf.get(s.id);
                return (
                  <li key={s.id}>
                    <button type="button" className="mp-row" aria-pressed={s.id === selectedId} onClick={() => pickFromList(s.id)}>
                      <Glyph {...markerFor(s, Boolean(loc))} />
                      <span className="mp-row-text">
                        <span className="mp-row-name">{s.name}</span>
                        <span className="mp-row-meta app-num">{s.state} · {s.id}{loc ? ` · ${loc.name}` : ''}</span>
                      </span>
                    </button>
                  </li>
                );
              })}
              {directory.status === 'ok' && !listed.length && <li className="app-muted mp-empty">No stations match these filters.</li>}
            </ul>
          </div>

          <div className="mp-mapcol">
            <ChipGroup label="Map view" options={REGIONS} value={region} onChange={goRegion} />
            <StationMap
              stations={stations}
              visibleIds={visibleIds}
              ringedIds={ringedIds}
              selectedId={selectedId}
              onSelect={setSelectedId}
              fit={fit}
              focus={focus}
              label="Map of NOAA water-level stations"
            />
            <p className="app-muted mp-summary">
              {directory.status === 'ok' ? summarize(shown, stations.length) : ' '}
            </p>
            <Legend />
            <StationDetails station={selected} location={selected ? locationOf.get(selected.id) : null} />
          </div>
        </div>
      </Section>
    </main>
  );
}
