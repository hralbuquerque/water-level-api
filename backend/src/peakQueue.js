/**
 * Who may run a peak lookup, and in what order their NOAA requests go out.
 *
 * One 5-year peak is 60 NOAA requests, and NOAA answered 403 to a burst of 600, so
 * these limits are shared by all peak calls (not other endpoints). The deals repo's
 * monitor settles bonds on this endpoint, so public callers can never fill it: they
 * get at most PUBLIC_PEAKS of the slots, and the monitor's requests go first.
 */

const MAX_PEAKS = 5;
const PUBLIC_PEAKS = 2; // leaves the monitor 3: a bond has up to 3 gauges
const MAX_NOAA_REQUESTS = 12;

let active = 0;
const publicCallers = new Set(); // one lookup at a time each

const refusal = (code, message) => Object.assign(new Error(message), { code });

/**
 * Take a slot for one lookup. Throws with `code: 'CALLER_BUSY'` if this public caller
 * already has one running, or `'BUSY'` if no slot is free.
 *
 * @param {{ monitor?: boolean, id?: string }} caller - `id` tells public callers apart (their IP)
 * @returns {() => void} Gives the slot back; call it once
 */
export function takePeakSlot({ monitor = false, id } = {}) {
  if (!monitor && publicCallers.has(id)) {
    throw refusal('CALLER_BUSY', 'you already have a peak request running; wait for it to finish');
  }
  if (active >= MAX_PEAKS || (!monitor && publicCallers.size >= PUBLIC_PEAKS)) {
    throw refusal('BUSY', 'too many peak requests are running; try again shortly');
  }
  active++;
  if (!monitor) publicCallers.add(id);
  return () => {
    active--;
    if (!monitor) publicCallers.delete(id);
  };
}

let running = 0;
const waiting = [];

/**
 * Call `fn` once fewer than MAX_NOAA_REQUESTS others are running. Waiting monitor
 * requests go before public ones. Aborting `signal` gives up the place in the queue.
 */
export async function runNoaaRequest(fn, { monitor = false, signal }) {
  signal.throwIfAborted();
  if (running < MAX_NOAA_REQUESTS) running++;
  else await waitForTurn(monitor, signal); // the finishing call hands over its place
  try {
    return await fn();
  } finally {
    const next = waiting.find((w) => w.monitor) ?? waiting[0];
    if (next) next.start();
    else running--;
  }
}

function waitForTurn(monitor, signal) {
  return new Promise((resolve, reject) => {
    const leave = () => {
      waiting.splice(waiting.indexOf(entry), 1);
      signal.removeEventListener('abort', giveUp);
    };
    const giveUp = () => {
      leave();
      reject(signal.reason);
    };
    const entry = {
      monitor,
      start: () => {
        leave();
        resolve();
      },
    };
    waiting.push(entry);
    signal.addEventListener('abort', giveUp);
  });
}
