import { createApp } from './app.js';

const PORT = Number(process.env.PORT) || 4173;
const HOST = process.env.HOST || '127.0.0.1';
const seedEnv = process.env.SEED === undefined || process.env.SEED === '' ? undefined : Number(process.env.SEED);
const SEED = Number.isFinite(seedEnv) && seedEnv >= 0 ? Math.floor(seedEnv) : undefined;

const app = createApp({ autoStart: true, seed: SEED });
app.server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`Port ${PORT} is already in use. Set PORT to another value, e.g. PORT=4174 node src/server.js`);
  } else {
    console.error('Server error:', err);
  }
  process.exit(1);
});

app.server.listen(PORT, HOST, () => {
  console.log('');
  console.log('  LADDERLAB · MM testnet (local simulation only)');
  console.log(`  Dashboard  http://${HOST}:${PORT}`);
  console.log('  Pair       TST/USDT · simulated venue · no exchange or third-party connections');
  console.log('  Press Ctrl+C to stop');
  console.log('');
});

function shutdown() {
  app.stop();
  app.server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1000).unref();
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
