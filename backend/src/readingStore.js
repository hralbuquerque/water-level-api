/**
 * Where the poller keeps its readings. This is a local file for now; to move to
 * Supabase, write another store with the same three methods and pass it to
 * createPoller instead. Nothing else needs to change.
 *
 * A `series` is { station, datum, resolution }. Rows are append-only: when NOAA
 * changes a reading (a new value, flags, or preliminary -> verified), the new
 * version is added as another row and the old one stays, so the record always
 * shows what we had seen and when (`observedAt`).
 *
 *   lastTime(series)            -> newest reading time stored (ISO string), or null
 *   currentSince(series, from)  -> the latest version of each reading with t >= from, oldest first
 *   append(rows)                -> add rows, in order
 */

import { appendFile, mkdir, readFile } from 'node:fs/promises';
import { dirname } from 'node:path';

const seriesKey = ({ station, datum, resolution }) => `${station}|${datum}|${resolution}`;

/**
 * A store backed by a JSON Lines file (one row per line), loaded into memory on
 * open. Only one process should write to a file at a time.
 *
 * @param {string} path - Created, with its folder, on the first append
 */
export async function openFileStore(path) {
  const series = new Map(); // seriesKey -> Map(t -> latest version)
  const remember = (row) => {
    const key = seriesKey(row);
    if (!series.has(key)) series.set(key, new Map());
    series.get(key).set(row.t, row);
  };

  const text = await readFile(path, 'utf8').catch((err) => {
    if (err.code === 'ENOENT') return '';
    throw err;
  });
  const lines = text.split('\n');
  lines.forEach((line, i) => {
    if (!line) return;
    try {
      remember(JSON.parse(line));
    } catch {
      // A crash mid-write can leave a partial line. The poller fetches it again.
      console.warn(`${path}:${i + 1} is not valid JSON; skipped`);
    }
  });
  // After a partial last line, start on a fresh one so the next row isn't joined to it
  if (text && !text.endsWith('\n')) await appendFile(path, '\n');

  return {
    async lastTime(s) {
      let last = null;
      for (const t of series.get(seriesKey(s))?.keys() ?? []) if (last === null || t > last) last = t;
      return last;
    },
    async currentSince(s, from) {
      return [...(series.get(seriesKey(s))?.values() ?? [])]
        .filter((r) => r.t >= from)
        .sort((a, b) => (a.t < b.t ? -1 : 1));
    },
    async append(rows) {
      if (rows.length === 0) return;
      await mkdir(dirname(path), { recursive: true });
      await appendFile(path, rows.map((r) => `${JSON.stringify(r)}\n`).join(''));
      rows.forEach(remember);
    },
  };
}
