# Parametric Water-Level API: Project Brief

Oct 9, 2026 · @Someone

## Goal and impact

Build an API layer on top of NOAA water-level gauges that we can structure parametric bonds against. The reference case is the NY MTA's storm surge cat bond (MetroCat Re). It pays out based on readings from a set of tide gauges around New York City rather than on assessed losses (Business Insurance).

If this works, we can do the MTA-style deal and reuse the same framework for any other sponsor that wants one.

This API is the **data source** for the main deals repo, [DEFI-cat-bonds](https://github.com/ReeceWat23/DEFI-cat-bonds). It supplies readings and the evidence behind them. The deals repo defines triggers, evaluates them, posts the result on chain and settles the bond. See [How this fits the deals repo](#how-this-fits-the-deals-repo).

This brief is deliberately broad. It fixes the order of work and the features we want, and leaves the design to you. Push back on anything that doesn't hold up once you're in the data.

## How this fits the deals repo

*Added Dec 26, 2026, from that repo's `plans/noaa-water-level/` (README, spec, test plan) and `plans/launch-readiness/`. Both are marked "plan only": the NOAA product isn't built there yet.*

### The flow

1. A sponsor picks **NOAA tide gauges** on the Build a Bond page, then a city, up to 3 gauges and a trigger height for each, combined with AND or ANY.
2. The deals repo saves that as one `trigger_spec` on the bond.
3. During the deal, its monitor calls **this API** for each gauge's peak level since the bond became active.
4. Its evaluator divides each peak by its threshold and takes the lowest ratio (AND) or highest (ANY). A result of 1 or more means triggered.
5. The company wallet posts that number, with a hash of the spec, to the bond's trigger on Solana. The existing contract then checks and settles.

### Who owns what

| This repo | Deals repo |
|---|---|
| Gauge readings, peaks, coverage and data quality | Trigger spec, evaluation and settlement |
| Station and location lists | Build a Bond UI, charts and backtest line |
| Long-term record of readings as we saw them, with revisions | Monitor buffer (last 20 polls) and on-chain reports |
| Risk statistics and forecasts | Bonds and triggers tables, admin and trigger status |

So **don't build a trigger evaluator here**. The record matters because the deals repo keeps only 20 polls and NOAA revises its data: a later rerun of the same call can give a different answer.

### The contract, and what doesn't match yet

Checked against the running API on Dec 26, 2026.

| # | Deals repo expects | This API today | Fix |
|---|---|---|---|
| 1 | Levels in feet above **MLLW** | Serves MSL (default) and NAVD88 only; `datum=MLLW` returns 400 | **Decided:** MSL or NAVD88, as served here. The deals repo restates its thresholds (below) |
| 2 | One call from the bond's start to now | 6-minute requests are capped at 366 days, so a multi-year bond gets a 400 | **Done Dec 27:** the peak endpoint covers 5 years |
| 3 | Peak via a new `max(readings[].v)` aggregate | Returns every reading | **Done Dec 27:** `value_path` is `peak.v` |
| 4 | `start` and `end` filled from timestamps | Accepts only `YYYY-MM-DD` or `YYYY-MM-DDTHH:mm`; seconds or `Z` return 400 | **Done Dec 27:** full UTC timestamps accepted |
| 5 | An outage rule per leg | A window with no data returns 502, the same as a NOAA failure | **Done Dec 27** on the peak endpoint: `peak: null` |
| 6 | Calls through one proxy | 60 requests a minute per client IP, shared by everyone behind it | **Done Dec 27:** calls with the monitor key skip the limit and get reserved peak slots. The key must be set on both sides |
| 7 | A reachable API | Localhost only | Hosting |

In the deals repo, the monitor also needs changes before it can call us: it doesn't fill in `{stationId}`, `{active_start}` or `{now}`, and reads `max_report_age` in days where the NOAA spec uses 3600 seconds. It also requires a named secret: the NOAA spec's `auth: null` should name the monitor key, which it already sends the way this API expects (`Authorization: Bearer`).

**Peak endpoint (built Dec 27, 2026, except "as of"):** `GET /stations/:id/peak?start=&end=&datum=` returns the highest 6-minute reading over a bond of up to 5 years: value, time, datum, preliminary or verified, coverage (missing readings and gaps) and `retrievedAt`. An optional "as of" time would answer from our stored record.

### The datum decides whether the bond pays

The deals repo's test case is The Battery at 8 ft **and** Sandy Hook at 12 ft, replayed over Hurricane Sandy. Its thresholds are on MLLW. NOAA's verified 6-minute peaks:

| Gauge | Threshold | Peak, MLLW | Peak, MSL | Peak, NAVD88 |
|---|---|---|---|---|
| The Battery | 8 ft | 14.06 | 11.49 | 11.28 |
| Sandy Hook | 12 ft | 13.23 | 10.66 | 10.42 |
| **Pays?** | | **Yes** | **No** | **No** |

The same storm and the same numbers, with the opposite result. Every threshold must carry its datum, and the API call must name it.

**Decided (Dec 26, 2026):** deals use the datums this project serves, MSL (default) or NAVD88. MLLW won't be added. The deals repo needs to change `"datum": "MLLW"` and `ft_above_mllw` in its spec, its "above MLLW" UI wording, and its test thresholds. The same physical levels are:

| Gauge | MLLW (deals repo today) | MSL | NAVD88 |
|---|---|---|---|
| The Battery | 8 ft | 5.43 ft | 5.23 ft |
| Sandy Hook | 12 ft | 9.42 ft | 9.19 ft |

With thresholds restated this way, the test bond pays for Sandy on either datum.

Resolution matters too. Sandy Hook's hourly peak was 12.03 ft MLLW, against 13.23 ft at 6 minutes, before the gauge went offline. The deals repo's test plan expects the hourly figure (ratio 1.0025), but its product uses 6-minute data (ratio about 1.10).

### Order of work for this repo

1. Tell the deals repo about the datum decision, and settle the other shared questions.
2. Peak endpoint, ISO timestamps and an explicit "no data" result.
3. Move the recorded readings to Supabase, and run the poller somewhere always on.
4. Host the API where the deals repo's monitor and proxy can reach it.
5. Run the deals repo's Sandy test plan end to end.
6. Risk statistics for its backtest and structuring dashboard, then forecasts.

## Deadline and checkpoints

**Deadline:** before Halloween, so done by **Oct 30, 2026**. *This has passed; no new date is set.*

1. **Runs locally.** Core endpoints work end to end on your machine, tests green. *Partly done: historical, latest and predictions work; risk and forecast don't exist.*
   - Storage may be light here if NOAA lets us pull historical ranges on demand.
   - Proof point: can we replicate the MTA bond's trigger from gauge data?
2. **Deployed.** Same code running on AWS behind API Gateway, tests still green. *Not started. The host is an open question in both repos.*
3. **Integrated.** The API is called from the main deals repo. *Not started. Done means its `plans/noaa-water-level/test-plan.md` passes.*

## Phase 1: learn the data, then generalize

The one concrete ask is the order of work: discovery comes before any API design.

1. **Read NOAA's water-gauge docs.** Start with the CO-OPS Data API, the Metadata API (station lists) and the Derived Product API (extreme water levels, top-ten events).
2. **Connect and document what's actually there.** For each product, record what data it has, at what cadence, how far back, how fresh, and the per-request limits. Note the difference between preliminary and verified readings, since settlement will likely care which one counts.
3. **Decide whether it generalizes.** If each city needs its own endpoints or parameters to the point we can't abstract it, document that and stop there.
4. **If it does generalize, keep the interface dead simple.** A location should resolve to its gauges (NYC → the NYC gauges). Station-level IDs stay available underneath.

**Where to start:** NOAA's docs are clean. Browse stations on the station map (New York region), then pull data through the CO-OPS Data API.

Several points are already visible in the docs and worth confirming:
- A datum is mandatory on water-level requests.
- Verified data at each interval is its own product.
- 6-minute data is capped at about a month per request (hourly at a year), so long histories need paging.

## Features

The first four are the core. Alerts and the AI fetcher are stretch goals, but worth laying foundations for.

| Feature | What it does | Priority |
|---|---|---|
| Historical | Readings for a location over a date range | Core |
| Peak | Highest reading per gauge over a bond's risk period, with coverage. What the deals repo settles on | Core |
| Latest | Today's / most recent reading, plus auxiliary data: NOAA forecast readings and Google DeepMind precipitation and cyclone forecasts | Core |
| Risk profile | Stats on how often this area reaches risky levels. Feeds the deals repo's per-gauge history chart and backtest line | Core |
| Forecast | Forecasted readings for the location | Core |
| Alerts (internal) | How many of our bonds rely on this gauge, and how many have triggers close to today's reading. The big-picture view. Bond and trigger data live in the deals repo, whose planned structuring page shows each live deal's ratio, so this likely belongs there | Stretch |
| AI news fetcher | Use history to judge when a reading is significant, then kick off an AI workflow to find related news | Bonus |

On the DeepMind side, Weather Lab offers downloadable cyclone track forecasts (CSV/ATCF). Its global forecasts are reachable via BigQuery, Earth Engine and Cloud Storage. Real-time data is under experimental terms of use, so flag early if we need a different access agreement.

NOAA's Derived Product API also has extreme water level and exceedance data that may shortcut the risk profile.

### Your call: more risk and pricing features

The list above is a floor, not a ceiling. If you see a feature that helps us address or price risk, build it and document it; no need to check first. Some starters:

- **Return-period curves** per gauge (how high is a 1-in-10, 1-in-50, 1-in-100 year surge)
- **Expected loss** for a given trigger level, to sanity-check bond pricing
- **Backtesting:** replay a proposed trigger against every historical storm (the deals repo's structuring dashboard needs this)
- **Basis risk:** how far gauges in one area disagree during the same event
- **Sea-level trend adjustment,** so old readings compare fairly with today's

## Storage

We don't need to store everything, but we do need a clear, reliable record of the readings a deal settles on. If a bond triggers, we should be able to show exactly which reading, from which gauge, at what time, and whether it was preliminary or verified when we used it.

How much else to cache is your call once you know what NOAA serves on demand.

**Now:** a poller (`npm run poll`) records 1-minute and 6-minute readings to a local file and keeps every revision. Supabase is next. The deals repo already uses Supabase for bonds and triggers; whether to share that project is open.

## Stack, infra and testing

- **Language:** JS
- **Infra:** AWS, with Lambda and API Gateway. *Under review: AWS needs a billing account, and this project should cost $0.*
- **Repo:** a separate repo to keep this lean; send over an invite.
- **Testing:** Vitest

## Visual: the data-pipeline globe

This one is more of a bonus. Build a visual in our GHOST design that shows every data pipeline we have, and therefore every place we can now write deals against. Think of a globe with each gauge network lit up, but get creative with it.

Other bonus ideas to riff on (not requirements):

- Gauges as points that pulse with their latest reading, colored by how close they sit to a trigger
- Live storm tracks from the DeepMind feed drawn over the globe
- Arcs from each pipeline to the bonds that depend on it, sized by notional
- A scrub bar to replay a past storm (Sandy over NYC) and watch triggers fire

## Open questions

- [x] Where does the GHOST design system live? *Answered:* the RHODEX GHOST brief from the August Build a Bond workshop spec (summary under the globe section).
- [ ] What's the `--green` hex? The August spec points at the repo for it.
- [x] Separate repo, or inside the main one? *Answered:* separate. The deals repo calls this API over HTTP.
- [ ] Which gauges and threshold logic does the MTA trigger use? The public coverage doesn't spell it out; we may need the offering circular. The deals repo's 8 ft / 12 ft are test values, not MTA terms.
- [x] **Datum:** NAVD88, MSL or MLLW for thresholds? *Answered:* the ones this project serves, MSL (default) or NAVD88.
- [ ] **Named storm:** MetroCat requires one, but the deals repo's trigger spec has no such condition, so it would also pay on an unnamed storm. Is that intended?
- [ ] **Peak or sustained level?** The deals repo proposes starting with peak.
- [ ] **Preliminary or verified?** The deals repo proposes reporting on preliminary, with final settlement waiting for verified data or a set number of days.
- [ ] **Gauge outage:** the deals repo's sample spec says the leg fails; its proposal says the last good reading in the window counts. Which one?
- [ ] **Hosting:** where do the API and poller run, at $0?
- [ ] **Supabase:** share the deals repo's project, or use a separate one?
- [ ] Is MTA renewing? The 2023-1 notes were on risk until the end of April 2026, and I haven't confirmed a 2026 issuance.
- [ ] Do we need extra data access (DeepMind real-time terms, anything else)?

## Sources

- [DEFI-cat-bonds](https://github.com/ReeceWat23/DEFI-cat-bonds): `plans/noaa-water-level/`, `plans/launch-readiness/`, `api/monitor/`, `api/products/` (read at commit c5bebc7, Dec 12, 2026)
- MetroCat Re 2023-1 (Artemis Deal Directory)
- MTA secures $100m MetroCat Re cat bond (Artemis)
- New York's MTA buys $200 million cat bond (Business Insurance)
- CO-OPS Data API: <https://api.tidesandcurrents.noaa.gov/api/prod/>
- CO-OPS web services overview
- CO-OPS Derived Product API: <https://api.tidesandcurrents.noaa.gov/dpapi/prod/>
- Weather Lab guide (Google)

---

# Phase 1 Findings

## NOAA data

**It generalizes.** Every city uses the same endpoints and parameters; only the station ID changes.

**Station history varies.** Stations differ in age, so some hold far more historical data than others. Check a station's record length before promising a date range. The Metadata API's station `details` includes an `established` date.

### Data API products

| Product | Cadence | Max span per request | Status |
|---|---|---|---|
| `water_level` | 6-min | 1 month | Preliminary, or verified once available |
| `one_minute_water_level` | 1-min | 4 days | Preliminary only |
| `hourly_height` | Hourly | 1 year | Verified |
| `high_low` | Per tide | 1 year | Verified |
| `daily_max_min` | Daily | 10 years | Verified, from hourly or 6-min (`interval=6`). Needs `time_zone` `lst` or `gmt` |
| `predictions` | 1 to 60-min, or `hilo` | 1 year (`hilo`: 10 years) | Harmonic model, not observed |
| `ofs_water_level` | 6-min | Not stated | Model guidance, 2020 to present |

### Storms

- The MetroCat trigger requires a **named storm**. The CO-OPS Data API has no storm information, only raw oceanographic and meteorological observations.
- **Approach:** cross-reference storm dates and check whether the station is in the path of the storm.
- The Metadata API has a `stormsurge` field (boolean): whether the station is in storm surge mode.
- The Derived Product API's `peakwaterlevels` lists storm events by year.

## Reference: MTA MetroCat bond

- For 2023, the MTA reverted to seeking only named-storm-induced storm surge protection (parametric surge risk only), which drew broader investor support.
- Payout needs both a **named storm** and a surge that reaches a threshold.
- **Size:** MTA sought $75M or more, and the deal increased to **$100M**.
- **Trigger areas:** two storm surge areas, each needing a different depth of named-storm-linked surge for any payout. Measurements come from recognized tidal gauge stations around New York.
- **Term:** almost three years, on risk until the end of April 2026.
- **Attachment probability:** 1.337%.
- **Expected loss:** 1.337%, because the binary trigger is all-or-nothing.
