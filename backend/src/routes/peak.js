import { Router } from 'express';
import { ipKeyGenerator } from 'express-rate-limit';
import { PEAK_MAX_DAYS, fetchPeak, getObservedRangeError, getSpanError } from '../noaa.js';
import { meta, parseBounds, parseStationRequest } from './shared.js';

const router = Router();

// Errors from fetchPeak that aren't a NOAA failure (502)
const STATUS = { CALLER_BUSY: 429, BUSY: 503, TIMEOUT: 504 };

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

  const disconnected = new AbortController();
  res.on('close', () => disconnected.abort()); // does nothing once the lookup is over

  try {
    const { peak, coverage } = await fetchPeak(station.id, start, end, datum.requested, {
      // Groups IPv6 addresses by network, as the rate limits do: one user can have a whole block of them
      caller: { monitor: req.isMonitor, id: ipKeyGenerator(req.ip) },
      signal: disconnected.signal,
    });
    res.json({ station: station.id, name: station.name, start, end, ...meta('6min', datum.shared), peak, coverage });
  } catch (err) {
    if (disconnected.signal.aborted) return; // nobody to answer
    if (err.code === 'BUSY' || err.code === 'CALLER_BUSY') res.set('Retry-After', '10');
    res.status(STATUS[err.code] ?? 502).json({ error: err.message });
  }
});

export default router;
