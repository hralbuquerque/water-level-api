# water-level-api

An API and web page for NOAA tide-gauge water levels. The goal (see `docs/plan.md`) is a data layer parametric (catastrophe) bonds can be written and settled against. A parametric bond pays out when a gauge reading crosses a threshold. The reference case is the MTA's storm-surge bond, which pays on New York City tide gauges.

Today it reads and compares the data; whether a real bond triggers is decided under its terms by its calculation agent. A poller can record live readings to a local file; there is no trigger evaluator yet.

Data comes live from the [NOAA CO-OPS Data API](https://api.tidesandcurrents.noaa.gov/api/prod/). No API key is needed.

## Run it

Requires **Node.js 22.12+**.

```bash
cd backend && npm install && npm run dev      # API on http://localhost:3000
cd frontend && npm install && npm run dev     # in a second terminal; open http://localhost:5173
```

Use **Historical** to pick a location, a date range (or **Latest** for the last hour of 1-minute data), a resolution and an optional trigger level. The form is stored in the URL, so any view can be bookmarked or shared.

If port 3000 is taken, run the backend with `PORT=3001 npm run dev` and the frontend with `API_TARGET=http://localhost:3001 npm run dev`.

When deploying the backend, set these in `backend/.env`:

- `CORS_ORIGINS`: comma-separated origins allowed to call the API from a browser, e.g. `https://water.example.com` (default: the local Vite servers, `http://localhost:5173` and `:4173`).
- `RATE_LIMIT`: requests per client IP per minute (default 60; `0` turns it off). `/health` is never limited. Over the limit, the API returns `429` with a JSON `error`.
- `MONITOR_KEY`: a secret of at least 32 characters for the deals repo's monitor (make one with `openssl rand -hex 32`). Calls that send it as `Authorization: Bearer <key>` skip the per-minute limits and get `/peak` slots nobody else can use. Set the same value in the deals repo's server settings, never in a browser. A wrong key returns `401`.
- `TRUST_PROXY`: set behind a load balancer or reverse proxy (e.g. `1` for one hop) so the limit applies to each real client rather than to the proxy.

## API

| Endpoint | Returns |
|---|---|
| `GET /locations` | Named locations and their gauges |
| `GET /stations` | Every NOAA water-level station |
| `GET /locations/:location/historical` | Readings for every gauge in a location |
| `GET /stations/:stationId/historical` | Readings for one gauge |
| `GET /locations/:location/latest` | Most recent reading from each gauge in a location |
| `GET /stations/:stationId/latest` | Most recent reading from one gauge |
| `GET /locations/:location/predictions` | NOAA tide predictions for every gauge in a location |
| `GET /stations/:stationId/predictions` | NOAA tide predictions for one gauge |
| `GET /stations/:id/peak` | One gauge's highest 6-minute reading over a period |
| `GET /health` | `{ status: "ok" }` |

`/historical` takes:

| Parameter | Values |
|---|---|
| `start` | `YYYY-MM-DD` or `YYYY-MM-DDTHH:mm` (UTC, inclusive), or `earliest` for each gauge's whole record |
| `end` | `YYYY-MM-DD` (whole day) or `YYYY-MM-DDTHH:mm` (UTC, inclusive) |
| `resolution` | `1min`, `6min` (default), `hourly`, `daily` or `auto` |
| `datum` | `MSL` or `NAVD88` (optional; also on `/latest` and `/predictions`). Without it each gauge uses MSL. |

`/predictions` takes `start` and `end` (required; future dates allowed), `datum`, and `interval`: `1min`, `5min`, `6min` (default), `10min`, `15min`, `30min`, `hourly` or `hilo` (each high and low tide, with `type: "high"|"low"`). Predictions are the astronomical tide only: no storm surge, wind or pressure. Stations without predictions return 404.

```bash
curl "http://localhost:3000/locations/nyc/historical?start=2012-10-28&end=2012-10-31"
curl "http://localhost:3000/stations/8518750/historical?start=2012-10-29T20:00&end=2012-10-30T04:00"
curl "http://localhost:3000/stations/8518750/historical?start=earliest&end=2026-01-01&resolution=auto"
```

`/peak` takes `start` and `end` (up to 1,830 days, about 5 years) and `datum`. It returns `peak`, a reading like the ones below, and `coverage`. `peak` is `null` when NOAA has no data for the whole period, which means unknown, not "level not reached". If any part of the period can't be fetched the call returns `502`, so a peak never comes from partly loaded data. A lookup that takes over 30 seconds returns `504`.

Without the monitor key, each client can run one peak at a time and 6 a minute (`429` beyond that), and all such clients share two slots (`503` when both are taken). `Retry-After` says when to try again.

```bash
curl "http://localhost:3000/stations/8518750/peak?start=2012-10-28T00:00:00Z&end=2012-10-31T23:59:59Z"
```

`start` and `end` can also be full UTC timestamps (`2012-10-29T14:30:00Z`) on every endpoint that takes them. A start with seconds rounds up to the next minute, and an end rounds down.

Each reading looks like `{ "t": "2012-10-30T01:24:00.000Z", "v": 14.055, "s": 0.046, "f": "0,0,0,0", "q": "v" }`:
- `t` is the UTC time.
- `v` is feet above the response's `datum` (MSL or NAVD88), or `null` if NOAA has no value.
- `q` is `p` (preliminary) or `v` (verified).

Responses also carry `resolution`, `datum`, `units` and `retrievedAt`. Daily readings are the day's maximum, with the minimum in `tMin`/`vMin`.

Each gauge also has `coverage`: `{ expected, missing, gaps: [{ start, end, missing }] }`, the readings NOAA had nothing for (an outage, a dropped row, or a null value) over the requested range. A level that wasn't reached while data was missing may still have been reached.

**Errors:**
- `400`: bad dates or a range too long for the resolution.
- `404`: unknown location or station.
- `502`: NOAA failed. On location endpoints, a failing gauge gets an `error` field instead, and the other gauges still return.

## Resolutions

| Resolution | Max range | Notes |
|---|---|---|
| `1min` | 31 days | Always preliminary. Only from about 2008. Never picked by `auto`. |
| `6min` | 1 year | Preliminary within minutes, verified later |
| `hourly` | 10 years | Verified only, about a month behind |
| `daily` | Unlimited | Verified only, 1–2 months behind. Back to the early 1900s at many gauges. |

`auto` uses 6-minute data up to 92 days, hourly up to about 3 years, and daily beyond that.

## Recording live readings

```bash
cd backend && npm run poll                               # NYC gauges, every 60 s, until Ctrl+C
npm run poll -- --station 8518750 --once                 # one gauge, one poll
```

The poller saves new 1-minute and 6-minute readings to `backend/data/readings.jsonl` (not committed), each with `observedAt`, the time we saw it. When NOAA revises or verifies a reading, the new version is added as another row and the old one is kept. After downtime it backfills from the last stored reading, up to 30 days of 1-minute and 60 days of 6-minute data. `STALE` in the log means a gauge has no reading from the last 20 minutes.

It runs separately from the API server, and only while its machine is on. Run one poller per file.

## Things worth knowing

- **Datum:** MSL (Mean Sea Level) or NAVD88 (North American Vertical Datum of 1988), standard for surge models.
- **Preliminary vs verified:** NOAA revises preliminary readings when it verifies them. A bond's terms decide which counts, so every reading carries `q` and every response records `retrievedAt`.
- **Gaps are real:** gauges go offline. Sandy Hook stopped reporting during Hurricane Sandy. Missing data is skipped, but any other NOAA error fails that gauge rather than returning partial data.
- **Great Lakes, Niagra Falls, & Puerto Rico stations** Requests for them currently fail as they do not have MSL or NAVD88 Data.

## Project layout

```
backend/    Express API: src/routes/ (endpoints), src/noaa.js (NOAA paging and parsing),
            src/stations.js (locations → gauges), data/stations.json, scripts/, tests/
frontend/   React + Vite: src/historical/ (readings page), src/theme/ (company theme)
docs/       plan.md (project brief and goals), CLAUDE.md (detailed developer notes)
```

## Development

```bash
cd backend && npm test                       # tests run offline against a fake NOAA
cd backend && node scripts/syncStations.js   # refresh the NOAA station list
cd frontend && npm run build                 # set VITE_API_BASE if the API isn't at /api
```

To add a location, add an entry to `LOCATION_STATIONS` in `backend/src/stations.js`, using station IDs from [NOAA's station map](https://tidesandcurrents.noaa.gov/map/).
