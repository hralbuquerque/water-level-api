/**
 * App shell: the landing page, the shared site header, and a tiny hash router.
 *
 * Routes
 *   #/historical?...  -> ReadingsPage (search and chart NOAA readings via our API)
 *   #/map?...         -> MapPage (every station on a map, linking to its readings)
 *   anything else     -> Home (marketing page with a live NOAA gauge panel)
 *
 * Hash routing keeps this a static site (no server rewrites, no router library),
 * and lets the landing page keep its plain "#how" style section links.
 */
import { Suspense, lazy, useEffect, useMemo, useState } from "react";
import "./global.css";
import ReadingsPage from "./historical/ReadingsPage.jsx";
import ReadingsChart from "./historical/ReadingsChart.jsx";
// Loaded on demand: MapLibre is large and only the map page needs it
const MapPage = lazy(() => import("./map/MapPage.jsx"));
import { ActionButton, Surface, Tag } from "./theme/Primitives.jsx";
import ThemeSwitcher from "./theme/ThemeSwitcher.jsx";
import Section from "./components/Section.jsx";
import { API_BASE } from "./api.js";

// Gauges shown as tabs in the landing page's live panel, in tab order. Each keeps the
// chart color it has on the readings page, which follows the nyc location's gauge order.
// `datum` matches what the API reports for the station (MSL preferred, then NAVD88).
const STATIONS = [
  { id: "8518750", name: "The Battery", color: "var(--series-1)", datum: "MSL" },
  { id: "8516945", name: "Kings Point", color: "var(--series-3)", datum: "MSL" },
  { id: "8531680", name: "Sandy Hook", color: "var(--series-2)", datum: "MSL" },
];

const SIX_MIN_MS = 6 * 60 * 1000;

// TODO: a real contact link. Until there is one, the "Contact us" buttons are hidden
// rather than pointing at a placeholder address.
const CONTACT_HREF = null;

// Rows in the landing page's "Endpoints" section. Entries with `href` exist and link
// to a live example (the readings page, or the raw JSON for /latest); `planned` ones
// are in docs/plan.md but not built yet, and are labelled so on the page.
const ENDPOINTS = [
  { route: "/locations/nyc/historical", does: "Readings for a location over any date range, paged for you", href: "#/historical" },
  { route: "/stations/8518750/historical", does: "The same for any single NOAA gauge, by station ID", href: "#/historical?target=station:8518750&start=2012-10-22&end=2012-11-05&resolution=auto" },
  { route: "/locations/nyc/latest", does: "The most recent reading from each gauge", href: `${API_BASE}/locations/nyc/latest` },
  { route: "/locations/nyc/predictions", does: "NOAA's predicted astronomical tide for each gauge, to compare with readings" },
  { route: "/locations/nyc/risk", does: "How often an area reaches risky water levels", planned: true },
  { route: "/locations/nyc/forecast", does: "Forecasted readings for the location", planned: true },
];

// The three "How it works" steps on the landing page.
const HOW = [
  { title: "Pick a place", body: "Ask for a city and we resolve it to its tide gauges. Station IDs stay available if you want them." },
  { title: "Set a trigger", body: "Choose a water level and a gauge or set of gauges. Check it against years of history first." },
  { title: "Settle on the record", body: "Every reading keeps its gauge, UTC time, datum and preliminary or verified status, so a settlement can show exactly what it rested on." },
];

/**
 * Fetch the last 24 hours of 6-minute readings for one gauge, straight from NOAA.
 * (The landing panel predates the backend, so it calls NOAA directly; the
 * historical page goes through our API instead.)
 *
 * Refetches when `stationId` changes and aborts the previous request, so a quick
 * tab switch can't let an older response overwrite a newer one.
 *
 * @returns {{ status: "loading"|"ok"|"error", rows: Array<{t, v, q}>, message?: string }}
 */
function useGauge(stationId, datum) {
  const [state, setState] = useState({ status: "loading", rows: [] });
  useEffect(() => {
    const ctl = new AbortController();
    setState({ status: "loading", rows: [] });
    const url =
      "https://api.tidesandcurrents.noaa.gov/api/prod/datagetter" +
      `?product=water_level&range=24&station=${stationId}&datum=${datum}` +
      "&units=english&time_zone=gmt&format=json&application=rhodex";
    fetch(url, { signal: ctl.signal })
      .then((r) => r.json())
      .then((j) => {
        // NOAA reports problems as a 200 with an `error` object, not an HTTP error
        if (!j.data?.length) throw new Error(j.error?.message || "No data");
        const rows = j.data
          .filter((d) => d.v !== "") // skip readings NOAA has no value for
          .map((d) => ({ t: d.t, v: parseFloat(d.v), q: d.q }));
        setState({ status: "ok", rows });
      })
      // An abort just means the user switched gauges; it is not an error to show
      .catch((e) => e.name !== "AbortError" && setState({ status: "error", rows: [], message: e.message }));
    return () => ctl.abort();
  }, [stationId, datum]);
  return state;
}

/**
 * Landing-page demo: the latest reading for a NYC gauge, a 24-hour sparkline,
 * and a draggable example trigger level showing how far the water is from it.
 */
function GaugePanel() {
  const [stationId, setStationId] = useState(STATIONS[0].id);
  const [trigger, setTrigger] = useState(4); // ft above MSL: an arbitrary example to drag, not taken from any deal
  const station = STATIONS.find((s) => s.id === stationId);
  const { status, rows, message } = useGauge(stationId, station.datum);

  // The rows as one series for the shared chart (same component as the readings page).
  // NOAA's GMT times ("2026-11-11 21:00") become ISO UTC strings ending in Z.
  const chart = useMemo(() => {
    if (!rows.length) return null;
    const readings = rows.map((r) => ({ ...r, t: `${r.t.replace(" ", "T")}:00Z` }));
    const times = readings.map((r) => Date.parse(r.t));
    return {
      series: [{ id: stationId, name: station.name, color: station.color, readings, times, values: readings.map((r) => r.v) }],
      domain: [times[0], times[times.length - 1]],
    };
  }, [rows, stationId, station]);

  // How far the latest reading is below the trigger: "hit" at or above it,
  // "near" within a foot. These classes color the trigger line and status text.
  const latest = rows[rows.length - 1];
  const gap = latest ? trigger - latest.v : 0;
  const tone = !latest ? "" : gap <= 0 ? "hit" : gap < 1 ? "near" : "";

  return (
    <Surface className="hp-panel" aria-live="polite">
      <div className="hp-tabs" role="tablist" aria-label="Gauge">
        {STATIONS.map((s) => (
          <button
            key={s.id}
            role="tab"
            aria-selected={s.id === stationId}
            className="hp-tab"
            onClick={() => setStationId(s.id)}
          >
            {s.name}
          </button>
        ))}
      </div>

      {status === "loading" && <p className="app-muted">Loading the last 24 hours from NOAA...</p>}
      {status === "error" && (
        <p className="app-muted">
          NOAA didn't return data for this gauge ({message}). Check your connection and pick the gauge again.
        </p>
      )}

      {latest && chart && (
        <>
          <div className="hp-reading">
            <span className="app-num hp-big">{latest.v.toFixed(2)}</span>
            <span className="app-eyebrow">ft above {station.datum}</span>
            {/* Verified readings get the brand accent; preliminary stays neutral */}
            <Tag
              className={`hp-badge ${
                latest.q === "v"
                  ? "border-[var(--rhodex-accent)] text-[var(--rhodex-accent)]"
                  : "border-[var(--rhodex-text-dark-muted)] text-[var(--rhodex-text-dark-muted)]"
              }`}
            >
              {latest.q === "v" ? "Verified" : "Preliminary"}
            </Tag>
          </div>
          <p className="app-muted app-num" style={{ fontSize: "0.8rem" }}>{latest.t} UTC · station {stationId}</p>

          <div className="hp-chart">
            <ReadingsChart
              series={chart.series}
              domain={chart.domain}
              trigger={trigger}
              stepMs={SIX_MIN_MS}
              valueLabel="Water level, last 24 hours"
              unitsLabel={`ft above ${station.datum}`}
              height={220}
              triggerClassName={`tone-${tone || "calm"}`}
              datum={station.datum}
            />
          </div>

          <label className="hp-slider">
            <span className="app-eyebrow">Example trigger level</span>
            <input
              type="range" min="-4" max="12" step="0.1" value={trigger}
              onChange={(e) => setTrigger(parseFloat(e.target.value))}
            />
            <span className="app-num">{trigger.toFixed(1)} ft {station.datum}</span>
          </label>
          <p className={`hp-status ${tone}`}>
            {gap <= 0
              ? `${Math.abs(gap).toFixed(2)} ft above the example level.`
              : `${gap.toFixed(2)} ft below the example level.`}{" "}
            <span className="app-muted">An example level to drag, not a real deal's trigger.</span>
          </p>
        </>
      )}
    </Surface>
  );
}

// Hash routes: "#/historical..." is the historical page, "#/map..." the station map;
// anything else is the landing page, where "#how" style hashes stay in-page section links.
function useRoute() {
  const [hash, setHash] = useState(() => window.location.hash);
  useEffect(() => {
    const onChange = () => setHash(window.location.hash);
    window.addEventListener("hashchange", onChange);
    return () => window.removeEventListener("hashchange", onChange);
  }, []);
  if (hash.startsWith("#/historical")) return "historical";
  if (hash.startsWith("#/map")) return "map";
  return "home";
}

/**
 * Top navigation shared by every page, with the company theme switcher
 * (Lapis / Ghost; the choice is remembered in localStorage by ThemeProvider).
 * Section links ("#how") work from the other pages too: they switch the
 * route to Home, which then scrolls to them.
 */
function SiteHeader({ route }) {
  return (
    <header className="app-nav">
      <a className="app-brand" href="#/">Rhodex <span>Water-level API</span></a>
      <div className="app-nav-right">
        <nav>
          <a href="#live">Live gauge</a>
          <a href="#/historical" aria-current={route === "historical" ? "page" : undefined}>Readings</a>
          <a href="#/map" aria-current={route === "map" ? "page" : undefined}>Station map</a>
          <a href="#how">How it works</a>
          <a href="#endpoints">Endpoints</a>
          <a href="#record">Data</a>
        </nav>
        <ThemeSwitcher />
      </div>
    </header>
  );
}

export default function App() {
  const route = useRoute();
  // Start each page at the top, like a normal page load
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [route]);

  // app-root paints the theme background; app-wrap sets the page width
  return (
    <div className="app-root">
      <div className="app-wrap">
        <SiteHeader route={route} />
        {route === "historical" ? <ReadingsPage /> : route === "map" ? <Suspense fallback={<p className="app-muted" style={{ padding: 24 }}>Loading map…</p>}><MapPage /></Suspense> : <Home />}
      </div>
    </div>
  );
}

/** The landing page. */
function Home() {
  // Arriving from another page with "#how" etc: scroll to that section once rendered
  useEffect(() => {
    const id = window.location.hash.slice(1);
    if (id && !id.startsWith("/")) document.getElementById(id)?.scrollIntoView();
  }, []);

  return (
    <>
      <main>
        {/* Hero: pitch on the left, live gauge on the right */}
        <section className="hp-hero" id="live">
          <div className="hp-copy">
            <p className="app-eyebrow">NOAA tide gauges · parametric triggers</p>
            <h1>Write a deal against any coastline we can measure.</h1>
            <p>
              One API on top of NOAA tide gauges. Ask for a city and get its gauges, their history,
              and how often they've reached a level. Built so parametric deals can be written against a
              clear record of what each gauge read.
            </p>
            <div className="hp-actions">
              {CONTACT_HREF && <ActionButton as="a" href={CONTACT_HREF} tone="primary" size="px-5 py-3 text-xs">Contact us</ActionButton>}
              <ActionButton as="a" href="#/historical" tone="ghost" size="px-5 py-3 text-xs">Explore readings</ActionButton>
            </div>
          </div>
          <GaugePanel />
        </section>

        {/* Numbered section cards, as on the "Build a bond" page (not collapsible here) */}
        <Section number={1} title="How it works" className="hp-section" id="how">
          <h3>From a city to a settled trigger</h3>
          <p className="hp-lead">Parametric deals pay on a measurement, not an assessed loss. We make the measurement easy to find and easy to audit.</p>
          <ol className="hp-steps">
            {HOW.map((c, i) => (
              <li key={c.title}>
                <span className="app-num">{String(i + 1).padStart(2, "0")}</span>
                <div><strong>{c.title}</strong><p>{c.body}</p></div>
              </li>
            ))}
          </ol>
        </Section>

        <Section number={2} title="Endpoints" className="hp-section" id="endpoints">
          <h3>One interface for every location</h3>
          <p className="hp-lead">A location resolves to its gauges, so New York City returns the New York gauges.</p>
          <ul className="hp-rows">
            {ENDPOINTS.map((e) => (
              <li key={e.route}>
                <code className="hp-code app-num">{e.href ? <a href={e.href}>GET {e.route}</a> : `GET ${e.route}`}</code>
                <span>{e.does}{e.planned && <span className="app-muted"> (planned)</span>}</span>
              </li>
            ))}
          </ul>
        </Section>

        {/* Illustrative example of a settlement record, not live data */}
        <Section number={3} title="Data" className="hp-section" bodyClassName="hp-split" id="record">
          <div>
            <h3>Every reading carries its record</h3>
            <p className="hp-lead">
              Each reading keeps the gauge, the time, the datum, and whether NOAA had marked it
              preliminary or verified when it was retrieved: what a settlement needs to show.
            </p>
            <p className="app-muted">Illustrative example below, not live data.</p>
          </div>
          <dl className="hp-record app-num">
            <div><dt>gauge</dt><dd>8518750</dd></div>
            <div><dt>time</dt><dd>2026-11-03 12:00 UTC</dd></div>
            <div><dt>reading</dt><dd>7.42 ft MSL</dd></div>
            <div><dt>status</dt><dd>preliminary</dd></div>
          </dl>
        </Section>

        <Surface as="section" className="hp-section hp-cta">
          <h2>Build on the water-level API</h2>
          <p className="hp-lead">Tell us the coastline and the sponsor. We'll tell you which gauges can carry the deal.</p>
          {CONTACT_HREF && <ActionButton as="a" href={CONTACT_HREF} tone="primary" size="px-5 py-3 text-xs">Contact us</ActionButton>}
        </Surface>
      </main>

      <footer className="hp-foot app-muted">
        Data from NOAA CO-OPS. Preliminary readings are subject to change until verified.
      </footer>
    </>
  );
}
