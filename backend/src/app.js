import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { rateLimit } from 'express-rate-limit';
import { identifyMonitor, refuseWrongKey } from './monitorKey.js';
import { setupRoutes } from './routes/index.js';

// The Vite dev server and `vite preview`. In development the UI goes through
// Vite's /api proxy, so these only matter when the browser calls the API directly.
const DEFAULT_CORS_ORIGINS = ['http://localhost:5173', 'http://localhost:4173'];
const DEFAULT_RATE_LIMIT = 60; // requests per client IP per minute
const PEAK_RATE_LIMIT = 6; // of those, peaks: one can take 60 NOAA requests

const list = (value) => value?.split(',').map((s) => s.trim()).filter(Boolean);

/**
 * Config (backend/.env):
 *   CORS_ORIGINS      Comma-separated origins allowed to call the API from a browser,
 *                     e.g. https://water.example.com. Defaults to the local Vite servers.
 *   RATE_LIMIT        Requests per client IP per minute (default 60; 0 turns it off).
 *   MONITOR_KEY       Secret of 32+ characters the deals repo's monitor sends as
 *                     `Authorization: Bearer <key>`. Its calls skip the per-minute limits
 *                     and get peak slots nobody else can use.
 *   TRUST_PROXY       Set when running behind a load balancer or reverse proxy, so the
 *                     limit applies to the real client IP. Express `trust proxy` value:
 *                     a hop count (e.g. 1) or the proxy's IPs/subnets.
 */
export function buildApp({ env = process.env } = {}) {
  const app = express();

  if (env.TRUST_PROXY) {
    const hops = Number(env.TRUST_PROXY);
    app.set('trust proxy', Number.isInteger(hops) ? hops : env.TRUST_PROXY);
  }

  app.use(helmet());
  app.use(cors({ origin: list(env.CORS_ORIGINS) ?? DEFAULT_CORS_ORIGINS }));

  const limit = Number(env.RATE_LIMIT ?? DEFAULT_RATE_LIMIT);
  if (!Number.isFinite(limit) || limit < 0) throw new Error('RATE_LIMIT must be a number of requests per minute, 0 or more');
  app.use(identifyMonitor(env.MONITOR_KEY));
  if (limit > 0) {
    const perMinute = (max, what) => rateLimit({
      windowMs: 60 * 1000,
      limit: max,
      standardHeaders: 'draft-7',
      legacyHeaders: false,
      skip: (req) => req.path === '/health' || req.isMonitor, // load balancer checks shouldn't use up the quota
      message: { error: `too many ${what}: the limit is ${max} per minute` },
    });
    app.use(perMinute(limit, 'requests'));
    app.use('/stations/:id/peak', perMinute(Math.min(limit, PEAK_RATE_LIMIT), 'peak requests'));
  }
  app.use(refuseWrongKey); // after the limits, so keys can't be guessed quickly

  app.use(express.json());
  app.use(express.urlencoded({ extended: true }));

  setupRoutes(app);

  return app;
}

export default buildApp;
