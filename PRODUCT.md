# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

**Primary:** sponsors and investors, outside parties who want to check the tide-gauge data a parametric bond would settle on. A sponsor could be a transit agency such as New York's MTA (the reference case, not a confirmed customer).

Their job: look up a gauge or city, see what it read during a period or a past storm, and judge whether the data is sound enough to rely on.

The main deals repo uses the API directly. It is a consumer of the API, not an audience for these pages.

## Product Purpose

An API and website over NOAA tide-gauge water levels, built so parametric catastrophe bonds can be written against a clear record of what each gauge read.

The website is a **temporary demo**. It shows that the API works, and its pages are expected to move into the deals repo's site later. It succeeds when a sponsor or investor can see for themselves what a gauge read, when, and how reliable the reading is.

## Positioning

One request for a place returns its gauges, and every reading keeps its gauge, UTC time, datum and preliminary or verified status, with missing data reported.

## Operating Context

- Part of Rhodex. The deals repo, [DEFI-cat-bonds](https://github.com/ReeceWat23/DEFI-cat-bonds), owns the Build a Bond page, trigger evaluation and on-chain settlement. This project supplies the data. See `docs/plan.md`.
- Runs locally today; nothing is hosted. A Vite and React frontend calls the Express API.
- Views of readings are stored in the URL, so they can be shared as links.

## Capabilities and Constraints

**Works today**
- Readings page: a city or gauge over a date range, NOAA tide predictions, surge (observed minus predicted), a reference trigger level, coverage gaps and CSV export.
- Station map: 245 stations, with search, filters and station details.
- Landing page: a 24-hour gauge panel with an example trigger level.

**Not built:** risk profile, forecasts, auto-refreshing pages. New York City is the only named location.

**Constraints**
- The project must cost $0: no paid or billed services.
- Levels use MSL (default) or NAVD88. MLLW is not served.
- Readings can be preliminary and later revised by NOAA; 1-minute data is never verified.

**Terminology:** gauge or station, datum, surge, preliminary, verified, coverage, reference level.

**Undecided**
- When the pages move into the deals repo, and which ones.
- Whether the current Lapis and Ghost themes, copied from another Rhodex project, are binding. They were not confirmed as a commitment.
- The contact link for sponsors; none exists, so contact buttons are hidden.

## Evidence on Hand

- Live and historical NOAA CO-OPS data for every served station.
- Hurricane Sandy, October 2012, at the three New York gauges, including Sandy Hook going offline mid-storm.
- The landing page's sample record is illustrative, and labelled so.
- No customers, testimonials, completed deals, press or performance figures are recorded here. Do not invent any.

## Product Principles

1. Let visitors check the data themselves instead of asking them to trust a claim.
2. Explain terms such as datum and preliminary where they appear; visitors may not know tide gauges.
3. Show missing data as missing. A gap never means a level was "not reached" (existing rule in `docs/CLAUDE.md`).
4. Keep pages easy to move. This is a demo, so avoid investment that can't carry over to the deals repo.

## Accessibility & Inclusion

Confirmed requirement: accessible charts and map.
- Charts are colorblind-safe and never rely on color alone.
- The map and all controls work fully from the keyboard, with a text alternative to the map.

No formal standard, such as a WCAG level, has been set.
