/**
 * Try the WeatherNext precipitation query against the NYC gauges.
 *
 *   node --env-file=.env src/test_wn.js          # dry run: cost estimate only, free
 *   node --env-file=.env src/test_wn.js --live   # really runs, billed up to WN_MAX_GB
 */
import { fetchPrecipitation } from './weatherNext.js';
import { getStationsForLocation } from './stations.js';

const live = process.argv.includes('--live');
const gauges = getStationsForLocation('nyc').map((s) => ({ id: s.id, lat: s.lat, lng: s.lng }));

try {
  const result = await fetchPrecipitation(gauges, { hours: 24, dryRun: !live });
  console.log(JSON.stringify(result, null, 2));
} catch (err) {
  console.error(err.message);
  process.exitCode = 1;
}
