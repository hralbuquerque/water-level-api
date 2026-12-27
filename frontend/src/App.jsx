/**
 * App shell: the landing page, the shared site header, and a tiny hash router.
 *
 * Routes
 *   #/historical?...  -> ReadingsPage (search and chart NOAA readings via our API)
 *   #/map?...         -> MapPage (every station on a map, linking to its readings)
 *   anything else     -> Home (landing page with a live gauge panel)
 *
 * Hash routing keeps this a static site (no server rewrites, no router library),
 * and lets the landing page keep its plain "#how" style section links.
 */
import { Suspense, lazy, useEffect, useMemo, useRef, useState } from "react";
import "./global.css";
import ReadingsPage from "./historical/ReadingsPage.jsx";
import ReadingsChart from "./historical/ReadingsChart.jsx";
// Loaded on demand: MapLibre is large and only the map page needs it
const MapPage = lazy(() => import("./map/MapPage.jsx"));
import { ActionButton, Surface, Tag } from "./theme/Primitives.jsx";
import ThemeSwitcher from "./theme/ThemeSwitcher.jsx";
import Section from "./components/Section.jsx";
import { API_BASE, fetchHistorical } from "./api.js";
import { formatDateTime, formatDuration } from "./historical/time.js";
import { noaaStationUrl } from "./map/stations.js";

// Gauges shown as tabs in the landing page's live panel, in tab order. Each keeps the
// chart color it has on the readings page, which follows the nyc location's gauge order.
// `datum` matches what the API reports for the station (MSL preferred, then NAVD88).
const STATIONS = [
  { id: "8518750", name: "The Battery", color: "var(--series-1)", datum: "MSL" },
  { id: "8516945", name: "Kings Point", color: "var(--series-3)", datum: "MSL" },
  { id: "8531680", name: "Sandy Hook", color: "var(--series-2)", datum: "MSL" },
];

const SIX_MIN_MS = 6 * 60 * 1000;

// TODO: a real contact link. Until there is one, the hero's "Contact us" button is hidden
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

const DAY_MS = 24 * 60 * 60 * 1000;
const REFRESH_MS = SIX_MIN_MS; // gauges send a new batch about every 6 minutes
// Readings normally reach us 5-10 minutes old, so past this the gauge has probably stopped reporting
const STALE_MS = 30 * 60 * 1000;
const TIMEOUT_MS = 20 * 1000;

/**
 * The last 24 hours of 6-minute readings for one gauge, through our API, refreshed
 * while the page is visible. A failed refresh keeps the readings already on screen
 * and sets `refreshFailed`. Results are tagged with their gauge, so switching never
 * shows one gauge's readings under another's name.
 *
 * @returns {{ status: "loading"|"ok"|"error", readings?: Array, coverage?: Object, domain?: [number, number],
 *   noData?: boolean, refreshFailed?: boolean, retrying?: boolean, retry: () => void }}
 */
function useGauge(stationId, datum) {
  const [state, setState] = useState({ status: "loading" });
  const [attempt, setAttempt] = useState(0); // bumped by "Try again"

  useEffect(() => {
    const ctl = new AbortController();
    let fetchedAt = 0;
    const load = () => {
      fetchedAt = Date.now();
      const minute = (ms) => new Date(ms).toISOString().slice(0, 16);
      const [start, end] = [minute(fetchedAt - DAY_MS), minute(fetchedAt)];
      const signal = AbortSignal.any([ctl.signal, AbortSignal.timeout(TIMEOUT_MS)]);
      fetchHistorical({ type: "station", id: stationId }, { start, end, resolution: "6min", datum }, { signal })
        .then((d) => {
          if (!d.readings.some((r) => r.v !== null)) throw new Error("No data was found");
          setState({
            stationId, status: "ok", readings: d.readings, coverage: d.coverage,
            domain: [Date.parse(`${start}:00Z`), Date.parse(`${end}:00Z`)],
          });
        })
        .catch((e) => {
          if (ctl.signal.aborted) return; // switched gauge or left the page
          setState((s) =>
            s.stationId === stationId && s.status === "ok"
              ? { ...s, refreshFailed: true }
              : { stationId, status: "error", noData: /no data was found/i.test(e.message) });
        });
    };
    // Hidden tabs don't refresh; coming back to one that is out of date does
    const refresh = () => {
      if (!document.hidden && Date.now() - fetchedAt >= REFRESH_MS) load();
    };
    load();
    const timer = setInterval(refresh, 30 * 1000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      ctl.abort();
      clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [stationId, datum, attempt]);

  const retry = () => {
    setState((s) => ({ ...s, retrying: true }));
    setAttempt((n) => n + 1);
  };
  return { ...(state.stationId === stationId ? state : { status: "loading" }), retry };
}

/** The current time, updated every 30 seconds, for "x min ago". */
function useNow() {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30 * 1000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

/**
 * How many of the expected readings arrived. The newest one or two are normally still
 * on their way, so they only count as missing once the gauge is stale.
 */
function receivedCount({ expected, missing, gaps }, latest, stale) {
  const last = gaps[gaps.length - 1];
  const pending = !stale && last && Date.parse(last.start) > Date.parse(latest.t) ? last.missing : 0;
  return { received: expected - missing, expected: expected - pending };
}

/**
 * Landing-page demo: the latest reading for a NYC gauge, its last 24 hours,
 * and a draggable example trigger level showing how far the water is from it.
 */
function GaugePanel() {
  const [stationId, setStationId] = useState(STATIONS[0].id);
  const [trigger, setTrigger] = useState(4); // ft above MSL: an arbitrary example to drag, not taken from any deal
  const station = STATIONS.find((s) => s.id === stationId);
  const { status, readings, coverage, domain, noData, refreshFailed, retrying, retry } = useGauge(stationId, station.datum);

  // The readings as one series for the shared chart (same component as the readings page).
  // Null values stay in, so the chart draws a gap where NOAA has nothing.
  const series = useMemo(
    () => readings && [{
      id: stationId, name: station.name, color: station.color, readings,
      times: readings.map((r) => Date.parse(r.t)), values: readings.map((r) => r.v),
    }],
    [readings, stationId, station],
  );

  const now = useNow();
  const latest = readings?.findLast((r) => r.v !== null);
  const age = latest ? Math.max(0, now - Date.parse(latest.t)) : 0;
  const stale = age > STALE_MS;
  const count = latest && receivedCount(coverage, latest, stale);

  // How far the latest reading is below the trigger: "hit" at or above it,
  // "near" within a foot. These classes color the trigger line and status text.
  const gap = latest ? trigger - latest.v : 0;
  const tone = !latest ? "" : gap <= 0 ? "hit" : gap < 1 ? "near" : "";
  const result = gap <= 0
    ? `${Math.abs(gap).toFixed(2)} ft above the example level.`
    : `${gap.toFixed(2)} ft below the example level.`;

  const problem = noData
    ? `NOAA has no readings from ${station.name} in the last 24 hours. The gauge may be offline.`
    : `We couldn't load readings for ${station.name}. Check your connection, then try again.`;
  const staleNote = refreshFailed
    ? "We couldn't refresh this reading, so it may be out of date."
    : "This gauge has sent nothing newer. It may be offline, so the water level now is unknown.";

  // One short announcement for screen readers, after the visitor pauses. It follows what
  // they do (gauge, slider) and problems, not every background refresh.
  const [announcement, setAnnouncement] = useState("");
  const message = useRef("");
  message.current = status === "loading"
    ? `Loading ${station.name}.`
    : status === "error"
      ? problem
      : `${station.name}: ${latest.v.toFixed(2)} feet above ${station.datum}. ${result}${stale ? ` ${staleNote}` : ""}`;
  useEffect(() => {
    const timer = setTimeout(() => setAnnouncement(message.current), 600);
    return () => clearTimeout(timer);
  }, [status, stationId, trigger, stale, retrying]);

  return (
    <Surface className={`hp-panel ${status === "loading" ? "is-loading" : ""}`}>
      <p className="sr-only" role="status">{announcement}</p>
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

      {status === "loading" && <p className="app-muted">Loading the last 24 hours of readings...</p>}
      {status === "error" && (
        <div className="hp-problem">
          <p>{problem}</p>
          <div className="hp-actions">
            {/* Stays focusable while retrying, so keyboard users keep their place */}
            <ActionButton tone="primary" aria-disabled={retrying || undefined} onClick={() => !retrying && retry()}>
              {retrying ? "Trying again..." : "Try again"}
            </ActionButton>
            <a className="hp-link" href={noaaStationUrl(stationId)} target="_blank" rel="noreferrer">See this gauge on NOAA's site</a>
          </div>
        </div>
      )}

      {status === "ok" && (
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
          <p className="app-muted app-num hp-when">
            <strong>{formatDuration(age)} ago</strong> · {formatDateTime(latest.t)} · station {stationId}
          </p>
          <p className="app-muted app-num hp-when">
            {count.received} of {count.expected} readings received in the last 24 hours
          </p>
          {stale && <p className="hp-stale"><strong>Not current.</strong> {staleNote}</p>}

          <div className="hp-chart">
            <ReadingsChart
              series={series}
              domain={domain}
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
            {stale && "Last reading: "}{result}{" "}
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
  // Start each page at the top, like a normal page load, unless the link names a
  // section ("#how"): Home scrolls to that itself
  useEffect(() => {
    if (/^#[^/]/.test(window.location.hash)) return;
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

      </main>

      <footer className="hp-foot app-muted">
        Data from NOAA CO-OPS. Preliminary readings are subject to change until verified.
      </footer>
    </>
  );
}
