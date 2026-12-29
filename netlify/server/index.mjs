// Netlify Server entry for LadderLab.
// Exports the existing Node HTTP server (JSON API + SSE stream) without calling listen().
// Static dashboard files are published separately from `public/` (see netlify.toml), so the
// server only claims /api/* and leaves everything else to Netlify's CDN.
import { createApp } from '../../src/app.js';

const seedEnv = process.env.SEED === undefined || process.env.SEED === '' ? undefined : Number(process.env.SEED);
const SEED = Number.isFinite(seedEnv) && seedEnv >= 0 ? Math.floor(seedEnv) : undefined;

const app = createApp({ autoStart: true, seed: SEED });

export const config = { path: '/api/*' };

export default app.server;
