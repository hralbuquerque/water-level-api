#!/usr/bin/env node

/**
 * Runs the poller: records live NOAA readings until stopped with Ctrl+C.
 *
 * Usage:
 *   npm run poll                               # the nyc gauges, every 60 s
 *   npm run poll -- --station 8518750 --once   # one gauge, one poll
 */

import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { createPoller } from '../src/poller.js';
import { openFileStore } from '../src/readingStore.js';
import { getDatumError, getStationsForLocation } from '../src/stations.js';

const HELP = `Record live NOAA water levels

Options:
  -l, --location <name>     Location group (default: nyc)
  -s, --station <id>        Single NOAA station ID (overrides --location)
  -d, --datum <datum>       MSL | NAVD88 (default: each station's own)
  -i, --interval <seconds>  Wait between polls, 30 or more (default: 60)
  -f, --file <path>         Where to save readings (default: data/readings.jsonl)
      --once                Poll once and exit
  -h, --help                Show help`;

function fail(message) {
  console.error(message);
  process.exit(1);
}

const { values: args } = parseArgs({
  options: {
    location: { type: 'string', short: 'l', default: 'nyc' },
    station: { type: 'string', short: 's' },
    datum: { type: 'string', short: 'd' },
    interval: { type: 'string', short: 'i', default: '60' },
    file: { type: 'string', short: 'f', default: fileURLToPath(new URL('../data/readings.jsonl', import.meta.url)) },
    once: { type: 'boolean' },
    help: { type: 'boolean', short: 'h' },
  },
});

if (args.help) {
  console.log(HELP);
  process.exit(0);
}

const seconds = Number(args.interval);
if (!(seconds >= 30 && seconds <= 86400)) fail('--interval must be between 30 and 86400 seconds');
const datumError = getDatumError(args.datum);
if (datumError) fail(datumError);
const stations = args.station ? [args.station] : getStationsForLocation(args.location).map((s) => s.id);
if (stations.length === 0) fail(`unknown location: ${args.location}`);

function report(results) {
  const time = new Date().toISOString().slice(0, 19);
  for (const r of results) {
    const name = `${time}Z ${r.station} ${r.resolution}`;
    if (r.error) {
      console.error(`${name} ERROR ${r.error}`);
      continue;
    }
    if (r.unfilledFrom) console.warn(`${name} WARNING off too long to backfill everything after ${r.unfilledFrom}`);
    const latest = r.latest ? `${r.latest.v} ft ${r.datum} at ${r.latest.t}` : 'no recent reading';
    console.log(`${name} ${latest} (+${r.added} new, ${r.revised} revised)${r.stale ? ' STALE' : ''}`);
  }
}

let poller;
try {
  const store = await openFileStore(args.file);
  poller = createPoller({ stations, store, datum: args.datum, intervalMs: seconds * 1000, onPoll: report });
} catch (err) {
  fail(err.message);
}

if (args.once) {
  const results = await poller.pollOnce();
  report(results);
  if (results.some((r) => r.error)) process.exitCode = 1;
} else {
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => poller.stop());
  poller.start();
}
