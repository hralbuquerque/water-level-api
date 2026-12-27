import { Router } from 'express';
import { PEAK_MAX_DAYS, countDays, fetchPeak, getDateRangeError } from '../noaa.js';
import { STATIONS, unsupportedStationError } from '../stations.js';
import { meta, parseBounds, parseDatumQuery } from './shared.js';

const router = Router();

// The highest 6-minute reading at a gauge over a bond's risk period: the number a
// bond settles on. `peak` is null when NOAA had no data for the whole period, which
// means unknown, not "level not reached"; so does any `coverage.missing` above 0.
router.get('/stations/:id/peak', async (req, res) => {
  const station = STATIONS[req.params.id];
  if (!station) {
    return res.status(404).json({ error: unsupportedStationError(req.params.id) });
  }
  const datum = parseDatumQuery(req.query, [station]);
  if (datum.error) {
    return res.status(400).json({ error: datum.error });
  }
  if (!station.datums.includes(datum.datumOf(station))) {
    return res.status(400).json({ error: `station ${station.id} has no ${datum.requested} datum (available: ${station.datums.join(', ')})` });
  }

  const { start, end } = parseBounds(req.query);
  const rangeError = getDateRangeError(start, end, 'daily'); // every check but the length, which is longer here
  if (rangeError) {
    return res.status(400).json({ error: rangeError });
  }
  const days = countDays(start, end);
  if (days > PEAK_MAX_DAYS) {
    return res.status(400).json({ error: `range is ${days} days; the maximum for a peak is ${PEAK_MAX_DAYS}` });
  }

  try {
    const { peak, coverage } = await fetchPeak(station.id, start, end, datum.requested);
    res.json({ station: station.id, name: station.name, start, end, ...meta('6min', datum.shared), peak, coverage });
  } catch (err) {
    if (err.code === 'BUSY') return res.status(503).set('Retry-After', '10').json({ error: err.message });
    res.status(502).json({ error: err.message });
  }
});

export default router;
