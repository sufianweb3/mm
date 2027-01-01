# LadderLab — lite local market-making testnet

A small, self-contained market-making lab for testing the base tech under live, simulated
market conditions. It runs **one pair (`TST/USDT`) on a simulated venue**, with a browser
dashboard, real-time pump/dump/spike scenarios, risk guards, a post-only "chart cleanup"
ladder and the full compliant V1 feature set (strategy overlays, four-scope kill switch,
watchdog, audit trail, simulated API-key vault, simulated Telegram outbox, reports, templates
and mock billing). An optional **Testnet** view adds real market conditions: it sends real
swaps against test token pools on Ethereum Sepolia, BNB Smart Chain Testnet and Solana devnet,
and can make the bot's fair value follow the real pool price.

- **Zero npm dependencies.** Node.js ESM, built-in HTTP/SSE server, vanilla JS/SVG dashboard.
- **Simulated venue by default; real testnets are opt-in.** The bot's orders, fills, PnL,
  API keys, alerts, billing and reports are simulated inside the same Node process — no real
  exchange adapter, mainnet keys, withdrawals, KMS, database or third-party services. The only
  real-network surface is the separate **Testnet** panel: real transactions on public testnets
  only, signed by throwaway testnet-only wallets, using public testnet RPCs. See
  [Real testnet market conditions (opt-in)](#real-testnet-market-conditions-opt-in).
- **No fake volume.** The bot never trades with itself (`selfTradePolicy: 'PREVENT'`); see
  [Chart cleanup](#chart-cleanup) and [TWAP / VWAP execution](#twap--vwap-execution). Testnet
  swaps are operator-triggered actions on an external test pool, not bot volume.

## Quick start

Requires Node.js 20 or newer (developed and tested on Node 26.13). There is nothing to install.

```powershell
node src/server.js
# open http://127.0.0.1:4173
```

```powershell
node --test          # engine + V1 + platform + testnet + HTTP/SSE tests (63 tests, offline)
```

Options:

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `4173` | Local dashboard/API port |
| `HOST` | `127.0.0.1` | Bind address (keep it on loopback for a lab) |
| `SEED` | random | Optional non-negative seed for a reproducible first session |
| `TESTNET_*` / RPC vars | unset | Optional testnet-only signer keys / RPC overrides for the Testnet panel (see [Real testnet market conditions](#real-testnet-market-conditions-opt-in)) |

`npm start` / `npm test` work too if your npm scripts are enabled; `node src/server.js` needs no
package-manager setup. Without `SEED` the server picks a random seed per process. Press **Reset**
for a fresh random seed, or pass `{ "action": "reset", "seed": 42 }` to `/api/control` to restart a
deterministic session (the current seed is shown in the footer and `/api/state`).

```powershell
$env:SEED = 42; node src/server.js    # reproducible session
```

## What is in the lab

| Area | Included |
| --- | --- |
| Market | One simulated pair, `TST/USDT`, fair-value random walk with weak mean reversion, a patchy external book and aggressive external taker flow; optional simulated 3-venue reference index feed |
| Scenarios | `natural`, `pump`, `dump`, `spike_up`, `spike_down`, `whipsaw`, `flash_crash` — triggerable live with 50–200% intensity, plus periodic auto-stress |
| Strategy | Symmetric post-only ladder (`levels` per side), inventory skew, balance-clipped sizes, chart cleanup gap-filler orders; V1 overlays: depth shaper, reference price sync, Exchange-KPI controller, TWAP/VWAP sell & buy tickets |
| Risk | Volatility circuit breaker (widen or pause), price-band guard (`halt` / `widen` / `one_sided`), inventory one-sided guard, data-freshness and reference guards, daily drawdown latch, pre-trade + notional limits, operator pause, four-scope latched kill switch, local dead-man's switch watchdog, self-trade prevention |
| Portfolio | Average-cost ledger with realized/unrealized PnL, fees, edge vs fair, PnL attribution (spread/edge, inventory mark, fees), net tokens bought/sold, TWAP slippage vs arrival/VWAP, equity curve |
| Dashboard | Overview (existing charts, scenarios, book view, fills, portfolio, bot/guards, inventory, event log), Market view, Bots & automation (overlays, TWAP ticket, kill matrix, fault drills, watchdog), Inventory, Reports (weekly/monthly CSV + printable HTML, audit log), API keys, Settings (templates, alert routing, billing/affiliate, band-change signing) |
| KPIs | Quote uptime, spread SLA uptime, depth within ±1% / ±2% / ±5% (total and own share), 24h volume + own share, Exchange-KPI status (`green`/`amber`/`red`), cross-venue parity-style deviation, spread, fills, net flow |
| Platform (simulated) | Trade-only IP-whitelisted API key onboarding with envelope-encrypted secret vault (local simulated KMS), simulated Telegram outbox + bot commands + digest + routing, setup wizard templates, mock billing plans/invoices + 20% recurring affiliate attribution, append-only audit log |
| Testnet (opt-in, real) | Real `LLT` test token + constant-product pool on Ethereum Sepolia, BNB Smart Chain Testnet and Solana devnet; live reserves/price, real buy/sell swaps with explorer links, swap history, and a bot real-price bridge (`testnet-swap`, `testnet-sync`, `GET /api/testnet`) |

### Scenarios

All scenarios start from the current fair value. `durationMs` is simulated time.

| Scenario | Duration | What it does |
| --- | --- | --- |
| Natural | — | Baseline two-way flow; clears any active shock |
| Pump | 16 s | Aggressive buys lift fair roughly 9–11%; asks thin out; liquidity recovers |
| Dump | 16 s | Aggressive sells press fair roughly 9–11% lower; bids pull back |
| Spike up | 9 s | Fast +9%-ish upside wick in about a second, then mean-reverts |
| Spike down | 9 s | Fast −9%-ish downside wick, then snaps back |
| Whipsaw | 18 s | Repeated two-way swings through thin books; keeps the breaker engaged |
| Flash crash | 20 s | ~28% collapse that breaches the ±22% price band; quotes halt until fair recovers into range (ends ~16.5% below the start fair) |

**Intensity** scales the price move and implied flow (50%–200%, clamped to 25%–200% by the
engine; duration is unchanged). **Auto stress** fires a random stress scenario every 6–9 s after
arming and then every 14–24 s after each scenario ends.

### Defaults

| Parameter | Default |
| --- | --- |
| Session | Starting fair `1.0000`, 10,000 TST + 10,000 USDT, fee 2 bps, tick 100 ms, 1 s candles |
| Quoting | Target spread 30 bps, 4 levels/side, 20 bps spacing, 90 TST base size, 700 ms refresh, 6 bps reprice threshold |
| Inventory | Target 50% token weight, max deviation ±25 pp, skew strength 60% (reservation shift up to 16 bps × 60% = 9.6 bps) |
| Chart cleanup | Enabled, range 240 bps from mid, 60 TST per order, gap mesh at half the level spacing (10 bps) |
| Price band | ±22% around the session anchor (`0.7800–1.2200`), `bandAction: halt` (also `widen` / `one_sided`) |
| Volatility breaker | 140 bps absolute move over a rolling 2 s window, widen mode 2.5× spread / 0.5× size, 5 s cooldown (extends while the move persists) |
| Caps | Max 48 open MM orders, post-only guard against external top of book, self-trade policy `PREVENT` |
| Pre-trade limits | Max order notional $2,500, max total open notional $60,000, max notional per minute $300,000, daily drawdown latch 15% |
| Data guards | Book/data stale after 3,000 ms, max clock skew 1,000 ms, reference feed stale after 3,000 ms |
| Depth shaper | Off by default; targets ±1% $500, ±2% $1,600, ±5% $4,500, 50/50 bid/ask split, max size multiplier 3× |
| Reference sync | Off by default; follows the simulated index by 10% of the gap per tick, 2 bps noise, max deviation guard 80 bps |
| Exchange-KPI rules | Simulated venue thresholds: quoted spread ≤ 200 bps, own depth ±2% ≥ $2,500, 24h volume ≥ $50,000; warn at 80%; tighten cap 50%, depth boost cap 100%; controller off by default |
| TWAP defaults | Sell 500 TST (or buy 500 USDT), 60 s duration, max 25% of external volume, daily cap $25,000, pause on 3% drop, no limit price |

## V1 capabilities

V1 extends the base lab with the remaining features from the blueprint. Everything below runs
inside the same local simulation — there are no external connections and no real money. The one
real-network exception is the opt-in **Testnet** panel described under
[Real testnet market conditions (opt-in)](#real-testnet-market-conditions-opt-in): it only talks
to public testnets with throwaway testnet wallets, while the simulated venue remains the default.

### Strategy overlays

All overlays live inside the risk wrapper: kill switch, pause, data/reference guards, price
band, drawdown latch, volatility breaker, inventory guard, balances and pre-trade limits still
win. Each overlay can be toggled from the **Bots** view or the parameters API.

- **Depth shaper** (`depthShaperEnabled`) — scales quote sizes so resting own notional inside
  ±1% / ±2% / ±5% of fair moves toward the USDT targets (`depthTarget1Pct`,
  `depthTarget2Pct`, `depthTarget5Pct`). `depthSideRatioPct` splits each target between bids
  and asks; `depthMaxSizeMult` caps the size multiplier per order (orders are also clipped to
  `maxOrderNotional`). Per-band own depth, external depth, total and own share are in
  `snapshot.metrics.depthBands`; the shaper's current multipliers are in
  `snapshot.bot.meta.depthShaper`.
- **Reference price sync** (`referenceSyncEnabled`) — a simulated 3-venue index feed tracks
  fair value, closing `referenceFollowSpeedPct` of the gap per 100 ms tick with
  `referenceNoiseBps` of noise. When enabled the ladder is centred on the reference price
  instead of raw fair. Guards: a reference older than `referenceStaleMs` or a `|reference − fair|`
  deviation above `referenceMaxDeviationBps` halts quoting, and pre-trade checks reject orders
  too far from the reference (`referenceDistance`). Feed faults can be injected live from the
  Bots view / API (`wsDown`, `staleBook`, `staleReference`, `clockSkewMs`).
- **Price-band guard** — fair outside ±`priceBandPct` of the session anchor triggers
  `bandAction`:
  - `halt` — all MM orders cancelled, state `HALTED` until fair re-enters the band;
  - `widen` — state `WIDENED` like the breaker (wider spread, smaller size, cleanup off);
  - `one_sided` — the ladder keeps quoting only the side that would reduce risk: above the
    ceiling asks only (no bids), below the floor bids only (no asks).

  **Client-signed band changes only:** any config patch that touches `priceBandPct` or
  `bandAction` — through `configure`, `apply-template` or `reset` with `config` — must carry
  `bandSignature: { nonce, mac }`, an HMAC-SHA256 over
  `band-change:v1:<tenant>:<nonce>:<JSON of the guarded keys present, sorted>` using the
  simulated client key exposed by `/api/meta` → `bandAuth`. Nonces are single-use with a
  15-minute expiry (replays are rejected). Missing, malformed, mismatched or replayed
  signatures return HTTP `403` and write `config.band.rejected` to the audit log; accepted
  changes write `config.band.signed` with actor `client`. The browser signs with WebCrypto
  (`src/shared/bandSign.js`); see [Band signing example](#band-signing-example).
- **TWAP / VWAP execution** (`twap-start`, `twap-cancel`, TWAP ticket on the Bots view):
  - **Sell ticket** — total quantity (TST), duration, max % of volume, optional minimum price,
    daily cap (USDT notional per simulated day), pause on drop > X% from job start.
  - **Buy ticket** — total USDT notional, duration, max % of volume, optional max price, daily
    cap.
  - One passive **post-only** child order per active job (tag `twap`, `jobId`). A buy child is
    priced one tick below the external best ask (or at the external best bid when there is no
    ask), capped by the max price; a sell child is priced one tick above the external best bid
    (or at the external best ask when there is no bid), floored by the min price — never
    crossing the external book. Children can only be filled by simulated external taker flow —
    the engine never self-trades.
  - Participation cap counts **only external prints**: own filled quantity ≤
    `pct / (1 − pct) × external volume` over the job's life. The child is cancelled while the
    cap is exhausted and re-posted when external flow creates room.
  - The duration clock pauses while the job is paused by risk, by the drop trigger or by the
    daily cap; the daily cap resets each simulated day. A job ends as `completed`, `expired`
    or `cancelled`.
  - Slippage vs the job's arrival price and vs the market VWAP of external prints during the
    job is tracked in the snapshot (`slippage.arrivalBps`, `slippage.vwapBps`; positive means
    favourable for the client, i.e. sold above / bought below the benchmark).
- **Exchange-KPI controller** (`kpiControllerEnabled`) — compares the venue's simulated rules
  (quoted spread ≤ `kpiRuleMaxSpreadBps`, own depth ±2% ≥ `kpiRuleMinDepth2Pct`, 24h volume ≥
  `kpiRuleMinVolume24h`) and shows `green` / `amber` / `red` per rule and overall. When enabled
  it may only **tighten** the spread target (down to `kpiTightenMaxPct`) and **grow** order
  size (up to `kpiDepthBoostMaxPct`) within existing guardrails. It never fabricates volume —
  the volume rule can only be met by real simulated external flow.

### Risk, safety and audit

- **Pre-trade checks** (`OrderManager` / `RiskEngine.preTrade`) — every order must pass size,
  tick, lot, positive notional, `maxOrderNotional`, price band and reference-distance checks,
  plus a self-crossing check; rejects are counted (`rejected*` counters in `snapshot.bot.counts`).
- **Per-bot limits** — max open orders, max order notional, max total open notional, max
  notional placed per minute, daily drawdown latch (peak-to-trough equity until rearm).
- **Data guards** — quotes halt when the feed is marked down, the book is stale beyond
  `dataStaleMs`, the reference feed is stale, or clock skew exceeds `maxClockSkewMs`.
- **Four-level kill switch** — `kill-switch` with `scope: 'bot' | 'token' | 'tenant' | 'global'`.
  Every scope cancels all MM orders then latches the bot in `KILLED`; scopes stack and each is
  rearmed individually (`rearm-switch` with a scope, or `all`). Legacy `bot-kill` engages the
  `bot` scope; `bot-rearm` clears all scopes (equivalent to `rearm-switch` with `all`) and the
  operator pause, and clears the drawdown latch when all scopes are rearmed.
- **Dead-man's switch / watchdog (local)** — the app-level heartbeat is refreshed on every
  engine tick; a separate interval calls `checkWatchdog()`. If the heartbeat is older than
  1.5 s (or a fault drill is armed) the watchdog performs a cancel-all exactly once, logs and
  audits `watchdog.cancel-all`, and freezes the engine sim until the fault is cleared
  (`watchdog-fault { enabled: false }`, or the Restore button) so the bot cannot immediately
  re-quote. While frozen, heartbeats are withheld and the engine does not step. The
  `watchdog-fault { enabled: true, immediate: true }` drill fires the cancel-all at once.
- **Append-only audit log** (`src/engine/audit.js`) — who / what / target / before / after for
  orders (buffered into compact `order.batch` entries about once per second), fills, config and
  band changes, templates, kill/rearm, bot pause/resume, feed faults, TWAP start/cancel,
  watchdog actions, API-key lifecycle, alert settings/reads/digest/commands, billing and
  affiliate attribution. Newest first via `GET /api/audit?limit=&type=`; memory is bounded
  (about 5,000 entries, trimmed in batches) and the log survives simulation resets. Like all
  other state it lives in memory and starts fresh when the server process restarts.

### Simulated platform services

- **API key onboarding (simulated venue)** — add a key with label, venue, API key string,
  secret, permissions and whitelisted IPs. Permissions are restricted to `trade` / `read`;
  `withdraw` / `transfer` or other dangerous permissions are rejected before storage and
  audited as `key.add.rejected`. The secret is sealed with AES-256-GCM envelope encryption: a
  fresh data key per secret is wrapped by a local simulated KMS master key
  (`src/platform/vault.js`). Only a short key prefix is ever displayed or returned. Keys start
  `pending_test`; a signed test request from a whitelisted egress IP (`203.0.113.10` trading
  host, `203.0.113.20` watchdog/API host) activates the key. Rotate issues a new data key and
  re-seals the secret (back to `pending_test`); revoke wipes the wrapped key (terminal state).
  Every step writes audit entries and alerts; snapshots never contain secrets.
- **Simulated Telegram outbox** — risk/key/billing/config events, command replies and digests
  are delivered to an in-app outbox (`snapshot.platform.alerts`, unread badge on the Settings
  tab). Routing settings (`alert-settings`): linked toggle, chat id and which categories go to
  the outbox (`risk`, `fills`, `digest`, `keyEvents`, `reports`). Simulated bot commands
  (`alert-command`): `/help`, `/status`, `/pause`, `/resume`, `/kill <bot|token|tenant|global>`,
  `/rearm [scope|all]`, `/twap cancel <id>`. `alert-digest` posts a daily digest; `alert-read`
  marks the outbox read. Nothing leaves the process.
- **Reports** — weekly and monthly reports rendered server-side from a live snapshot as CSV
  (`/api/reports/weekly.csv`, `/api/reports/monthly.csv`) and printable, script-free HTML
  (`/api/reports/weekly.html`, `/api/reports/monthly.html`) with print CSS. No PDF library.
- **Setup wizard templates** — six vetted templates (`balanced`, `depth_boost`,
  `reference_sync`, `defensive`, `treasury_twap`, `buyback_twap`) in `src/shared/templates.js`.
  Applying one patches only editable keys, logs `template.apply`, and for the TWAP templates
  returns a pre-filled ticket that opens the TWAP form — it never auto-starts a job.
- **Mock billing + affiliate** — three plans (`self-serve` $299, `managed-starter` $2,500/mo
  with a 3-month minimum, `managed-growth` $5,000/mo), mock invoices, and a simulated
  `billing-pay` that marks the invoice paid and credits a **20% recurring affiliate
  commission** to the attributed partner code (`affiliate-set`). No payment provider is called.

### Metrics added in V1

The snapshot keeps the original metrics and adds `depthBands` (total and own USDT plus own
share for ±1% / ±2% / ±5%), `volume24h` (total quote volume, own quote volume, own share),
`netFlow` (`boughtQty`, `soldQty`, `netTokensBought`, TWAP buy/sell quantities and notional),
`pnlAttribution` (`spreadCapture` = edge vs fair, `fees`, `inventoryMtm`, `total`), per-job
TWAP `slippage` (arrival bps, VWAP bps, average fill, market VWAP, participation, cap),
cumulative `quoteUptimePct` / `spreadUptimePct`, `crossVenueParity` (reference vs fair gap in
bps) and `kpi` status/controller state.

## How it works

Every 100 ms of simulated time (`src/engine/simulation.js` → `step()`):

1. **Scenario / fair value / reference feed** — the scenario keyframes (or the natural random
   walk) produce the next fair value and market modifiers: price offset, external liquidity,
   flow bias, flow multiplier, spread multiplier, volatility multiplier. The simulated
   reference index follows fair (subject to injected feed faults).
2. **External book** — a background book around fair is rebuilt when stale or when fair/liquidity
   moved. Its density is deliberately patchy even in calm markets, leaving gaps for cleanup.
3. **External flow** — simulated external takers send market orders that match against whatever
   rests in the book, external or MM. Most are small, with an occasional larger sweep (a fat
   tail of order flow) that walks several levels. Every trade, including MM fills, is printed
   from these external takers; external print volume is what the TWAP participation cap counts.
4. **Candles & risk** — the 1 s candle is marked at fair; the risk engine evaluates the
   volatility breaker, price band (halt/widen/one-sided), inventory guard, data/reference guards
   and daily drawdown latch, producing the effective bot state.
5. **Strategy sync** — the pure `buildDesiredOrders()` turns the quoting centre (fair or
   reference), risk state, parameters (including depth-shaper and KPI-controller adjustments),
   external book liquidity and balances into desired orders. `OrderManager` reconciles live
   orders against that list (keeps, cancels, places only what changed) with a post-only check,
   notional limits, max-open-order cap and pre-trade checks. TWAP jobs post one separate passive
   child each.
6. **KPIs & equity** — quote uptime / spread SLA / depth bands / 24h volume / cross-venue parity
   are sampled, the Exchange-KPI status is evaluated, and PnL is marked at fair every 500 ms
   (with attribution and net token flow).

Engine state is deterministic for a fixed seed and action sequence, which is what the tests
exercise. The server calls one or more steps per 100 ms timer tick depending on speed (1×/2×/4×/8×)
and sends a snapshot over SSE every 200 ms.

### Bot states

`KILLED` (latched by any kill-switch scope) > `PAUSED` (operator) > `HALTED` (data guard,
reference guard, price band in `halt` mode, daily drawdown latch, or breaker in `pause` mode)
> `WIDENED` (price band in `widen` mode, or breaker in `widen` mode) > `ACTIVE`. Only `ACTIVE`
and `WIDENED` quote; both sides of the base ladder remain enabled in `WIDENED` unless the
inventory guard blocks one. `WIDENED` uses `breakerWidenMult` on the spread, `breakerSizeMult`
on size and suspends cleanup. Band `one_sided` and the inventory guard block a single side
while the state remains `ACTIVE`/`WIDENED`. TWAP children follow the same risk state: no child
is quoted while the bot is not `ACTIVE` (`WIDENED`, `HALTED`, `PAUSED` or `KILLED`), and the
TWAP clock pauses instead of expiring.

### Chart cleanup

"Chart cleanup" here means **filling empty bands of the order book with real, resting post-only
liquidity** (the blueprint's "gap filler / book completeness" feature). It is not trade printing,
volume generation or wash trading.

- The base ladder quotes `levels` levels per side at `levelSpacingBps` apart (default 20 bps)
  starting from half the target spread. Cleanup runs a finer **gap mesh at half that spacing**
  (10 bps) from the base touch out to `cleanupRangeBps` (default ±240 bps from the reservation
  mid). Every mesh point that is not a base level is a gap slot — 19 per side at defaults,
  covering the bands between base levels and beyond the ladder.
- A cleanup order is placed at a gap slot only when the **external book has no liquidity**
  within half a mesh step (5 bps at defaults). When external depth returns to that band, the
  cleanup order is cancelled; the base ladder is never removed because of external depth.
- Cleanup orders are tagged `cleanup`, appear in the book view in amber, and are ordinary
  post-only limit orders: they earn the 2 bps fee like any fill, are clipped to free balances
  and side guards like base orders, and can only be filled when an external taker crosses them.
- Natural flow is mostly small takers that fill the base ladder, plus occasional larger sweeps
  that walk the book through gap orders as well. The engine tests assert that cleanup fills
  actually occur in a natural session, not just that cleanup orders are posted.
- Cleanup is suspended entirely while the bot is `WIDENED`, `HALTED`, `PAUSED` or `KILLED`, and
  disabled when `cleanupEnabled` is false.
- The whole ladder (base + cleanup) is capped by `maxOpenOrders` (48 by default, enough for the
  full default mesh). If `cleanupRangeBps` is set below half the spread plus half a mesh step,
  there are no gap slots and cleanup places nothing.
- There is **no self-trade / wash-volume module**, by design. The only counterparty to an MM fill
  is an external simulated taker; the engine test suite asserts this invariant.

## Risk guards

- **Volatility breaker** — if `|fair move|` over the rolling `volatilityWindowMs` (2 s) is at
  least `volatilityThresholdBps` (140 bps), the breaker trips. In `widen` mode quotes stay on at
  wider spreads and smaller size with cleanup suspended; in `pause` mode all quotes are cancelled.
  The cooldown (5 s) is extended while the move persists, and the breaker clears automatically
  once cooldown expires. Each trip is counted and shown in the UI.
- **Price band** — fair outside ±`priceBandPct` (22%) of the fixed session anchor cancels MM
  orders according to `bandAction`: `halt` (default, state `HALTED` until fair returns),
  `widen` (state `WIDENED`) or `one_sided` (only the risk-reducing side quotes). Band changes
  are client-signed — see [Strategy overlays](#strategy-overlays).
- **Inventory guard** — token weight (`base × fair / equity`) is kept near 50%. At 75% or above,
  bids are paused; at 25% or below, asks are paused. Within the band the reservation price is
  skewed (up to 9.6 bps at default settings) and the worsening side's size is reduced.
- **Data & reference guards** — `wsDown`, stale book (`dataStaleMs`), stale reference feed
  (`referenceStaleMs`), clock skew above `maxClockSkewMs`, or reference deviation above
  `referenceMaxDeviationBps` all halt quoting (`HALTED`) and cancel MM orders.
- **Pre-trade & limits** — every order is checked for size/tick/lot, notional limits, price
  band, reference distance and self-crossing; rejections are counted, never silently clipped
  (the depth shaper clips its own size to `maxOrderNotional` before submission). A daily
  drawdown latch (`maxDailyDrawdownPct`, default 15% from peak equity) halts quoting until
  rearmed.
- **Pause** — operator hold; all MM orders are cancelled until resumed.
- **Kill switch** — four scopes (`bot`, `token`, `tenant`, `global`); any scope latches
  `KILLED`, cancels all MM orders and refuses pause/resume changes until every engaged scope is
  **rearmed**. External orders in the book are untouched.
- **Watchdog (dead-man's switch)** — simulated locally: a missed heartbeat or fault drill
  cancels all MM orders once and freezes the engine until restored (see
  [Risk, safety and audit](#risk-safety-and-audit)).
- **Order safety** — sizes are clipped to free balances including fees; the order manager rejects
  any quote that would cross external liquidity (post-only), cross itself
  (`selfTradePolicy: 'PREVENT'`, always on), exceed `maxOpenOrders` (48) or breach notional
  limits.

Risk guards live in `RiskEngine` / `OrderManager`, outside the strategy: thresholds can be tuned
through the parameters API/dialog, but the guard logic itself is engine-owned.
`priceBandPct` and `bandAction` are changed only through client-signed requests.

## Dashboard

Navigation: **Overview**, **Market**, **Bots**, **Inventory**, **Testnet**, **Reports**,
**API keys**, **Settings**. Market and Inventory jump to the matching sections of the Overview;
Overview is the original live dashboard and keeps all its widgets, charts and IDs. **Testnet** is
the separate opt-in panel for real public-testnet pools, the live pool-price history chart,
the embedded stress report and the bot real-price bridge (see
[Real testnet market conditions](#real-testnet-market-conditions-opt-in)).

**Look and feel** — a soft white / ink theme over a cool studio-grey gradient: a frosted
lavender-white shell, large-radius white cards with soft layered shadows, a pale blue-lavender
chart panel, and near-black (`#0b0c10`) pill controls for active navigation and primary actions.
UI chrome stays monochrome white, black and cool greys; green (`#1fb594` for up/positive) and red
(`#e25a67` for down/negative) are reserved for directional data, amber for cleanup and warnings.
All interface and numeric type is **Satoshi** (weights 400/500/700/900), bundled locally in
`src/web/fonts/` and served by the app itself — no external font CDN or third-party request.
Motion uses short ease-out transitions and subtle press scaling, with hover effects limited to
fine pointers and full `prefers-reduced-motion` / `prefers-reduced-transparency` fallbacks. The
SVG charts in `charts.js` use the same palette.

**Overview** (and Market / Inventory anchors):

- **Header** — pair and `SIMULATED` tag, connection dot, simulated clock, speed selector (1×, 2×,
  4×, 8×), pause/resume simulation, reset session.
- **Stat strip** — fair value and session change, quoted MM spread, quote uptime, spread SLA
  uptime, own depth within ±2% of fair, fill count.
- **Price action** — 1 s candles with fair line, volume, scenario window shading/progress label,
  MM buy/sell fill markers, and a hover crosshair with OHLC, volume and fills for that candle.
- **Market conditions** — click a scenario card to inject it (Natural cancels an active shock),
  intensity slider, auto-stress switch, live progress bar.
- **Book cleanup view** — top 10 levels per side with stacked bars for external (cool-grey), MM
  base (black) and MM cleanup (amber, marked `C`) liquidity, plus cleanup state and gap counts.
- **Fills & tape** — switch between `MM fills` (side, price, qty, base/cleanup tag, edge) and
  `All trades` (taker side, price, qty, counterparty).
- **Portfolio** — total PnL, PnL %, sparkline, equity, realized/unrealized, fees, edge vs fair.
- **MM bot** — state pill and reason, pause/kill/rearm actions, guard checklist (breaker, price
  band, inventory, chart cleanup), base/cleanup order counts and placed/cancelled totals.
- **Inventory** — token weight bar with guard zones and target marker, balances, average cost,
  quote-centre skew.
- **Risk & event log** — newest first: scenario, risk, bot, cleanup and fill events.
- **Strategy overlay tiles** — depth shaper, reference sync, Exchange-KPI controller and
  price-band cards with live values and enable/quick-edit controls (band edits are signed in
  the browser); **extended metrics** (depth bands ±1/2/5% total + own share, 24h volume + own
  share, PnL attribution, net tokens bought/sold, cross-venue parity).
- **Parameters dialog** — edit quoting, cleanup, overlays, guards and KPI parameters live;
  values are clamped to allowed ranges by the server. Band keys are signed client-side; only
  changed keys are sent.

**Bots** — strategy overlay cards, TWAP/VWAP ticket (sell/buy switch, preview, active jobs
with progress and cancel), the 2×2 kill-switch matrix (bot / token / tenant / global),
data-fault drill switches (WS down, stale book, stale reference, clock skew), watchdog status
and drill/restore buttons, and the guard checklist.

**Reports** — live KPI, depth/volume, PnL/TWAP summary tables; weekly and monthly CSV download
links and printable HTML links; the audit log table with action filter and refresh.

**API keys** — onboarding form (label, venue, API key, secret, trade/read permissions,
whitelisted IPs), masked key list with prefix, status, version, last test result and
Test / Rotate / Revoke buttons, egress IP reference and key event alerts. The secret field is
cleared after submit and secrets are never rendered back.

**Settings** — setup-wizard template gallery (applies with a browser-signed band change; TWAP
templates pre-fill the ticket and jump to Bots), band-change signing status, simulated Telegram
link/chat/routing toggles and command chips (`/status`, `/help`, `/pause`, `/resume`, …), alert
outbox with mark-read and digest buttons, mock billing plan selector, invoices with pay
buttons and the affiliate code form with 20% commission summary.

### KPI definitions

| KPI | Definition |
| --- | --- |
| Quote uptime | Share of 100 ms ticks with at least one MM bid and one MM ask resting |
| Spread SLA uptime | Share of ticks that are two-sided and whose quoted MM spread is ≤ `spreadSlaBps` (50 bps) |
| Own depth ±2% | MM notional (price × remaining qty) resting within ±2% of fair, split bid/ask |
| Depth bands ±1/2/5% | Total book notional (external + own) and own notional inside ±1%, ±2%, ±5% of fair per band, plus own share; `depthBands` in the snapshot |
| 24h volume | Rolling 24 h simulated quote volume, own quote volume and own share; measured only from real external-taker fills |
| Exchange-KPI status | Per-rule `green`/`amber`/`red` against the simulated venue thresholds (spread ≤ N bps, own depth ±2% ≥ $, 24h volume ≥ $) and overall status |
| Cross-venue parity | `(fair − reference) / fair` in bps, plus reference age, staleness and deviation guard state |
| Total PnL | `equity − initialEquity`, where equity = USDT balance + TST balance × fair. Equals realized + unrealized PnL at fair |
| Realized PnL | Proceeds minus average cost and fees on the sell side; buy fees are capitalised into average cost, so total fees still reduce total PnL |
| Edge vs fair | Signed `(fair − price) × qty` for buys / `(price − fair) × qty` for sells, accumulated at fill time; fees are reported separately |
| PnL attribution | `spreadCapture` (edge vs fair), `fees` (−fees paid), `inventoryMtm` (inventory mark-to-market) and `total` |
| Net tokens | `netFlow.boughtQty`, `soldQty` and `netTokensBought = boughtQty − soldQty` (base units), plus TWAP buy/sell quantities |
| TWAP slippage | Per job: `slippage.arrivalBps` (avg fill vs arrival), `slippage.vwapBps` (avg fill vs market VWAP), `marketVwap`, `avgFillPrice`, `participationPct`, `capQty` |

PnL in a trending scenario is dominated by inventory mark-to-market. For example, a pump leaves
the bot long TST, so total PnL rises mainly from the mark, while realized PnL and edge vs fair
show the much smaller spread capture.

## Real testnet market conditions (opt-in)

The **Testnet** view is a separate, opt-in extension on top of the simulated lab. It deploys a
throwaway test token (`LLT`, "LadderLab Test Token") and a simple constant-product pool on three
public testnets, executes real buy/sell swaps from the browser, and can feed the real pool price
into the simulation so the bot reacts to live testnet market conditions.

**Safety boundary.** Only public testnets are used — there are no mainnet endpoints, no real
value, no withdrawals and no admin keys in the pool contract. All signers are throwaway
testnet-only wallets stored in the git-ignored `.testnet/wallets.json` (or supplied through
`TESTNET_*` environment variables); private keys are never sent to the browser, written to the
audit log, or included in `src/testnet/deployments.*`. Hosted/serverless runtimes never read local
wallet files and the hosted server bundle does not include `.testnet/` — hosted swaps only work
when testnet-only signer env vars are configured explicitly. Without a signer (for example on the
hosted Netlify deployment with no signer env vars), the panel still shows live prices/reserves
and deployment links but swaps return a clear "no signer on this server" error. The simulated venue and all V1 platform services remain local simulations; this panel is
the only code path that sends real transactions.

### Deployments (public addresses only)

| Chain | Native | Token `LLT` | Pool / vault | Initial liquidity | Setup transactions |
| --- | --- | --- | --- | --- | --- |
| Ethereum Sepolia (11155111) | ETH | `0x7ebb891a96717c66a6aae61986726a7204eab3e6` | MiniPool `0x6d04c713b87e29e4c8e84cb9dc0720211a4ae4b1` | 20,000 LLT / 0.01 ETH | deploy token, pool, approve, add liquidity |
| BNB Smart Chain Testnet (97) | tBNB | `0x6d04c713b87e29e4c8e84cb9dc0720211a4ae4b1` | MiniPool `0x1b6679a51229dd1e8971507df584be9d2afc4105` | 20,000 LLT / 0.0002 tBNB | deploy token, pool, approve, add liquidity |
| Solana Devnet | SOL | Mint `GUKwhppytCZGNkgcn36kgfc6CX7XiRPjuUaicqM5PnxC` (6 decimals) | Vault `HFqoDnTEvYQudftjBfGERuP2QtdudgrH9QCuHcB62SQT` | 20,000 LLT / 0.0196704 SOL | create mint, token accounts, mint supply, fund vault |

Full addresses, token accounts and transaction hashes live in `src/testnet/deployments.json` (and
the embedded module `src/testnet/deployments.js`, which keeps hosted server bundles working
without filesystem reads). Both files contain public data only.

- **EVM contracts** — `contracts/TestToken.sol` is a minimal fixed-supply ERC-20-style token;
  `contracts/MiniPool.sol` is an `x*y=k` pool with a 30 bps fee, no owner/admin functions and
  `swapNativeForToken` / `swapTokenForNative` entry points. They were compiled once with a
  temporary `solc@0.8.24` under `.testnet/solc` and the ABI + bytecode are embedded in
  `src/testnet/evm/artifacts.js`; nothing is fetched at runtime.
- **Zero-dependency clients** — `src/testnet/evm.js` implements keccak-256, secp256k1 signing
  (RFC 6979), RLP + legacy EIP-155 transaction encoding, ABI encode/decode, RPC failover and
  receipt waiting. `src/testnet/solana.js` implements ed25519 signing, base58, legacy Solana
  transaction compilation, SPL Token instructions and a scripted liquidity vault (atomic
  SOL↔LLT instruction sets signed by the main and vault keypairs) — no custom on-chain program
  is deployed.
- **Testnet-only signer config** — `.testnet/wallets.json` is generated by
  `node scripts/testnet/generate-wallets.mjs` and ignored by git. Overrides:
  `TESTNET_EVM_PRIVATE_KEY` (shared EVM key), `TESTNET_SEPOLIA_PRIVATE_KEY`,
  `TESTNET_BSC_PRIVATE_KEY`, `TESTNET_SOLANA_SECRET_KEY`, `TESTNET_SOLANA_VAULT_SECRET_KEY`,
  and RPC overrides `SEPOLIA_RPC_URL`, `BSC_TESTNET_RPC_URL`, `SOLANA_RPC_URL`. Fund the printed
  testnet addresses from the public Sepolia, BSC and Solana faucets. BSC transactions force the
  0.1 gwei testnet gas-price floor.
- **Deploy scripts** — `node scripts/testnet/deploy-evm.mjs` and
  `node scripts/testnet/deploy-solana.mjs` deploy the token + pool and add initial liquidity;
  both are idempotent/resumable and rewrite `src/testnet/deployments.json`, `deployments.js` and
  `.testnet/deployments.json`.
- **Live stress harness (explicit, opt-in)** — `node scripts/testnet/live-stress.mjs` runs real
  swaps on Sepolia, BSC Testnet and Solana devnet, verifies AMM output/reserve/wallet accounting,
  tracks bot fair value, risk guards, audits and hosted read-only behaviour, and writes
  `docs/testnet-stress-results.json`. It is intentionally not named `*-test.mjs`, so
  `node --test` stays offline. Results and verdict are in
  [`docs/TESTNET_STRESS_REPORT.md`](docs/TESTNET_STRESS_REPORT.md), and the same report is
  rendered in the app under **Testnet → Stress report**. After editing the report markdown or
  raw evidence JSON, run `node scripts/testnet/build-web-report.mjs` to regenerate
  `src/shared/testnetReport.js` (headline KPIs, verdict, swap/tx evidence and Markdown).

### Testnet panel

Open the **Testnet** nav item. It has two sub-tabs: **Live pools & chart** and **Stress report**.
On the live tab, each chain card shows live reserves, the native price per LLT, the normalized
index price, explorer links for the token/pool and setup transactions, an impact preview,
quick-size chips, and a buy/sell swap form. `GET /api/testnet` returns the deployment
descriptors plus live reads, swap history (last 60 swaps), bounded per-chain chart history, and
the current sync state.

- **Live pool-price chart** — dependency-free SVG chart above the chain cards with Sepolia / BSC
  Testnet / Solana Devnet tabs, 15m / 1h / all range selectors, a dashed `1.0000` baseline,
  crosshair hover tooltip (timestamp, normalized index, pool price, reserves, source), and
  buy/sell swap markers. History is seeded from the 16 real swaps in the stress-run evidence so
  it survives server restarts and hosted cold starts; every live pool read, 2 s sync poll and
  new swap appends a bounded sample while the server is running. Sample time-series are
  exposed as `chartHistory` on `GET /api/testnet`.
- **Stress report** — the **Stress report** sub-tab renders the full
  `docs/TESTNET_STRESS_REPORT.md` report plus headline KPI cards (verdict PASS, 289/289 checks,
  16/16 real swaps, AMM accounting, bot price tracking, engine/sample stability, offline test
  count) client-side from the generated `src/shared/testnetReport.js`. Links download the
  Markdown (`/api/testnet/report.md`) or fetch the structured JSON (`/api/testnet/report`). The
  swap history list also merges the 16 historical stress-run swaps with the current session's
  swaps (tagged `STRESS` / `SESSION`, newest first, deduplicated by tx hash).

- **Swaps** — `POST /api/control { action: 'testnet-swap', chain, direction, amount }` executes a
  real testnet buy (native in → LLT out) or sell (LLT in → native out) against the pool, waits
  for the receipt, and returns the tx hash, explorer link, amounts and refreshed pool state.
  Public testnet RPCs can lag a few seconds, so the service polls the pool up to 6 × 1.2 s until
  the trade is reflected; Solana devnet reads are batched and retried on rate limits. Swaps are
  audited as `testnet.swap`. Operator-triggered testnet swaps are an external-market test tool,
  not bot volume.
- **Real-price bridge** — `POST /api/control { action: 'testnet-sync', enabled: true, chain }`
  starts polling the chosen pool every 2 s. Its price is normalized to an index:
  `index = priceNativePerToken / initialPriceNative`, so 1.0000 is the initial pool price. While
  enabled, `Simulation.setRealMarket()` overrides the simulated fair value with this index every
  tick, pauses simulated scenarios and auto-stress, and surfaces the feed in
  `snapshot.realMarket` and `snapshot.testnetSync`; the UI shows a `FOLLOWING` badge, live
  readout and highlights the followed chain. A swap on the followed chain refreshes the feed
  immediately. Disabling resumes the normal simulated market; an active feed is re-attached
  across **Reset**. Enable/disable actions are audited as `testnet.sync.enable` /
  `testnet.sync.disable`.

## HTTP API

The server exposes a small JSON API plus SSE. All responses are JSON except static files and the
event stream. Security headers (`nosniff`, `no-referrer`, CSP, `X-Frame-Options: DENY`) are set on
every response.

| Method & path | Purpose |
| --- | --- |
| `GET /` | Dashboard (`src/web/index.html`) |
| `GET /api/health` | `{ ok, running, speed, simTimeMs, clients, lastError, watchdog: { triggered, fault, ageMs, beats } }` |
| `GET /api/state` | Full snapshot (see below) |
| `GET /api/testnet` | Testnet extension state: deployment descriptors, live reserves/price/index per chain, `sync` bridge state, swap `history`, and bounded per-chain `chartHistory` samples (testnet only, no secrets) |
| `GET /api/testnet/report` | Structured stress report JSON: verdict, headline KPIs, summary, per-chain states, swap evidence and report Markdown |
| `GET /api/testnet/report.md` | Stress report as downloadable Markdown (`text/markdown`, inline) |
| `GET /api/meta` | Pair, scenario catalog, editable config keys, defaults, speeds, `templates`, `twapDefaults`, `killScopes`, `bandAuth` (simulated client signing key + message format) |
| `GET /api/audit` | Append-only audit log, newest first: `?limit=` (1–500, default 100) and `?type=` / `?action=` prefix filter → `{ ok, total, entries, filter, actor }` |
| `GET /api/reports/weekly.csv`, `monthly.csv` | Weekly / monthly report as CSV attachment (`text/csv`) |
| `GET /api/reports/weekly.html`, `monthly.html` | Weekly / monthly report as printable, script-free HTML (`inline`) |
| `GET /api/stream` | Server-Sent Events: an initial `state` event and a new one every ~200 ms |
| `POST /api/control` | Control action, returns `{ ok, action, changed?, seed?, state }` or `{ ok: false, error }` |

### Control actions (`POST /api/control`)

Legacy lab actions:

| `action` | Body fields | Effect |
| --- | --- | --- |
| `scenario` | `name`, optional `intensity` (0.25–2, default 1) | Start a scenario; `natural` cancels the active scenario |
| `cancel-scenario` | — | Return to natural market |
| `speed` | `speed` ∈ `1, 2, 4, 8` | Steps per 100 ms scheduler tick |
| `pause-sim` | `paused` boolean | Pause/resume the simulation clock (controls remain available; pausing also withholds watchdog heartbeats) |
| `auto-stress` | `enabled` boolean | Arm/disarm periodic random stress scenarios |
| `bot-pause` | `paused` boolean | Operator pause/resume; ignored while killed |
| `bot-kill` | — | Engage the `bot`-scope kill switch: cancel all MM orders and latch `KILLED` |
| `bot-rearm` | — | Clear all kill scopes, operator pause and the drawdown latch; guards re-evaluate |
| `configure` | `config` object, optional `bandSignature` | Live parameter patch; returns keys whose values actually changed. Band keys require a signature |
| `reset` | optional `seed`, optional `config` + `bandSignature` | Fresh session with default config (or the given config), speed 1×, auto-stress off. Platform services and the audit log survive resets |

V1 actions:

| `action` | Body fields | Effect |
| --- | --- | --- |
| `kill-switch` | `scope` ∈ `bot`, `token`, `tenant`, `global` (default `bot`), optional `actor` | Cancel all MM orders and latch that kill scope |
| `rearm-switch` | `scope` ∈ a scope or `all` (default `all`), optional `actor` | Clear one kill scope, or all scopes + pause + drawdown latch |
| `feed-fault` | `fault: { wsDown?, staleBook?, staleReference?, clockSkewMs? }` or the same fields at top level | Inject / clear simulated data faults; returns `changed` |
| `twap-start` | `twap: { side, totalQty | totalQuote, durationMs, maxVolumePct, limitPrice?, dailyCap, pauseOnDropPct, label? }` or fields at top level | Start a passive TWAP/VWAP job; returns `job`. Invalid tickets return `400` |
| `twap-cancel` | `id` (job id) | Cancel a running TWAP job; returns `job` |
| `apply-template` | `id`, optional `bandSignature` | Apply a setup-wizard template; returns `template`, `changed`, `twapTicket` (prefill only) |
| `watchdog-fault` | `enabled: boolean`, optional `immediate: boolean` | Arm a dead-man drill (`immediate` triggers cancel-all now) or clear it and re-arm heartbeats |
| `key-add` | `key: { label, venue?, apiKey, secret, permissions: ['trade','read'], whitelistedIps: [...] }` or top-level fields | Validate permissions, seal the secret, store key as `pending_test`; returns masked `key` (never the secret) |
| `key-test` | `id`, `requestIp`, optional `signedRequest` (default true) | Run the simulated signed test request from an IP; activates the key on success |
| `key-rotate` | `id` | New data key, re-sealed secret, version + 1, status `pending_test` |
| `key-revoke` | `id` | Terminal `revoked` state, key material wiped |
| `alert-settings` | `settings: { telegramLinked?, chatId?, routing?: { risk, fills, digest, keyEvents, reports } }` or top-level fields | Update simulated alert routing; returns `changed` |
| `alert-command` | `command` (e.g. `/status`, `/pause`, `/kill token`) | Run a simulated Telegram bot command; returns `reply` and queues an outbox alert |
| `alert-digest` | optional `actor` | Build and deliver a simulated daily digest; returns `alert` |
| `alert-read` | optional `actor` | Mark the outbox read; returns `marked` |
| `billing-set-plan` | `planId` ∈ `self-serve`, `managed-starter`, `managed-growth` | Switch mock plan and issue a mock invoice |
| `billing-pay` | `invoiceId` | Mark a mock invoice paid and credit 20% affiliate commission if attributed |
| `affiliate-set` | `code` (3–24 chars `A–Z`, `0–9`, `-`; normalised to upper case; empty clears) | Attribute the tenant to a partner code for 20% recurring commission |

Opt-in testnet actions (real transactions on public testnets only; see
[Real testnet market conditions](#real-testnet-market-conditions-opt-in)):

| `action` | Body fields | Effect |
| --- | --- | --- |
| `testnet-swap` | `chain` ∈ `sepolia`, `bsc`, `solana`; `direction` ∈ `buy`, `sell`; `amount` (native for buy, LLT for sell), optional `actor` | Execute a real testnet swap; returns `swap` (tx hash, explorer link, amounts, refreshed `live` or `liveError`); invalid input, missing signer or RPC failure returns `400`; audited as `testnet.swap` |
| `testnet-sync` | `enabled` boolean (default `true`), `chain` required to enable | Enable/disable the bot real-price bridge; returns `testnetSync`; `502` if the pool cannot be read; audited as `testnet.sync.enable` / `testnet.sync.disable` |

```js
// From the browser console on the dashboard origin, or any local HTTP client:
await fetch('/api/control', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ action: 'scenario', name: 'pump', intensity: 1.2 }),
}).then((r) => r.json());
```

Editable keys (all optional in `configure`; unknown keys are ignored, numbers are clamped and
snapped; body size is limited to 64 KB; invalid JSON, unknown actions and invalid scenario names
return `400`):

| Group | Keys (range / values) |
| --- | --- |
| Quoting | `targetSpreadBps` (4–500, step 2), `levels` (2–8), `levelSpacingBps` (5–100), `orderSize` (5–5000, step 5), `refreshIntervalMs` (200–5000, step 50), `skewStrength` (0–1, step 0.05; shown as 0–100% in the dialog), `maxInventoryDeviationPct` (5–45), `spreadSlaBps` (4–1000; raised to `targetSpreadBps` when below it) |
| Cleanup | `cleanupEnabled` (boolean), `cleanupRangeBps` (40–800, step 10), `cleanupSize` (5–5000, step 5) |
| Depth shaper | `depthShaperEnabled` (boolean), `depthTarget1Pct` (0–50000, step 50), `depthTarget2Pct` (0–100000, step 100), `depthTarget5Pct` (0–200000, step 100), `depthSideRatioPct` (10–90, step 5), `depthMaxSizeMult` (1–6, step 0.5) |
| Reference sync | `referenceSyncEnabled` (boolean), `referenceFollowSpeedPct` (1–100), `referenceNoiseBps` (0–30), `referenceStaleMs` (500–20000, step 100), `referenceMaxDeviationBps` (10–1000, step 5) |
| Risk & band | `priceBandPct` (5–60) and `bandAction` (`halt` | `widen` | `one_sided`) — **client-signed only**; `volatilityThresholdBps` (30–1000, step 10), `breakerAction` (`widen` | `pause`), `breakerCooldownMs` (500–20000, step 100), `breakerWidenMult` (1.2–6, step 0.1), `breakerSizeMult` (0.1–1, step 0.05) |
| Limits & data guards | `maxOrderNotional` (10–100000, step 50), `maxTotalNotional` (100–1000000, step 100), `maxNotionalPerMinute` (1000–10000000, step 1000), `maxDailyDrawdownPct` (1–50), `dataStaleMs` (500–30000, step 100), `maxClockSkewMs` (100–10000, step 100) |
| Exchange-KPI controller | `kpiControllerEnabled` (boolean), `kpiRuleMaxSpreadBps` (10–1000, step 5), `kpiRuleMinDepth2Pct` (0–500000, step 100), `kpiRuleMinVolume24h` (0–10000000, step 1000), `kpiRuleWarnPct` (50–95), `kpiTightenMaxPct` (0–80, step 5), `kpiDepthBoostMaxPct` (0–200, step 10) |

### Band signing example

```js
// Runs in the dashboard (src/shared/bandSign.js) or any client that has the simulated key.
const meta = await (await fetch('/api/meta')).json();
const patch = { priceBandPct: 18, bandAction: 'one_sided' };
const nonce = crypto.randomUUID();
const guarded = {};
for (const key of meta.bandAuth.guardedKeys) if (key in patch) guarded[key] = patch[key];
const sorted = Object.fromEntries(Object.keys(guarded).sort().map((k) => [k, guarded[k]]));
const message = `band-change:v1:${meta.bandAuth.tenant}:${nonce}:${JSON.stringify(sorted)}`;
const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(meta.bandAuth.signingKey),
  { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
const mac = [...new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(message)))]
  .map((b) => b.toString(16).padStart(2, '0')).join('');
await fetch('/api/control', {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ action: 'configure', config: { ...patch, targetSpreadBps: 28 }, bandSignature: { nonce, mac } }),
});
```

Only the guarded keys present in the patch are signed; other keys in the same patch (for
example `targetSpreadBps`) travel normally. A missing, malformed, mismatched or replayed
signature returns `403` with `error` and does not apply any part of the patch. Accepted
signatures write `config.band.signed` (actor `client`) with the signed values and nonce.

### Snapshot shape

`GET /api/state` and each SSE `state` event carry the same object:

```
{
  now, speed, running,
  session:  { pair, base, quote, tickSize, priceDecimals, seed, t, tick, tickMs, initialPrice, initialBase, initialQuote },
  market:   { fair, mid, bestBid, bestAsk, extBestBid, extBestAsk, spreadBps, lastTradePrice, changePct, high, low, flow },
  scenario: { active, id?, name?, intensity?, startAt?, durationMs?, elapsedMs?, remainingMs?, progress?, autoStress, autoNextInMs },
  book:     { bids: [{ price, qty, external, mm, base, cleanup, twap }], asks: [...] },   // top 10 levels per side
  candles:  [{ t, o, h, l, c, v, notional }],                                       // last 150 1s candles
  trades:   [{ id, t, takerSide, price, qty, notional, own, tag, mmSide }],          // last 24, newest first
  fills:    [{ id, t, side, price, qty, notional, tag, level, jobId?, edge, fee, fair }], // last 30, newest first
  events:   [{ id, t, type, level, text }],                                         // last 60, newest first
  equityCurve: [{ t, equity, pnl, fair }],                                          // sampled every 500 ms
  bot:      { state, reason, paused, locked, params, meta, counts },                // meta: depthShaper, depth, reservation; counts include rejected* + kills
  risk:     { state, reason, anchor, breaker, band, inventory,
              killSwitch: { locked, scopes, active }, dataGuard, reference, drawdown },
  reference:{ price, ageMs, deviationBps, stale, syncEnabled, followSpeedPct, noiseBps, staleMs, maxDeviationBps,
              source, venues: [{ name, weightPct, price }] },
  feed:     { wsConnected, wsDown, bookAgeMs, staleBook, staleReference, clockSkewMs },
  kpi:      { overall, status: { spread, depth, volume }, rules, controller },
  twap:     { active, jobs: [/* …, progressPct, child, slippage, participationPct, capQty */], day,
              buyDailyUsedQuote, sellDailyUsedQuote },
  audit:    { count, lastId },
  watchdog: { enabled, timeoutMs, ageMs, beats, fault, triggered, triggeredAt, triggeredReason, lastAction, host },
  realMarket: { enabled, chain?, source?, price, rawPrice, priceNativePerToken, baselinePriceNative,
                reserveToken, reserveNative, swaps, updatedAt },                   // real testnet feed (or { enabled: false })
  testnetSync: { enabled, chain, indexPrice, rawPrice, priceNativePerToken, baselinePriceNative,
                 updatedAt, lastPollAt, lastError, polls, live, intervalMs },       // bridge poll state

  platform: { keys: [/* prefix-only views */], keysSummary, egressIps, alerts, alertCount, unreadAlerts,
              settings: { telegramLinked, chatId, routing }, billing: { tenant, planId, invoices }, affiliate },
  portfolio:{ base, quote, baseValue, equity, initialEquity, totalPnl, totalPnlPct, realizedPnl, unrealizedPnl,
              feesPaid, edgeVsFair, avgCost, inventoryRatioPct, volumeQuote, fillCount, cleanupFillCount, baseFillCount,
              twapFillCount, buyQty, sellQty, netTokensBought, twapBuyQty, twapSellQty, twapBuyQuote, twapSellQuote,
              pnlAttribution: { spreadCapture, fees, inventoryMtm, total } },
  metrics:  { quoteUptimePct, spreadUptimePct, spreadSlaBps, samples, quoteSpreadBps, ownBid, ownAsk, depth2Pct,
              depthBands, volumeQuote, totalVolumeQuote, volume24h, netFlow, pnlAttribution, crossVenueParity,
              totalTrades, totalFills, fills: { total, base, cleanup, twap } }
}
```

Exact field names for the V1 sub-objects are defined in `src/engine/simulation.js` (`getSnapshot`);
the dashboard reads them directly. `platform` and the audit log are created once per app and
re-attached to the new simulation on `reset`.

### SSE

```
GET /api/stream
retry: 1000

event: state
data: { ...snapshot... }
```

The stream sends state every ~200 ms while the server is running. The dashboard uses SSE as its
primary feed and falls back to polling `/api/state` if the stream is silent for more than 1.5 s,
showing a reconnect banner while disconnected.

## Project layout

```
src/
  server.js              entry point: binds 127.0.0.1:4173 and starts the app
  app.js                 HTTP server, static files, JSON API, SSE, control validation,
                         band-signature enforcement, watchdog, report + audit routes
  shared/
    scenarios.js         scenario catalog + keyframe sampler (shared by engine and browser)
    templates.js         six setup-wizard templates + TWAP prefill tickets
    bandSign.js          browser-side HMAC-SHA256 signing for price-band changes
  engine/
    config.js            pair constants, defaults, editable fields, validation, price band
    utils.js             seeded RNG, rounding helpers
    orderbook.js         price-time priority book, market matching, owner/tag aggregation
    portfolio.js         average-cost ledger, PnL attribution, net token flow
    market.js            external book model + taker flow
    risk.js              RiskEngine: breaker, price band actions, inventory, data/reference guards,
                         daily drawdown latch, four-scope kill switch, pre-trade checks
    strategy.js          pure buildDesiredOrders(): base ladder + chart cleanup + skew +
                         depth shaper + reference sync + Exchange-KPI adjustments
    orderManager.js      desired-vs-live reconciliation, post-only guard, notional limits, caps
    twap.js              TwapManager: ticket validation, passive child pricing, participation cap,
                         pauses, daily cap, expiry, slippage metrics
    kpi.js               evaluateExchangeKpi(): green/amber/red rules + tighten-only controller
    audit.js             append-only bounded audit log with order batching + query filtering
    simulation.js        deterministic tick loop, reference feed, TWAP hook, risk/kill/audit, snapshot
  platform/
    vault.js             simulated trade-only key vault: AES-256-GCM envelope encryption, local KMS
    platform.js          key lifecycle, alert outbox + commands + digest, mock billing + affiliate,
                         band-change signature verification
    reports.js           weekly/monthly report builder + CSV + printable HTML renderers
  testnet/
    service.js           TestnetService: live reads, normalized index, real buy/sell swaps, history, audit
    evm.js               zero-dep keccak/secp256k1/RLP/EIP-155 signer, ABI codec, RPC failover, receipt wait
    solana.js            zero-dep ed25519/base58, legacy tx compiler, SPL instructions, devnet vault swaps
    base58.js            base58 encode/decode for Solana
    evm/artifacts.js     compiled TestToken + MiniPool ABI/bytecode (no runtime compiler)
    deployments.json     public testnet addresses + setup tx hashes only (no keys)
    deployments.js       same public data embedded as an ESM module for hosted bundles
  web/
    index.html           dashboard markup (Overview + V1 views + opt-in Testnet view)
    styles.css           soft white / ink responsive theme (frosted shell, pill nav, motion tokens), Satoshi @font-face rules
    fonts/               locally bundled Satoshi woff2 (400/500/700/900) — no external requests
    app.js               SSE client, overview rendering, interactions, signed settings dialog
    v1.js                V1 views: overlays, TWAP ticket/jobs, kill matrix, fault drills,
                         watchdog, reports + audit, API keys, templates, alerts, billing
    testnet.js           Testnet panel: live chain cards, swap forms/history, deployment links, sync bridge
    charts.js            dependency-free SVG candlestick chart and sparkline
    favicon.svg
contracts/
  TestToken.sol          minimal fixed-supply 18-decimal test token (compiled once to evm/artifacts.js)
  MiniPool.sol           x*y=k token/native pool, 30 bps fee, no admin keys
scripts/testnet/
  generate-wallets.mjs   generate throwaway testnet-only EVM + Solana wallets into .testnet/ (git-ignored)
  deploy-evm.mjs         idempotent Sepolia / BSC Testnet token + pool deploy and liquidity
  deploy-solana.mjs      idempotent devnet mint + vault deploy and liquidity
test/
  engine.test.js         order book, portfolio, strategy, risk and scenario invariants
  engine-v1.test.js      V1 engine: risk/band actions, kill scopes, audit, depth shaper, reference
                         feed/guards, pre-trade checks, TWAP, KPI controller, watchdog
  app.test.js            HTTP API, controls, validation, security headers, SSE lifecycle
  app-v1.test.js         V1 HTTP: meta/bandAuth, signed band flows, audit, reports, TWAP, kill,
                         feed faults, watchdog, keys, alerts, billing, affiliate
  platform.test.js       vault, key lifecycle, alerts/commands/digest, billing/affiliate,
                         band-signature verification, reports, templates
  testnet.test.js        EVM EIP-155 signing vector/ABI units, Solana base58/wallet/parsing,
                         public-only deployment descriptors + normalized index, real-feed engine
                         hook, and `/api/testnet` + swap/sync controls with an injected fake service
```

## Deploy on Netlify

The repo is wired for Netlify using two parts:

- **Static dashboard** — `node scripts/build-public.mjs` (`npm run build`) assembles `src/web` and
  the browser-imported `src/shared` modules into `public/`, which Netlify publishes from its CDN.
- **API + SSE** — `netlify/server/index.mjs` is a Netlify Server (Early Access) entry that
  exports the existing Node HTTP server without calling `listen()` and claims only `/api/*`.
  The simulation, SSE stream, controls, reports and V1 platform services therefore run unchanged
  on Netlify. Netlify Server needs Node.js 24+ (`netlify.toml` sets `NODE_VERSION = "24"`) and a
  credit-based plan where Netlify Server is available.

```powershell
netlify dev              # run the Netlify setup locally (build + server + CDN emulation)
netlify deploy --prod    # build public/ and deploy site + server
```

Deployment notes:

- The local `node src/server.js` setup is unchanged and still has zero npm dependencies.
- The Testnet view works on the hosted site for live prices/reserves and explorer links. Real
  swaps from the hosted server require testnet-only signer variables in Netlify (`TESTNET_SEPOLIA_PRIVATE_KEY`,
  `TESTNET_BSC_PRIVATE_KEY`, `TESTNET_SOLANA_SECRET_KEY`, `TESTNET_SOLANA_VAULT_SECRET_KEY`, or
  the shared `TESTNET_EVM_PRIVATE_KEY`); leave them unset to keep the hosted panel read-only.
  Public deployment data is bundled from `src/testnet/deployments.js`.
- Set `SEED` as a Functions-scoped environment variable in Netlify for a reproducible live
  session. State is in memory: an idle instance scales to zero, and the next request starts a
  fresh session.
- Netlify teams created recently default new projects to **Private**. To let anyone open the
  dashboard, set **Project configuration → General → Visitor access → Project visibility** to
  **Public** in the Netlify dashboard (visibility settings have no CLI/API).
- Continuous deployment on push is not configured by `netlify deploy`: run `netlify init` in
  your own terminal once to connect the GitHub repository and authorize the Netlify GitHub app.

## Tests

`node --test` runs 60 tests with the built-in test runner:

- **Engine** — price-time priority and partial fills, ledger/PnL reconciliation, scenario catalog
  sampling, base ladder and cleanup gap-mesh rules, widened state, inventory skew, balance
  clipping, breaker lifecycle, price band and kill precedence, first-tick quotes, natural-market
  solvency, cleanup orders filling under natural sweeps, pump/dump/spike/whipsaw/flash-crash
  behavior, pause/kill/rearm, live config, determinism, auto-stress, no self-trading, and
  snapshot serializability/bounded memory after a long chaotic run.
- **Engine V1** — price-band `halt` / `widen` / `one_sided`, data/reference guards, four-scope
  kill switch with cancel-all and per-scope rearm, audit batching/ordering/bounds, depth-shaper
  growth and side tilt, reference feed tracking and fault drills, pre-trade rejections
  (size, tick, lot, notional, band, reference distance, self-crossing, notional caps), TWAP
  ticket validation, participation cap on external prints only, pause-on-drop, daily cap,
  expiry/completion and passive child pricing, Exchange-KPI statuses and tighten-only
  controller with no volume fabrication, and watchdog cancel-all.
- **Platform** — vault trade-only permission rejection, envelope encryption round-trip, IP
  onboarding, rotate/revoke, key lifecycle audits/alerts without secret leaks, alert routing,
  simulated commands/digest/outbox bounds, mock billing plans/invoices/payment and 20% recurring
  affiliate commission, canonical band-change HMAC verification with tamper/replay rejection,
  CSV + printable HTML reports, and template definitions.
- **HTTP/SSE** — health/state/meta/static delivery, security headers, scenario/speed/pause/reset
  controls, bot pause/kill/rearm, parameter clamping and change reporting, validation errors,
  path-traversal rejection, and SSE connect/disconnect cleanup.
- **HTTP V1** — `/api/meta` V1 sections, unsigned/tampered/replayed/missing band signatures on
  `configure`, `apply-template` and `reset` (403 + audit, nonce not consumed on mismatch),
  kill-switch scopes and rearm, feed-fault drills, TWAP start/cancel + validation errors,
  watchdog fault drills and missed-heartbeat trigger, key onboarding/test/rotate/revoke and
  audit trail, alert settings/read/commands/digest, billing + affiliate, CSV/HTML report
  downloads, audit filtering/clamping, and SSE snapshot V1 sections.
- **Testnet** — EVM keccak selectors, address derivation, the official EIP-155 signing vector,
  ABI units/constructor args; Solana base58 round-trip, keypair generation, decimal parsing;
  public-only deployment descriptors and normalized index; engine real-feed override and
  scenario lock; hosted signer isolation (local wallet files ignored, env keys still work); and
  `/api/testnet` plus `testnet-swap` / `testnet-sync` controls, audit events and immediate price
  follow-through using an injected fake service (no network).

## Limitations and non-goals

This is a lab for testing base market-making mechanics, not a production trading system:

- Only one simulated pair and venue. No real exchange adapters, order IDs, WebSocket feeds,
  rate limits, partial exchange reconciliation or latency modelling. The exchange-KPI rules,
  3-venue reference index and external order flow are local simulations, not venue data. The
  opt-in Testnet panel talks to real public testnet RPCs only to read test pools and send
  operator-triggered testnet swaps; it is a market-conditions test tool, not a venue adapter
  for the bot, and its `LLT` tokens have no value.
- No persistence; state lives in memory and starts fresh on restart (platform services and the
  audit log survive **Reset** within a running process only). No authentication — the server is
  local loopback only and the "client signing key" is a simulated key handed to the browser via
  `/api/meta`. The API key vault, KMS master key, Telegram outbox, bot commands and billing are
  simulated in-process; nothing is sent anywhere and no real secrets or payments are involved.
  Testnet signer keys exist only in the git-ignored `.testnet/wallets.json` or environment and
  are used only to sign public-testnet transactions; do not reuse real wallet keys.
- Simplifications: fills always happen at the resting order's price, no queue-position model,
  no latency, funding, borrow or multi-venue routing. TWAP uses one passive child at a time and
  slices by external print volume rather than a venue volume curve. The external book is a
  statistical backdrop, not a reconstruction of a real market.
- **Compliance boundary (Path A):** self-trade prevention is always on (`selfTradePolicy:
  'PREVENT'`); external flow is the only taker; chart cleanup only posts passive post-only
  liquidity in gaps; TWAP children are passive post-only and fill only against simulated external
  takers; the Exchange-KPI controller never fabricates volume. There is no volume, wash or
  self-trading module, and price-band changes require a client signature.
- **Not financial advice and not for manipulating real markets.** Wash trading, spoofing and
  layering are prohibited in most jurisdictions; this lab deliberately omits volume-generation
  features.
