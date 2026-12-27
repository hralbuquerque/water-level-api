import { createHash, timingSafeEqual } from 'node:crypto';

const MIN_LENGTH = 32;
const digest = (value) => createHash('sha256').update(value).digest();

/**
 * Marks requests carrying MONITOR_KEY as the deals repo's monitor (`req.isMonitor`),
 * sent the way its products send secrets: `Authorization: Bearer <key>`.
 */
export function identifyMonitor(key) {
  if (key && key.length < MIN_LENGTH) throw new Error(`MONITOR_KEY must be at least ${MIN_LENGTH} characters`);
  const expected = key ? digest(key) : null;
  return (req, res, next) => {
    const [, sent] = /^Bearer +(\S+)$/i.exec(req.headers.authorization ?? '') ?? [];
    req.isMonitor = Boolean(sent && expected && timingSafeEqual(digest(sent), expected)); // same time however much matches
    req.hasWrongKey = Boolean(sent) && !req.isMonitor;
    next();
  };
}

/** A wrong key is an error: treated as a public call, a misconfigured monitor would go unnoticed until it was refused. */
export function refuseWrongKey(req, res, next) {
  if (req.hasWrongKey) return res.status(401).json({ error: 'the monitor key is wrong, or MONITOR_KEY is not set on this server' });
  next();
}
