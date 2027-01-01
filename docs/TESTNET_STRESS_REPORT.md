# LadderLab Testnet Stress, Compatibility & Accuracy Report

- **Date:** 2027-01-01 (results generated `2027-01-01T05:33:35.135Z`)
- **Scope:** Sepolia test pool, BNB Smart Chain Testnet pool, Solana devnet vault
- **Build:** local checkout of `main` at `aed32e4` plus the fixes described in [Defects found and fixed](#defects-found-and-fixed)
- **Raw evidence:** [`docs/testnet-stress-results.json`](testnet-stress-results.json) (all checks, per-swap accounting, tx hashes, samples)

## Verdict

**PASS — the testnet panel, real-price bridge and LadderLab bot are compatible and accurate across Ethereum Sepolia, BNB Smart Chain Testnet and Solana devnet, after two fixes found during the stress run.**

| Acceptance area | Result |
| --- | --- |
| Live stress checks | **289 / 289 passed, 0 failed** |
| Real testnet swaps | **16 / 16 succeeded** (6 Sepolia, 5 BSC, 5 Solana) |
| AMM accounting | **16 / 16 exact**: reserve input/output deltas match the `x*y=k` 30 bps formula, wallet token deltas exact, `k` grows every swap |
| Bot price tracking | fair value tracks normalized pool index with max error **4.46e-7** (6 dp snapshot rounding); sync index vs direct chain read rel. error **0** |
| Engine / RPC stability | **0** engine errors, **0** sample errors, **0** sync-poll errors across **1,828** samples at 150 ms |
| Offline automated suite | **63 / 63 `node --test` tests passed** (including new regression tests) |
| Hosted live site | read-only verified (`signerAvailable: false` all chains; swap rejected with `400`) |
| Secrets | no wallet secrets or secret field names in `/api/testnet` or `/api/state` |

Two real defects were uncovered by the live run and fixed (sync chain-switch race, Sepolia legacy gas-price under-pricing). The initial pre-fix run passed 204/227 checks; the final run passed 289/289 after fixes. Operational caveats remain around the default price band (anchored at the session initial price) and the volatility breaker widening on large external swaps; these are documented below as expected safety behaviour, not accuracy defects.

## Environment and test assets

- Node.js `v26.13.0`, Windows (`win32`), zero-dependency local app on an ephemeral port, simulation seed `20270101`, sync interval 2,000 ms.
- Holders/signers are throwaway **testnet-only** wallets from git-ignored `.testnet/wallets.json`; verified public-only in API responses.
- One shared EVM deployer: `0x959B6791A47Cb5516Be31759773B99E18E5A7EB2`.
- Solana main wallet: `C1DAUHKyh4EdUG2u861T7P6aRCKvWSYWjkSbBAMqTeEt`.

| Chain | Test token (LLT) | Pool / vault | Baseline native per LLT | Native |
| --- | --- | --- | --- | --- |
| Ethereum Sepolia | `0x7ebb891a96717c66a6aae61986726a7204eab3e6` | `0x6d04c713b87e29e4c8e84cb9dc0720211a4ae4b1` | `5.0e-7` ETH | ETH |
| BNB Smart Chain Testnet | `0x6d04c713b87e29e4c8e84cb9dc0720211a4ae4b1` | `0x1b6679a51229dd1e8971507df584be9d2afc4105` | `1.0e-8` tBNB | tBNB |
| Solana devnet | `GUKwhppytCZGNkgcn36kgfc6CX7XiRPjuUaicqM5PnxC` | Vault `HFqoDnTEvYQudftjBfGERuP2QtdudgrH9QCuHcB62SQT` | `9.8352e-7` SOL | SOL |

- EVM pools: `MiniPool` constant product, 30 bps fee, no admin keys. Solana: SPL Token + scripted liquidity vault (no custom on-chain program).
- Baseline pool liquidity at deployment: 20,000 LLT + 0.01 ETH (Sepolia), 0.0002 tBNB (BSC), 0.02 SOL (Solana).
- Normalized index = `priceNativePerToken / initialPriceNative` (deployment baseline), so `1.0000` = initial pool price.

## Methodology

The reproducible harness is `scripts/testnet/live-stress.mjs` (explicitly opt-in; not named `*-test.mjs`, so `node --test` remains offline). It starts an in-process app with the real signer and runs five phases:

1. **Baseline reset** — deterministic simulation seed.
2. **Live pool reads + independent RPC verification** — compares `/api/testnet` service output against direct chain RPC calls and recomputed prices/indexes; checks token supply, wallet balances, SSE state event and secret leakage.
3. **API validation and guardrails** — 10 malformed/invalid control requests must return `400` and create no swap audit entries.
4. **Sync bridge compatibility** — enable/switch/disable/reset-reattach, fair-value tracking, realMarket snapshot, simulated-scenario lock, auto-stress suppression and audit events.
5. **Live swaps + bot tracking stress** — real buy/sell sequences on all three chains, with before/after independent reads, exact BigInt AMM accounting, wallet delta checks, tx/explorer validation, immediate post-swap feed tracking, recovery-to-ACTIVE timing and periodic state sampling every 150 ms (1,828 samples).

All on-chain accounting is checked in integer base units against `amountOut = (amountIn * 9970 * reserveOut) / (reserveIn * 10000 + amountIn * 9970)`.

## Results

### 1. Automated offline suite

`node --test` → **61 / 61 passed** in 3.4 s. Includes all engine/V1/platform/HTTP tests, testnet unit/API tests and the new regression test `api testnet: switching sync chain ignores a slower in-flight poll from the old chain`. No live transactions are performed by `node --test`.

### 2. Read accuracy, SSE and secrets

- `GET /api/testnet` returned `200` with all three chains and `signerAvailable: true` locally.
- Direct RPC reserves, swap counters (EVM), vault token balance (Solana), wallet native/token balances and token supply matched the service **exactly** on all three chains (Sepolia 17,759.132332 LLT / 0.011275306 ETH / 7 swaps; BSC 18,691.679277 LLT / 0.000214149 tBNB / 9 swaps; Solana 18,596.758725 LLT / 0.021168522 SOL).
- Reported `priceNativePerToken` and `indexPrice` matched reserves/baseline to < 1e-9 relative error.
- Token supply checked: `10,000,000 LLT` on all three chains (18 decimals EVM, 6 decimals Solana).
- SSE `/api/stream` emitted a `state` event containing both `market` and `testnetSync`.
- Secret scan: 6 local secret values checked, **none** appeared in `/api/testnet` or `/api/state`; no `privateKey`, `secretKey` or `mnemonic` field names in responses.

### 3. API validation

All 10 invalid cases returned `400` with clear messages and did not execute swaps or write `testnet.swap` audit entries:

invalid sync chain, sync without chain, invalid swap chain, invalid direction, missing amount, zero amount, negative amount, too many decimals, buy above pool native reserve, sell above pool token reserve.

### 4. Sync bridge compatibility

| Check | Result |
| --- | --- |
| Enable sync on BSC | `200`; fair **1.145692** vs index **1.1456919556** (error `4.44e-8`); `realMarket.enabled: true`, chain `bsc` |
| BSC bot after sync jump | reaches `ACTIVE`, two-sided quote **1.1438 / 1.1473**, spread **30.55 bps**, reservation 1.145544 vs fair 1.145692, 45 open orders ≤ 48 |
| Scenario lock | `scenario pump` rejected `400` (“Real testnet feed is active”) |
| Auto-stress while synced | enabled flag can be set, but no simulated scenario fired during observation |
| Chain switch BSC → Solana | robust after fix: index **1.1573643054**, fair **1.157364** (`3.05e-7`), `realMarket.chain: solana`, no poll error |
| Reset while following Solana | sync stays enabled/attached, `realMarket.enabled: true`, fair error `3.05e-7` |
| Disable sync | `testnetSync.enabled: false`, `realMarket.enabled: false`, `scenario pump` returns `200` and becomes active |
| Audit events | 5 × `testnet.sync.enable`, 1 × `testnet.sync.disable` recorded |

### 5. Real testnet swaps

All 16 swaps returned `200` with a valid tx hash and explorer link. Inputs/outputs and index movement are shown below; every swap also passed: exact reserve input delta, exact reserve output delta vs 30 bps AMM formula, exact wallet token delta, `k` growth > 0, reported output vs on-chain output relative error ≤ `1.34e-16`, EVM swap counter +1, and explorer/hash format checks.

#### Sepolia (6 swaps)

| # | Side | Amount in | Amount out | Index before → after | Tx time | Recovery to ACTIVE | Tx |
| --- | --- | --- | --- | --- | ---: | ---: | --- |
| 1 | sell | 2,200 LLT | 0.001239505 ETH | 1.2698 → 1.0056 | 11.63 s | 5.97 s | [0x27c5…f34c8](https://sepolia.etherscan.io/tx/0x27c5c8c159e937a85763323e27dd1b5c1b3292686dfe82b494e48f39b43f34c8) |
| 2 | buy | 0.00035 ETH | 670.669827 LLT | 1.0056 → 1.0769 | 5.27 s | 5.92 s | [0xa8a6…3894](https://sepolia.etherscan.io/tx/0xa8a6bd63cee8492876d4b66033953a05908af9d3d272da82d09f576cfec13894) |
| 3 | sell | 500 LLT | 0.000261653 ETH | 1.0769 → 1.0232 | 4.14 s | 6.84 s | [0xdf02…7fec](https://sepolia.etherscan.io/tx/0xdf02aed4c21639cd84c8f29ce83d5e1e2fc4d4ed299c9796e18dfd1e2ce77fec) |
| 4 | buy | 0.00030 ETH | 567.839236 LLT | 1.0232 → 1.0847 | 28.11 s | 6.75 s | [0x72e2…d3b6](https://sepolia.etherscan.io/tx/0x72e2efadb8716f3ba0a8fcc68e7ff487dc8a4cccea61ef16c6e4f43efe26d3b6) |
| 5 | sell | 400 LLT | 0.000211890 ETH | 1.0847 → 1.0410 | 4.07 s | 6.84 s | [0xad52…d7e](https://sepolia.etherscan.io/tx/0xad52bc5e9d289fa257f11aa8430e1f4a121e77574e402f657e973074da196d7e) |
| 6 | buy | 0.00025 ETH | 467.469906 LLT | 1.0410 → 1.0925 | 17.31 s | 6.34 s | [0x8129…597f](https://sepolia.etherscan.io/tx/0x81290360b54a8228297ec7fcfab5849cb25def4a823ef7dd44b5dfa81b96597f) |

Sepolia `k` growth: 0.61–3.30 bps (the first large sell moves the pool by 20.8%, hence the larger fee growth). Max post-swap fair tracking error: `4.46e-7`.

#### BNB Smart Chain Testnet (5 swaps)

| # | Side | Amount in | Amount out | Index before → after | Tx time | Recovery to ACTIVE | Tx |
| --- | --- | --- | --- | --- | ---: | ---: | --- |
| 1 | buy | 0.000005 tBNB | 425.210114 LLT | 1.1457 → 1.1997 | 11.38 s | 2.80 s | [0xc3da…d1d9](https://testnet.bscscan.com/tx/0xc3daffd4beca38f5095b030ef92d828c263423242ecafcf6bba0820fce2bd1d9) |
| 2 | sell | 500 LLT | 0.000005821795 tBNB | 1.1997 → 1.1367 | 4.42 s | 5.30 s | [0xced1…6dbf](https://testnet.bscscan.com/tx/0xced1cc4c6bed7629f8df1fe6d557dd3aab555bd60b29267892d352639a916dbf) |
| 3 | buy | 0.000004 tBNB | 344.387575 LLT | 1.1367 → 1.1797 | 11.09 s | 2.91 s | [0x6f7c…2d7c](https://testnet.bscscan.com/tx/0x6f7c7488f13eaf2a3e1d4fa634f1dd3d27ff83137cbf3d4310f2a410d50b2d7c) |
| 4 | sell | 400 LLT | 0.000004604998 tBNB | 1.1797 → 1.1302 | 5.14 s | 6.95 s | [0x03d8…a101](https://testnet.bscscan.com/tx/0x03d8c15623652c4ed66ce5630355d079d41d9e07aa4b64bb340aa3895021a101) |
| 5 | buy | 0.0000035 tBNB | 303.774641 LLT | 1.1302 → 1.1676 | 4.63 s | 6.80 s | [0xf4d3…3ff7](https://testnet.bscscan.com/tx/0xf4d356c2078ef2515cec475495712941a6ea69ac44afd0a4831aed4199803ff7) |

BSC `k` growth: 0.48–0.79 bps. Max post-swap fair tracking error: `3.87e-7`.

#### Solana devnet (5 swaps)

| # | Side | Amount in | Amount out | Index before → after | Tx time | Recovery to ACTIVE | Tx |
| --- | --- | --- | --- | --- | ---: | ---: | --- |
| 1 | buy | 0.00045 SOL | 385.963335 LLT | 1.1574 → 1.2070 | 1.99 s | 6.98 s | [3MFH…SFf3](https://explorer.solana.com/tx/3MFHXLCmfy9CXS2KebfnE5w9UdcxtUjxYcWFX5LGEyXowdA5CfoWPVTtyYnQM6Pm53icZfJRLN4xHA4vRKdSSFf3?cluster=devnet) |
| 2 | sell | 500 LLT | 0.000576014 SOL | 1.2070 → 1.1435 | 1.59 s | 6.47 s | [2VRF…mhh](https://explorer.solana.com/tx/2VRFVKBw4hhnbMUxV5ehr5VACpw2jQQT9BXftNYiF4yAgHYwVrg2G5pXGLQrHfuEpJeZ6CyXoZ5xo1mSrUvZUmhh?cluster=devnet) |
| 3 | buy | 0.00035 SOL | 305.22146 LLT | 1.1435 → 1.1818 | 1.61 s | 6.99 s | [5Ctu…Mip](https://explorer.solana.com/tx/5CtuaV2o7g8Pz7bUmcaoVA19jmsndWzS8fjBCLPJ2jPD4KZGThyTzaUgr4rYHELf3EBBGL68vWvTcPorfn6ieMip?cluster=devnet) |
| 4 | sell | 400 LLT | 0.000453688 SOL | 1.1818 → 1.1321 | 1.63 s | 6.83 s | [2G2m…d59S](https://explorer.solana.com/tx/2G2mZxe2A6n9d9CsJzYZzD7QFtmsP2rZUY6J71ei6HqEeNbZ12yx46SqkufvkzK2DJ5agxjb6qZXvHqSM2wpd59S?cluster=devnet) |
| 5 | buy | 0.00030 SOL | 264.84454 LLT | 1.1321 → 1.1647 | 1.60 s | 7.08 s | [5AcK…bN1x](https://explorer.solana.com/tx/5AcK819g8QsMc84ndqCpGe3eiMzwRD1Rf7QcHJGQ15ky7f3mL3BeAzBCiqMer3ZfpTk8ehTHuM5nBUjpcPV2bN1x?cluster=devnet) |

Solana `k` growth: 0.42–0.80 bps. Max post-swap fair tracking error: `3.94e-7`. Solana tx times include receipt confirmation; vault reads are batched/retried.

#### Summary of swap metrics

| Metric | Result |
| --- | --- |
| Swap success | 16 / 16 |
| Duration min / mean / max | 1.59 s / 7.23 s / 28.11 s (Sepolia block variance) |
| Recovery to ACTIVE two-sided quotes | 2.80 s – 7.08 s |
| Reserve input delta exact | 16 / 16 |
| Reserve output delta exact vs 30 bps AMM | 16 / 16 |
| Wallet token delta exact | 16 / 16 |
| `k` invariant grew | 16 / 16 (0.42–3.30 bps) |
| Reported vs on-chain output max relative error | 1.34e-16 |
| Post-swap fair vs sync index max error | 4.46e-7 |
| Post-swap sync index vs direct read relative error | 0 (exact match) |
| Sync poll errors after swaps | 0 |

### 6. Bot tracking, quoting and risk behaviour

Continuous sampling (1,828 samples, 150 ms) across the run:

- Bot states observed: `ACTIVE` 841, `WIDENED` 912, `HALTED` 75 (all 75 HALTED samples were the intentional Sepolia above-band test).
- Active quote spreads: **29.07–30.55 bps**, mean **30.01 bps** (target ~30 bps).
- Breaker-widened spreads: **74.28–75.90 bps**, mean **74.96 bps** (~2.5× target, as configured).
- Max open orders observed: **46** (limit 48); inventory ratio stayed finite and within bounds (~50–55% at final states); no engine errors (`lastError` null), no sample errors, no sync errors.
- Final per-chain state: Sepolia ACTIVE spread 30.21 bps, 44 open, quote uptime 89.77% (reduced by the halt test), breaker trips 7; BSC ACTIVE spread 29.98 bps, 42 open, uptime 100%, trips 6; Solana ACTIVE spread 30.06 bps, 43 open, uptime 100%, trips 6.

**Expected safety behaviour observed (not defects):**

1. **Default price band is anchored at the session initial price (1.0).** With default `priceBandPct: 22` and `bandAction: "halt"`, Sepolia's starting index **1.2698** was above the `0.78–1.22` band. The bot immediately went `HALTED` with `quoting: false` and 0 open orders. Selling 2,200 LLT moved the pool to index **1.0056** and the bot returned to `ACTIVE` quoting in 5.97 s. If an operator wants to follow a pool already outside the default band, they must configure/sign a wider band or start from a session anchored near the live index.
2. **Volatility breaker widens on real external swaps.** Every test swap moved the pool price by roughly 2.9–20.8%, exceeding the `140 bps / 2 s` breaker threshold. The breaker tripped and widened spreads to ~2.5× for its 5 s cooldown, then cleared; that is why post-swap recovery took ~5–7 s. This is safety behaviour working as designed against a shallow test pool.

### 7. Audit, history and hosted read-only isolation

- `/api/testnet` history: **16 entries**, 16 unique tx hashes (6 Sepolia, 5 BSC, 5 Solana), newest-first. History count equals successful swaps.
- Audit log: **16 `testnet.swap`** entries containing all 16 successful tx hashes; **5 `testnet.sync.enable`**, **1 `testnet.sync.disable`**; total audit entries 262. Invalid API calls produced **0** `testnet.swap` entries.
- Hosted live site `https://mm-345.netlify.app`:
  - `GET /api/testnet` → `200`, all three chains present with live reads (`liveError: null`), `signerAvailable: false` on every chain.
  - `POST /api/control { action: 'testnet-swap', ... }` → `400` with `"No Ethereum Sepolia signer on this server..."`, proving hosted bundles remain read-only without explicit testnet signer env vars.
  - Hosted `/api/testnet` and local `/api/state` leaked no secrets.

## Defects found and fixed

| Defect | Impact in initial run | Root cause | Fix |
| --- | --- | --- | --- |
| Sync chain-switch / concurrent poll race | 2 failures: after switching BSC → Solana, `realMarket` still showed BSC/stale index; Sepolia band-halt check saw old fair value | `refreshTestnetSync()` skipped reads when `busy` was true, and an in-flight old-chain read could finish after `chain` changed and write its result into the new chain's state | `src/app.js`: single-flight in-flight promise per chain, capture chain per read and discard stale results, await a fresh read on enable/switch (`fresh: true`) and after swaps; added regression test in `test/testnet.test.js` |
| Sepolia underpriced legacy gas | 11 failures: 5 receipt timeouts (~122 s each) leaving txs stuck ~8 min; 5 stale before/after accounting checks; final state stuck HALTED because the recovery sell had not been mined yet | Legacy gas price was set to `eth_gasPrice` (≈ current base fee); Sepolia base fee rose to 2.1–2.9 gwei and the 1.84 gwei txs sat in the mempool until base fee fell | `src/testnet/evm.js`: add headroom `max(2 × suggested gasPrice, 2 × latest baseFeePerGas)`; BSC's explicit 0.1 gwei floor unchanged. After fix, all 6 Sepolia swaps mined in 4–28 s |
| Harness `k` growth precision | 10 failures (5 BSC + 5 Solana) reported `k +0bps` | Test harness integer division truncated sub-bps fee growth | `scripts/testnet/live-stress.mjs`: compute bps with 1e-2 precision; `k` was already growing in every swap |

No production accuracy mismatch was found in AMM math, reserve reads, wallet accounting, normalized index calculation, audit/history recording, or hosted read-only isolation.

## Caveats and limitations

- **Testnet only.** All transactions used throwaway testnet wallets and public testnet RPCs; no mainnet endpoints or real funds. Hosted/serverless deployments remain read-only unless testnet signer env vars are explicitly set.
- **Shallow test pools.** Test pool reserves are small (tens of thousands of LLT and ~0.0002–0.02 native), so 400–2,200 LLT swaps move price 2.9–20.8%. Production-depth pools would show much smaller impact and fewer breaker trips.
- **Bot liquidity/PnL is still simulated.** The bot's own orders/fills/PnL run against the internal simulated venue; only fair value is driven by the real testnet pool index. Operator-triggered testnet swaps are external-market test tools, not bot volume. No volume/wash modules, self-trade prevention remains on, TWAP/cleanup rules unchanged.
- **Public RPC variability.** Sepolia had slow blocks/receipts (max swap 28.1 s); a buffered legacy gas price avoids underpricing, but public RPC latency can still delay confirmation. No swap failed in the final run, and no sync/sample errors occurred in 1,828 samples.
- **Wallet balances after testing are low on BSC.** Approximate post-test balances: Sepolia ~0.0395 ETH and ~9,980,847 LLT; BSC ~0.0005765 tBNB and ~9,981,482 LLT; Solana ~0.0762 SOL and ~9,981,459 LLT. Refill from faucets before larger runs.
- **Pools were permanently changed by the test.** See final state below; repeat runs start from these states. The Sepolia above-band halt check was triggered naturally this run; if a future run starts inside the default band, the harness takes the in-band path instead.
- **Hosted check was read-only.** The fixes above are deployed in commit `c2c6d4d`; the hosted check was re-run after redeploy and returned the same live reads (`200`, all chains `signerAvailable: false`, no live errors) and swap rejection (`400`). Hosted swaps remain disabled without explicit testnet signer env vars.

## Final pool state after the stress run

| Chain | Reserve LLT | Reserve native | Final index | Bot wallet native | Bot wallet LLT |
| --- | ---: | ---: | ---: | ---: | ---: |
| Sepolia | 19,153.153363 | 0.010462258 ETH | 1.092484 | 0.039535720 ETH | 9,980,846.847 |
| BSC Testnet | 18,518.306947 | 0.000216222 tBNB | 1.167614 | 0.000576514 tBNB | 9,981,481.693 |
| Solana devnet | 18,540.729390 | 0.021238820 SOL | 1.164717 | 0.076226880 SOL | 9,981,459.271 |

## Reproduce

```powershell
# offline unit/API suite (no live transactions)
node --test

# explicit live stress run (needs funded local .testnet wallets + deployments)
node scripts/testnet/live-stress.mjs
# writes docs/testnet-stress-results.json
```

The live harness prints its own pass/fail list and exits non-zero on any failed check.
