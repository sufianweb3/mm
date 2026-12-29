import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/app.js';

async function withApp(fn) {
  const app = createApp({ autoStart: false });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const post = async (body) => {
    const res = await fetch(`${base}/api/control`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
  };
  try {
    await fn({ app, base, post });
  } finally {
    app.stop();
    await new Promise((resolve) => app.server.close(resolve));
  }
}

test('api: state, health, meta and static shell are served with security headers', async () => {
  await withApp(async ({ base }) => {
    const health = await fetch(`${base}/api/health`);
    assert.equal(health.status, 200);
    const hj = await health.json();
    assert.equal(hj.ok, true);
    assert.equal(hj.running, true);
    assert.equal(hj.speed, 1);
    assert.ok(hj.simTimeMs >= 100);
    assert.equal(health.headers.get('x-content-type-options'), 'nosniff');
    assert.ok(health.headers.get('content-security-policy').includes("default-src 'self'"));

    const stateRes = await fetch(`${base}/api/state`);
    assert.equal(stateRes.status, 200);
    assert.equal(stateRes.headers.get('cache-control'), 'no-store');
    const s = await stateRes.json();
    assert.equal(s.session.pair, 'TST/USDT');
    assert.equal(s.session.initialPrice, 1);
    assert.ok(s.bot.counts.open > 0);
    assert.ok(Array.isArray(s.candles) && s.candles.length >= 1);
    assert.equal(s.speed, 1);
    assert.equal(s.running, true);

    const meta = await (await fetch(`${base}/api/meta`)).json();
    assert.equal(meta.scenarios.length, 7);
    assert.equal(meta.pair.symbol, 'TST/USDT');
    assert.ok(meta.editableConfig.includes('cleanupEnabled'));

    const page = await fetch(`${base}/`);
    assert.equal(page.status, 200);
    assert.match(page.headers.get('content-type'), /text\/html/);
    assert.match(await page.text(), /LADDERLAB/i);

    const shared = await fetch(`${base}/shared/scenarios.js`);
    assert.equal(shared.status, 200);
    assert.match(shared.headers.get('content-type'), /javascript/);
  });
});

test('api: scenario, speed, sim pause and reset controls', async () => {
  await withApp(async ({ app, base, post }) => {
    let r = await post({ action: 'scenario', name: 'pump', intensity: 1.2 });
    assert.equal(r.status, 200);
    assert.equal(r.body.ok, true);
    assert.equal(r.body.state.scenario.active, true);
    assert.equal(r.body.state.scenario.id, 'pump');
    assert.equal(r.body.state.scenario.intensity, 1.2);

    r = await post({ action: 'scenario', name: 'natural' });
    assert.equal(r.body.state.scenario.active, false);
    r = await post({ action: 'scenario', name: 'not-a-scenario' });
    assert.equal(r.status, 400);
    assert.equal(r.body.ok, false);

    r = await post({ action: 'speed', speed: 4 });
    assert.equal(r.status, 200);
    assert.equal(r.body.state.speed, 4);
    assert.equal((await post({ action: 'speed', speed: 3 })).status, 400);

    r = await post({ action: 'pause-sim', paused: true });
    assert.equal(r.body.state.running, false);
    const tBefore = app.getSim().t;
    app.tickOnce();
    assert.equal(app.getSim().t, tBefore, 'paused simulation must not advance');
    r = await post({ action: 'pause-sim', paused: false });
    assert.equal(r.body.state.running, true);
    app.tickOnce();
    assert.equal(app.getSim().t, tBefore + 4 * 100, 'speed 4 advances four 100ms ticks per scheduler tick');

    r = await post({ action: 'auto-stress', enabled: true });
    assert.equal(r.body.state.scenario.autoStress, true);

    r = await post({ action: 'reset', seed: 777 });
    assert.equal(r.status, 200);
    assert.equal(r.body.seed, 777);
    assert.equal(r.body.state.session.seed, 777);
    assert.equal(r.body.state.speed, 1);
    assert.equal(r.body.state.scenario.autoStress, false);
    assert.equal(r.body.state.session.t, 100);
    assert.equal((await post({ action: 'reset', seed: -5 })).status, 400);
  });
});

test('api: bot pause, kill, rearm and live parameter configuration', async () => {
  await withApp(async ({ app, post }) => {
    let r = await post({ action: 'bot-pause', paused: true });
    assert.equal(r.body.state.bot.state, 'PAUSED');
    assert.equal(r.body.state.bot.counts.open, 0);
    assert.equal(app.getSim().book.countOwner('mm'), 0);
    r = await post({ action: 'bot-pause', paused: false });
    assert.equal(r.body.state.bot.state, 'ACTIVE');
    assert.ok(r.body.state.bot.counts.open > 0);

    r = await post({ action: 'bot-kill' });
    assert.equal(r.body.state.bot.state, 'KILLED');
    assert.equal(r.body.state.bot.locked, true);
    assert.equal(app.getSim().book.countOwner('mm'), 0);
    r = await post({ action: 'bot-pause', paused: false });
    assert.equal(r.body.state.bot.state, 'KILLED');
    r = await post({ action: 'bot-rearm' });
    assert.equal(r.body.state.bot.state, 'ACTIVE');
    assert.ok(r.body.state.bot.counts.open > 0);

    r = await post({ action: 'configure', config: { targetSpreadBps: 46, cleanupEnabled: false, levels: 3, bogus: 5 } });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.changed.sort(), ['cleanupEnabled', 'levels', 'targetSpreadBps'].sort());
    assert.equal(r.body.state.bot.params.targetSpreadBps, 46);
    assert.equal(r.body.state.bot.params.levels, 3);
    assert.equal(r.body.state.bot.counts.base, 6);
    assert.equal(r.body.state.bot.counts.cleanup, 0);

    // Re-sending the full form with no real changes must report zero changes.
    const same = await post({ action: 'configure', config: { targetSpreadBps: 46, cleanupEnabled: false, levels: 3 } });
    assert.deepEqual(same.body.changed, []);

    r = await post({ action: 'configure', config: { targetSpreadBps: 99999, levels: 99, breakerAction: 'nonsense', spreadSlaBps: 1 } });
    assert.equal(r.body.state.bot.params.targetSpreadBps, 500);
    assert.equal(r.body.state.bot.params.levels, 8);
    assert.equal(r.body.state.bot.params.breakerAction, 'widen');
    assert.equal(r.body.state.bot.params.spreadSlaBps, 500);
  });
});

test('api: validation, unknown routes and path traversal are rejected', async () => {
  await withApp(async ({ base, post }) => {
    assert.equal((await post({ action: 'does-not-exist' })).status, 400);
    assert.equal((await post({ action: 'configure', config: 'nope' })).status, 200); // empty patch, harmless

    const badJson = await fetch(`${base}/api/control`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{oops',
    });
    assert.equal(badJson.status, 400);
    const arrayBody = await fetch(`${base}/api/control`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '[1,2]',
    });
    assert.equal(arrayBody.status, 400);

    assert.equal((await fetch(`${base}/api/nope`)).status, 404);
    assert.equal((await fetch(`${base}/api/state`, { method: 'POST' })).status, 404);
    const traversal = await fetch(`${base}/..%2f..%2fpackage.json`);
    assert.ok([403, 404].includes(traversal.status));
    assert.doesNotMatch(await traversal.text(), /ladderlab-mm-testnet/);
    const missing = await fetch(`${base}/missing-file.js`);
    assert.equal(missing.status, 404);
  });
});

test('api: SSE stream sends an initial state event and cleans up on disconnect', async () => {
  await withApp(async ({ app, base }) => {
    const ac = new AbortController();
    const res = await fetch(`${base}/api/stream`, { signal: ac.signal });
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /text\/event-stream/);
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    while (!buf.includes('event: state\ndata: ')) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
    }
    const line = buf.split('\n').find((l) => l.startsWith('data: '));
    assert.ok(line, 'SSE data line present');
    const payload = JSON.parse(line.slice(6));
    assert.equal(payload.session.pair, 'TST/USDT');
    assert.ok(payload.bot.counts.open > 0);
    assert.equal(app.runtime.clients.size, 1);

    ac.abort();
    await reader.cancel().catch(() => {});
    const deadline = Date.now() + 2000;
    while (app.runtime.clients.size > 0 && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 20));
    }
    assert.equal(app.runtime.clients.size, 0);
  });
});
