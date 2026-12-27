/**
 * MapLibre GL map of NOAA water-level stations (via react-map-gl).
 *
 * MapLibre draws the base map with WebGL from vector tiles, so later data layers
 * (WeatherNext precipitation, surge, trigger zones) can be added as GPU layers
 * with <Source>/<Layer> children. Stations are DOM <Marker>s holding real
 * <button>s: ~250 of them is cheap, and each stays keyboard-focusable with an
 * accessible name, which GPU-drawn symbols would not be.
 *
 * Base map: OpenFreeMap's hosted "positron" style: free, no key, no billing, no
 * request limits. Its attribution is required and shows automatically.
 */
import { memo, useEffect, useMemo, useState } from 'react';
import Map, { Marker, NavigationControl, Popup } from 'react-map-gl/maplibre';
import 'maplibre-gl/dist/maplibre-gl.css';
import { wrapLng } from './stations.js';
import { markerFor, markerSvg } from './markers.jsx';

const BASE_STYLE = 'https://tiles.openfreemap.org/styles/positron';
const INITIAL_VIEW = { longitude: -98, latitude: 38, zoom: 2.2 };

const reducedMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
const duration = (animate) => (animate === false || reducedMotion() ? 0 : 800);

// boundsOf/REGIONS in stations.js use [[south, west], [north, east]]; MapLibre wants [[west, south], [east, north]]
const toLngLatBounds = ([[s, w], [n, e]]) => [[w, s], [e, n]];

/** Stacking order: the selected station on top, then ringed ones. */
const rankOf = (id, selectedId, ringedIds) => (id === selectedId ? 2 : ringedIds.has(id) ? 1 : 0);

/** The station buttons. Memoized so hovering one redraws only the tooltip, not all ~245. */
const StationMarkers = memo(function StationMarkers({ shown, ringedIds, selectedId, onSelect, onHover }) {
  return shown.map((s) => {
    const selected = s.id === selectedId;
    const show = () => onHover(s.id);
    const hide = () => onHover((id) => (id === s.id ? null : id));
    return (
      <Marker
        key={s.id}
        longitude={wrapLng(s.lng)}
        latitude={s.lat}
        anchor="center"
        style={{ zIndex: rankOf(s.id, selectedId, ringedIds) }}
      >
        <button
          type="button"
          className={`mp-marker${selected ? ' is-selected' : ''}`}
          aria-label={`${s.name}, ${s.state}, station ${s.id}`}
          aria-pressed={selected}
          onClick={(e) => {
            e.stopPropagation();
            onSelect(s.id);
          }}
          onMouseEnter={show}
          onMouseLeave={hide}
          onFocus={show}
          onBlur={hide}
          dangerouslySetInnerHTML={{ __html: markerSvg(markerFor(s, ringedIds.has(s.id))) }}
        />
      </Marker>
    );
  });
});

/**
 * @param {Object} props
 * @param {import('./stations.js').Station[]} props.stations - every station
 * @param {Set<string>} props.visibleIds - stations passing the current filters
 * @param {Set<string>} props.ringedIds - gauges of a named location, drawn ringed and on top
 * @param {string|null} props.selectedId
 * @param {(id: string) => void} props.onSelect - marker clicked or activated from the keyboard
 * @param {{ bounds: [[number, number], [number, number]], animate?: boolean }|null} props.fit - fit the view to these bounds; pass a new object to repeat a request
 * @param {{ id: string, animate?: boolean }|null} props.focus - bring this station into view
 */
export default function StationMap({ stations, visibleIds, ringedIds, selectedId, onSelect, fit, focus }) {
  // The map instance, set once react-map-gl has created it. Camera moves don't need
  // the style or tiles, so they run from here rather than waiting for 'load'
  // (which waits for every tile and would make the first view jump late).
  const [map, setMap] = useState(null);
  const [hoveredId, setHoveredId] = useState(null);

  const byId = useMemo(() => new globalThis.Map(stations.map((s) => [s.id, s])), [stations]);

  // Filtered stations (the selected one always stays), ringed and selected drawn last so they sit on top
  const shown = useMemo(
    () => stations
      .filter((s) => visibleIds.has(s.id) || s.id === selectedId)
      .sort((a, b) => rankOf(a.id, selectedId, ringedIds) - rankOf(b.id, selectedId, ringedIds)),
    [stations, visibleIds, ringedIds, selectedId],
  );

  useEffect(() => {
    if (!map || !fit?.bounds) return;
    map.fitBounds(toLngLatBounds(fit.bounds), { padding: 28, maxZoom: 11, duration: duration(fit.animate) });
  }, [fit, map]);

  // Bring a station into view: zoom in if the map is still showing a whole region
  useEffect(() => {
    const s = focus && byId.get(focus.id);
    if (!map || !s) return;
    map.easeTo({ center: [wrapLng(s.lng), s.lat], zoom: Math.max(map.getZoom(), 8), duration: duration(focus.animate) });
  }, [focus, map, byId]);

  const hovered = hoveredId ? byId.get(hoveredId) : null;

  return (
    <div className="mp-map" role="region" aria-label="Map of NOAA water-level stations">
      <Map
        ref={setMap}
        initialViewState={INITIAL_VIEW}
        mapStyle={BASE_STYLE}
        minZoom={1.5}
        maxZoom={18}
        dragRotate={false}
        touchPitch={false}
        style={{ width: '100%', height: '100%' }}
      >
        <NavigationControl position="top-right" showCompass={false} />

        <StationMarkers shown={shown} ringedIds={ringedIds} selectedId={selectedId} onSelect={onSelect} onHover={setHoveredId} />

        {hovered && (
          <Popup
            longitude={wrapLng(hovered.lng)}
            latitude={hovered.lat}
            anchor="bottom"
            offset={ringedIds.has(hovered.id) ? 14 : 10}
            closeButton={false}
            closeOnClick={false}
            className="mp-tip"
          >
            <strong>{hovered.name}</strong>
            <br />
            <span className="mp-tip-meta">{hovered.state} · {hovered.id}</span>
          </Popup>
        )}
      </Map>
    </div>
  );
}
