import { Router } from 'express';
import { PEAK_MAX_DAYS, fetchPeak, getObservedRangeError, getSpanError } from '../noaa.js';
import { meta, parseBounds, parseStationRequest } from './shared.js';

const router = Router();

// The highest 6-minute reading at a gauge over a bond's risk period: the number a
// bond settles on. `peak` is null when NOAA had no data for the whole period, which
// means unknown, not "level not reached"; so does any `coverage.missing` above 0.
router.get('/stations/:id/peak', async (req, res) => {
  const { station, datum, status, error } = parseStationRequest(req);
  if (error) {
    return res.status(status).json({ error });
  }

  const { start, end } = parseBounds(req.query);
  const rangeError = getObservedRangeError(start, end) ?? getSpanError(start, end, PEAK_MAX_DAYS, 'for a peak');
  if (rangeError) {
    return res.status(400).json({ error: rangeError });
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
