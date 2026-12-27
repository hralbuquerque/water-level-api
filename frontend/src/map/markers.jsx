/**
 * Station marker glyphs, shared by the map, its legend and the station list so a
 * symbol means the same thing everywhere.
 *
 * Encoding (each property carried by shape or fill, never by hue alone):
 *   datum        circle = MSL only        diamond = NAVD88 too   (hue repeats it)
 *   predictions  filled = NOAA predictions published   hollow = none
 *   location     dark outer ring = a gauge of a named location (NYC)
 */
import { datumClass, hasPredictions } from './stations.js';

// Okabe-Ito blue and vermillion: distinct under every common color-vision deficiency
// and in grayscale (they differ in lightness), and readable on OSM's light tiles.
export const MARKER_COLORS = { msl: '#0072B2', navd: '#D55E00' };
const RING = '#1E2A47'; // the theme's ink, for the location ring
const HALO = '#FFFFFF'; // keeps markers legible over busy tiles

/**
 * Inline SVG for one marker.
 * @param {{ kind: 'msl'|'navd', filled: boolean, ringed?: boolean, size?: number }} m
 */
export function markerSvg({ kind, filled, ringed = false, size = ringed ? 22 : 16 }) {
  const c = size / 2;
  const color = MARKER_COLORS[kind];
  const r = ringed ? 5.5 : c - 2; // symbol radius; ringed markers keep room for the ring
  const fill = filled ? color : HALO;
  const stroke = filled ? HALO : color;
  const sw = filled ? 1.5 : 2.5;
  const shape = kind === 'navd'
    ? `<polygon points="${c},${c - r - 1} ${c + r + 1},${c} ${c},${c + r + 1} ${c - r - 1},${c}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}" stroke-linejoin="round"/>`
    : `<circle cx="${c}" cy="${c}" r="${r}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}"/>`;
  const ring = ringed
    ? `<circle cx="${c}" cy="${c}" r="${c - 1.25}" fill="${HALO}" fill-opacity="0.85" stroke="${RING}" stroke-width="2"/>`
    : '';
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" aria-hidden="true" focusable="false">${ring}${shape}</svg>`;
}

/** Marker spec for a station; `ringed` when it belongs to a named location. */
export const markerFor = (station, ringed = false) => ({
  kind: datumClass(station),
  filled: hasPredictions(station),
  ringed,
});

/** The same glyph as a React element, for the list and legend. */
export function Glyph(props) {
  return <span className="mp-glyph" dangerouslySetInnerHTML={{ __html: markerSvg(props) }} />;
}
