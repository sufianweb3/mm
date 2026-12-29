# Crypto Market Making Firm: Research, Architecture & Build Blueprint

Nov 29, 2026

## Executive summary

V1 is a **client-funded, CEX-only managed MM service** built to beat EasyMM and compete with Kairon Labs-stage firms. It launches on **Biconomy only**, for about **$20-50/month in infra** (\~$120-270 with AI tooling) and **\~8 weeks** of agent-driven build. Infra upgrades and the next five venues (MEXC, Coinstore, LBank, XT, BingX) are funded only after **1-2 paying clients** sign.

**Decisions locked in so far**

| Decision | Choice | Why it matters |
| --- | --- | --- |
| Inventory model | Client funds tokens + USDT in their own exchange accounts | No firm capital at risk, no custody license, simplest legal setup |
| Venue scope V1 | CEX only (DEX in V2) | Cuts chain RPC, wallet security and MEV work out of V1 |
| Volume bot | **Path A (compliant only) now; revisit after a written legal opinion** | Engine is designed so either answer works (see Legal section) |
| Entity | Not decided | Comparison in the Legal section |
| Launch venue | Biconomy only until 1-2 paying clients; then MEXC, Coinstore, LBank, XT, BingX | One adapter, one small server; spend follows revenue |
| Cost target | Under $50/month infra and under $3k one-off before client #1 | First client's setup fee funds the entity and the Phase 1b upgrade |

**How V1 beats EasyMM and competes with Kairon Labs**

- **Transparency:** most T3-T5 firms publish no pricing, no methodology and no sample reports. A live client dashboard with KPI proof (spread uptime, ±2% depth, ST-rule compliance) is your wedge.
- **Exchange relationships:** direct BD access to our target venues (Biconomy, MEXC, Coinstore, LBank, XT, BingX) lets us sell **listing + MM bundles**, which is how most small projects actually buy MM.
- **ST-zone rescue:** exchanges delist tokens on liquidity rules (MEXC flags tokens whose daily spread stays above 2% for 15 days). A product built around keeping clients out of ST zones sells itself.
- **Price:** self-serve bots at Coinner-level pricing ($350/bot/month) plus managed plans far below the $15k-50k retainers of top-tier firms.

**Biggest risks to design around from day one:** wash-trading law, exchange rate-limit bans, inventory wipeouts in a crash and API key theft. Each has a section below.

## Industry primer and corrections to the brief

Token market making for small caps is **a service business sold to token issuers**, not a prop-trading business. The issuer's goal is a healthy-looking, tradeable market that keeps the listing alive; your profit is fees, not spread capture.

**The market has five tiers**

| Tier | Examples | Clients | Model | Typical cost to issuer |
| --- | --- | --- | --- | --- |
| T1 institutional | Wintermute, GSR, Jump, Amber | Top-100 tokens, Binance/OKX/Coinbase listings | Loan + call option, retainer | Retainer often $15k-50k/month or large token loans |
| T2 crypto-native | Flowdesk, Keyrock, Gravity Team, Auros, DWF | Funded launches, mid caps | Retainer (MMaaS) or loan | Tens of thousands per month |
| T3 boutique | Kairon Labs, BeLiquid, Enflux | Small and mid caps on T2-T4 CEXs | Managed retainer, multi-month plans | Low thousands to \~$15k/month (estimate) |
| T4 agency/bot service | EasyMM, OpenLiquid, ex-Gotbit/CLS style | Micro caps, meme coins, ST-zone tokens | Retainer, per-service, % of volume | Hundreds to a few thousand per month |
| T5 self-serve SaaS | Coinner, OctoBot MM, Hummingbot (DIY) | Teams who run their own bot | Per-bot subscription or free/open source | $0-500 per bot per month |

Our V1 target: **beat EasyMM (T4)** on price, transparency and KPI proof, and **compete with Kairon Labs-stage T3 firms** on service quality. Kairon Labs charges a fixed monthly fee plus a profit split ([Cointelegraph](https://cointelegraph.com/magazine/liquid-markets-are-healthy-markets-says-kairon-labs-co-founder)) and claims 500+ issuers across 100+ exchanges ([BusinessWire](https://www.businesswire.com/news/home/20241212677489/en/Kairon-Labs-and-Solidus-Labs-Partner-to-Redefine-Ethical-Market-Making-Under-MiCA)). We answer with retainer-only pricing (no profit split) and deep coverage of the six venues our clients actually list on, rather than breadth. One engine serves the managed service now and self-serve later, which keeps V1 cheap.

**Things the brief misses or mislabels**

1. **"Organic volume generation" is the legally loaded feature.** Volume created by trading with yourself is wash trading. Real volume can only be *encouraged* (tight spreads, deep books, incentives). Treat these as two different products.
2. **"Peg/price defense" should be framed as price-band liquidity.** Defending a level with your client's own buy walls is fine; promising a price or creating artificial floors is manipulation in most regimes and wrecks client inventory.
3. **"Multi-exchange arbitrage" here means price synchronization**, not a profit strategy. With client-funded accounts and withdrawals disabled, you can keep prices aligned but cannot move funds between venues automatically.
4. **"CEX listing support" is a BD service**, not software. It is likely your strongest sales channel.
5. **Exchange market-maker programs are missing.** Fee tier, maker rebates and API rate-limit tiers decide whether the bot's trading costs eat the client's budget. You need MM program status on each venue.
6. **Static IPs are missing.** Clients whitelist API keys to your egress IPs, so every bot host needs fixed IPs from day one.
7. **PnL is mostly inventory mark-to-market.** For a client, spread income is tiny versus the value change of the tokens the bot buys and sells. Reports must split these, or clients will misread results.
8. **Contracts and KPIs are missing.** Every managed deal needs an MM agreement with measurable SLAs (spread, depth, uptime), no price guarantees and liability caps.
9. **Client due diligence (KYB) is missing.** Serving a rug-pull token exposes you to legal and exchange-relationship damage.
10. **24/7 operations are missing.** A bot that stops quoting at 3 am local time can put a token in an ST zone. You need alerting, an on-call rota and runbooks.

**How a typical T3-T5 deal works**

1. Project lists (or is about to list) on 2-5 exchanges such as MEXC, Gate, BitMart, LBank, XT.
2. Exchange often requires an MM commitment, for example spread and depth obligations during an assessment period.
3. Project creates API keys on its own accounts (trade-only, IP-whitelisted to you) and funds them with tokens + USDT.
4. You run strategies against agreed KPIs, report weekly and adjust monthly.
5. You bill a monthly fee per token or per bot, often with a setup fee and a 3-month minimum.

## Competitive landscape

None of the six reference firms publishes a full product spec; only Coinner publishes CEX pricing, and the gap in the market is a **transparent, KPI-driven managed service with a real self-serve dashboard**.

**Reference firms (as published on their sites)**

| Firm | Tier | What they sell | Pricing | Reporting | Notable |
| --- | --- | --- | --- | --- | --- |
| [EasyMM](https://www.easymm.io/) | T4 | Pre-TGE launch, active project MM, ST-zone recovery, delisting help, KPI forecasting | Not listed | Real-time dashboard, ongoing reports | Claims 200+ long-term clients, 5-7 new projects a month, 95% uptime; 4-week audit to execution process |
| [Coinner](https://marketmaker.coinner.co/) | T5 SaaS | CEX liquidity bot, CEX TWAP sell bot, DEX on-chain bot | $350/bot/month CEX, $250 DEX; 10% off 2+ bots, extra 30% off annual; 3-day trial | Live orderbook, spread, ±2% depth, 24h volume, uptime, Telegram alert per fill, audit log | 20% lifetime affiliate; trade-only keys, encrypted at rest; claims 48h new venue integration |
| [OpenLiquid](https://openliquid.io/) | T4-T5 | Mostly DEX volume boosting, Dexscreener trending, bundle launches; CEX MM listed | Per service, volume at 1% (min $50) | Telegram only | Randomized wallets and sizes to make volume look organic: high legal risk profile |
| [OctoBot MM](https://www.goodfirms.co/software/octobot-market-making) | T5 open source | Liquidity Score analysis, liquidity targets, automated orderbook bot | Flat-rate cloud plans, open source GPL-3.0 | Portfolio dashboard | Open source by Drakkar Software; strong reference for UX |
| [Kairon Labs](https://kaironlabs.com/services) | T3 | Market making, liquidity provision, exchange listing, advisory | Not listed | Not listed | Claims 300+ clients in 4 years; integrated across 100+ exchanges |
| [BeLiquid](https://beliquid.agency/) | T3 | Tailored multi-month liquidity plans, cross-exchange MM with price sync, post-launch MM | Not listed; 3-month plan cited | Real-time dashboards, weekly reports, monthly milestone reviews | Explicitly says it does not inflate volume; claims 500+ pairs, 70+ exchanges |

**Other firms you should study**

| Firm | Tier | Why study them |
| --- | --- | --- |
| [Flowdesk](https://flowdesk.gitbook.io) | T2 | Best public explanation of MMaaS retainer versus loan/call option, with the client defining the strategy under MMaaS |
| Wintermute, GSR, Keyrock, DWF Labs, Auros | T1-T2 | Benchmarks for deal structures; DWF uses discounted token purchases, Auros uses loan + call option with no direct fee ([comparison](https://www.spark.money/tools/crypto-market-maker-comparison)) |
| Enflux | T3 | Retainer-only firm that publicly attacks loan/option deals; a positioning model for you ([Cointelegraph](https://cointelegraph.com/features/market-maker-deals-quietly-killing-crypto-projects)) |
| Gravity Team | T2 | Volatility-reduction focus on mid caps across 30+ exchanges |
| [Hummingbot](https://github.com/hummingbot/hummingbot) | Open source | Apache 2.0 framework with Avellaneda and cross-exchange MM templates and connectors to 140+ venues; mine it for strategy logic and connector edge cases |
| Gotbit, CLS Global, ZM Quant, MyTrade | Defunct / convicted | What not to sell: all charged in the FBI's Operation Token Mirrors (details in the Legal section) |

**Positioning gaps you can take**

- **Published pricing** for managed plans (no T3-T4 competitor reviewed shows it).
- **Sample reports and KPI methodology** (EasyMM and BeLiquid claim results with no method).
- **Exchange-rule compliance tracking** per token (ST thresholds, spread and depth obligations) shown live to the client.
- **One engine, two products:** clients can start self-serve and upgrade to managed without switching vendors.

## Core feature matrix

To match T3-T5 providers, V1 needs 10 strategy capabilities and 6 platform capabilities; everything else can wait for V2. "Pub" = stated on the firm's site, "?" = not stated publicly (they may still offer it).

**Strategy capabilities**

| Capability | What it does | EasyMM | Coinner | OpenLiquid | OctoBot | Kairon | BeLiquid | Your stage |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Two-sided spread quoting | Keeps bid and ask within a target spread | Pub | Pub | Pub | Pub | Pub | Pub | V1 |
| Depth / ladder shaping | Places a ladder of orders to hit depth targets (e.g. $X within ±2%) | ? | Pub (±2% depth shown) | ? | Pub (liquidity targets) | ? | Pub | V1 |
| Inventory-skewed quoting | Shifts quotes to rebalance token/USDT ratio | ? | ? | ? | ? | Pub | ? | V1 |
| Reference price / price sync | Quotes on secondary venues off a primary price | ? | ? | ? | ? | Pub | Pub | V1 |
| Price-band guard | Hard min/max price; pauses or widens outside the band | ? | Pub (pause on adverse moves) | ? | ? | ? | Pub | V1 |
| TWAP / VWAP sell (treasury distribution) | Sells treasury tokens slowly without crashing price | ? | Pub | ? | ? | ? | Pub (sell-pressure absorption) | V1 |
| TWAP buy (buyback) | Executes buybacks | ? | ? | ? | ? | ? | ? | V1 |
| Gap filler / book completeness | Keeps every tick band populated so the chart never shows empty books | ? | ? | ? | ? | ? | ? | V1 |
| Exchange-KPI controller | Auto-adjusts to keep spread/depth/volume above each venue's ST thresholds | Pub (ST recovery) | ? | ? | ? | ? | ? | V1 (your differentiator) |
| Volume module | Generates 24h volume | Pub (restore volumes) | Pub (consistent volume) | Pub (randomized multi-wallet) | ? | ? | No (explicit) | **Not in V1 (Path A); revisit after counsel** |
| Avellaneda-Stoikov / volatility-adaptive spreads | Spread widens with volatility and inventory risk | ? | Pub (auto-adjust) | ? | ? | ? | Pub (adaptive spread) | V2 |
| Cross-exchange hedged MM | Quote on venue A, hedge fills on venue B | ? | ? | ? | ? | Pub | Pub | V2 |
| Multi-pair (TOKEN/USDT + TOKEN/BTC/ETH) triangulation | Keeps cross pairs consistent | ? | ? | ? | ? | ? | Pub (pairs sync) | V2 |
| Launch / TGE mode | Price discovery curve, opening auction behaviour | Pub (pre-TGE) | ? | Pub (bundle launch, DEX) | ? | ? | Pub (price discovery curve) | V2 |
| DEX AMM MM | Swaps and LP management on Uniswap/Pancake/Raydium | ? | Pub | Pub | ? | ? | Pub (partners) | V2 |
| Perp hedging / delta neutral | Hedge inventory on perps | ? | ? | ? | ? | ? | ? | V3 |
| Smart order routing | Route across CEX + DEX by cost | ? | ? | ? | ? | ? | ? | V3 |

**Platform capabilities**

| Capability | Market standard | Your stage |
| --- | --- | --- |
| Trade-only, IP-whitelisted API keys, encrypted at rest | Coinner, OctoBot state it | V1 |
| Real-time client dashboard | EasyMM, BeLiquid, Coinner | V1 |
| Telegram alerts and bot control | Coinner, OpenLiquid | V1 |
| Full order/fill/config audit log | Coinner | V1 |
| Weekly / monthly PDF reports | BeLiquid | V1 (weekly auto), V2 (branded) |
| Templates / setup wizard (first bot live in \~30 min) | Coinner | V1 |
| Affiliate program | Coinner (20% recurring) | V1 |
| Sub-accounts, team roles, presets | Rarely public | V2 |
| White-label for exchanges / launchpads | HollaEx-style | V3 |

## Pricing and revenue models

Launch with **two retainer-based lines (self-serve per bot and managed per token)** plus setup fees and listing bundles; avoid loan/call option deals until V2+ when you have capital and a risk desk.

**The seven models in the market**

| Model | How it works | Who uses it | Fits your V1? |
| --- | --- | --- | --- |
| SaaS per bot | Flat monthly fee per exchange-pair bot; client runs it | Coinner ($350 CEX, $250 DEX), OctoBot | **Yes** |
| Managed retainer (MMaaS) | Monthly fee per token, you run strategy to KPIs; client keeps inventory | Flowdesk, BeLiquid, Enflux, most T3-T4 | **Yes** |
| Loan + call option | Issuer lends tokens; MM brings stablecoins and gets options to buy tokens at a strike | Wintermute, Auros, many T2-T4 | No (needs capital; reputationally criticised as predatory) |
| Discounted token purchase | MM buys tokens below market as payment | DWF Labs | No |
| Profit share / performance fee | % of trading PnL or KPI bonus | Some boutiques | KPI bonus only (PnL share is meaningless when PnL is mostly inventory mark-to-market) |
| Per-service / % of volume | Pay per volume session or trending push | OpenLiquid (1% of volume) | Only if you choose to offer volume products |
| Exchange rebates | Exchange pays maker rebates or zero fees to designated MMs | MEXC, Bybit, Bitget, CoinEx MM programs | **Yes, as cost reduction**; rebates accrue to the account holder, so with client accounts they lower client cost, which you can market |

The call option model is the most common for early-stage tokens but carries the most misaligned incentives, since the MM profits from exercising options when price rises and can sell borrowed inventory ([Flowdesk](https://flowdesk.co/updates/blogs/67215e228e4bf46d9bd3f247/), [crypto.news](https://crypto.news/broken-market-making-deals-derail-promising-projects/)). Positioning as **retainer-only, client-controlled inventory** is a selling point in itself.

**Recommended V1 price list (to validate in your first 10 sales calls)**

| Product | Price | Includes |
| --- | --- | --- |
| Self-serve bot | $299/month per exchange-pair (annual: $249) | Liquidity, depth, TWAP and price-band strategies; dashboard; Telegram alerts; 3-day trial (from Phase 1b) |
| Biconomy launch plan (Phase 1a) | $1,500/month, 3-month minimum; setup fee waived for the first 2 clients in exchange for a case study | 1 token on Biconomy, KPI SLA, live dashboard, Telegram alerts, weekly report |
| Managed Starter | $2,500/month, 3-month minimum | 1 token, up to 3 exchanges, weekly report, KPI SLA |
| Managed Growth | $5,000/month, 3-month minimum | 1 token, up to 6 exchanges, cross-venue price sync, TWAP distribution, daily monitoring call-outs |
| Managed Pro | $8,000-12,000/month | Multiple pairs, launch mode, dedicated manager, custom strategy |
| Setup fee | $1,000-3,000 one-off | Exchange account and API onboarding, KPI audit, strategy design |
| Listing + MM bundle | Custom (listing fee pass-through + 3 months managed) | Exchange intros through our exchange network |
| KPI bonus | 10-20% of monthly fee | Paid if spread/depth/uptime SLAs are hit for the month |
| Affiliate | 20% recurring | Match Coinner; target KOLs, launchpads and listing agents |

Managed prices are estimates positioned below T2 retainers (often $15k-50k/month per [crypto.news](https://crypto.news/how-crypto-market-makers-work-firms-behind-every-trade/)) and above pure SaaS. Accept payment in USDT/USDC; invoice from your operating entity.

**Unit economics at a glance (V1, estimate)**

- 10 managed clients at an average of $4,000 = $40,000 MRR.
- 30 self-serve bots at $299 = \~$9,000 MRR.
- Infra stays under $500/month at this scale, so gross margin is set by people (ops, sales) not servers.

## Client dashboard and reporting

The dashboard is your sales tool: it must prove, per token and per venue, that the client's market meets exchange rules and the SLA, with every number defined the same way in the UI, the report and the contract.

**Metric definitions (put these in the contract annex too)**

| Metric | Definition | Refresh | Stage |
| --- | --- | --- | --- |
| Spread % | (best ask − best bid) / mid × 100, sampled every 5 s | Live | V1 |
| Spread uptime % | Share of samples where spread ≤ SLA target | Live, daily, monthly | V1 |
| Depth ±1% / ±2% / ±5% | USDT value of bids and asks within that band of mid, total and **own share** | Live | V1 |
| Quote uptime % | Share of time the bot had live orders on both sides | Live | V1 |
| 24h volume and own share | Venue-reported volume vs volume where your orders were a counterparty | Hourly | V1 |
| Exchange KPI status | Green/amber/red per venue rule (e.g. MEXC: spread ≤ 2%, 30-day volume ≥ 50k USDT) | Hourly | V1 |
| Inventory balance | Token and USDT per account, value at mid, target ratio and drift | Live | V1 |
| Price vs reference | Deviation of each venue's mid from the reference price | Live | V1 |
| Fills and trades | Every own fill with price, size, side, fee | Live | V1 |
| PnL attribution | Split into: spread capture, fees/rebates, inventory mark-to-market | Daily | V1 (simple), V2 (full) |
| Net tokens sold/bought | Cumulative net flow, key for treasury distribution clients | Daily | V1 |
| Slippage / market impact | For TWAP jobs: average fill vs arrival price and vs VWAP | Per job | V1 |
| Volatility | 1h and 24h realised volatility | Hourly | V2 |
| Cross-venue price parity | Max and average gap between venues | Live | V1 |
| Holder and order-flow stats | Number of distinct external counterparties, trade size distribution | Daily | V2 |

**Screens (V1)**

1. **Overview:** one card per token with KPI status per venue, spread, ±2% depth, 24h volume, inventory value, alerts.
2. **Market view:** live orderbook depth chart with own orders highlighted, recent trades, price chart with own fills.
3. **Bots:** list, status, start/pause/kill, strategy parameters with guardrail limits, change history.
4. **Inventory:** balances per account, ratio drift, rebalance suggestions (manual transfer in V1).
5. **Reports:** weekly and monthly PDF/CSV, downloadable; auto-email and Telegram.
6. **API keys:** add key wizard with permission check (rejects keys with withdrawal enabled), IP whitelist instructions with your static IPs, key health, rotate/revoke.
7. **Settings:** team members (V2), alert routing, Telegram link.

**API key security UX requirements**

- On key submit, call the exchange's permission endpoint where one exists and **reject keys with withdrawal or transfer rights**.
- Show the exact IPs to whitelist and refuse to activate until a signed test request succeeds from those IPs.
- Never display a stored secret again; show only the key prefix and last check time.
- Key events (added, used from a new host, failed auth, revoked) go to the audit log and the client's Telegram.

**Reports**

| Report | Cadence | Content |
| --- | --- | --- |
| Daily digest | Telegram, 09:00 client time | KPI status, incidents, inventory drift |
| Weekly report | PDF + CSV | KPIs vs SLA, depth and spread charts, volume, net flow, PnL split, actions taken |
| Monthly review | PDF + call | SLA compliance for billing, strategy changes, next-month plan |
| Incident report | Within 24 h of an incident | Timeline, impact, root cause, fix |

## Legal, compliance and jurisdiction

Wash trading is now criminally prosecuted against market makers, so the volume decision and the entity choice are the two calls that most affect whether the firm survives; get a crypto lawyer's written opinion before your first managed client. This section is research, not legal advice.

**What enforcement looks like now**

- In October 2024 the FBI created its own token (NexFundAI) as bait and charged market makers ZM Quant, CLS Global, MyTrade and Gotbit with wash trading in [Operation Token Mirrors](https://www.justice.gov/usao-ma/pr/eighteen-individuals-and-entities-charged-international-operation-targeting-widespread); about $25M in crypto was seized and wash-trading bots shut down.
- UAE-registered CLS Global was fined $428,059 and banned from US crypto markets for 3 years ([DOJ](https://www.justice.gov/usao-ma/pr/cryptocurrency-financial-services-firm-sentenced-cryptocurrency-wash-trading)).
- Gotbit's founder got 8 months in prison, the firm forfeited \~$23M and must cease operations for 5 years of probation ([DOJ](https://www.justice.gov/usao-ma/pr/cryptocurrency-financial-services-firm-gotbit-and-founder-sentenced-market-manipulation)). He was arrested in Portugal and extradited: being offshore did not protect him.
- In the EU, MiCA Article 91 prohibits market manipulation including wash trading, layering and spoofing ([ESMA](https://www.esma.europa.eu/publications-and-data/interactive-single-rulebook/mica/article-91-prohibition-market-manipulation)), and Article 92 requires anyone professionally arranging or executing transactions to detect and report suspected abuse.
- Exchanges ban it too: MEXC's ST rules list "a small number of accounts artificially inflating trading volume" as a trigger for ST tags and delisting ([MEXC](https://www.mexc.com/support/articles/4407134392857)). So a volume bot can get your client delisted.

**Volume bot: the two compatible paths**

The engine is designed so you can choose either at the end without a rewrite. The difference is a policy layer plus one optional strategy package.

|  | Path A: compliant only | Path B: volume module, geo-restricted |
| --- | --- | --- |
| What it sells | Spread, depth, price sync, TWAP, KPI compliance; volume grows from real flow | All of Path A + self-matched volume sessions |
| Engine setting | `selfTradePolicy = PREVENT` enforced globally; exchange STP flags on every order | `PREVENT` default; `ALLOW` only for tenants with the volume feature flag |
| Code | `strategies/volume` package not built | Separate package, separate deploy, off by default |
| Client restrictions | None beyond KYB | Block US, EU, UK, Singapore, HK clients and tokens listed on regulated venues |
| Legal exposure | Low (still need KYB and contracts) | High: criminal risk for founders, exchange bans |
| Revenue impact | Lower in the micro-cap segment | Higher short-term |
| Who does this | BeLiquid, Enflux, Flowdesk | EasyMM-style agencies (by marketing), OpenLiquid (DEX) |

A middle option many firms use is **"volume incentive" programs**: trading competitions, maker-taker campaigns run with the exchange, and tight spreads that make it cheap for real traders to trade. These are compatible with Path A.

**Entity options (to confirm with counsel)**

| Jurisdiction | Fit | Licensing note | Rough setup cost |
| --- | --- | --- | --- |
| UAE free zone (RAK DAO, DMCC, IFZA) as a software company | Good for the SaaS line; strong banking to crypto | Software licence is cheap; running trading on clients' behalf can fall under VARA (Dubai) or ADGM rules | $5k-15k + visas |
| UAE VARA / ADGM licensed | Best credibility for managed MM | Full licence, capital and compliance staff | $100k+ |
| BVI / Seychelles | Common for T3-T5 firms | Both now have VASP laws; registration may be needed for managed trading | $3k-10k |
| Singapore / Hong Kong | High credibility | Strict licensing; expensive | $50k+ |
| Estonia / Poland (EU) | EU access | MiCA CASP licence needed for most services since 2024-2026 transition | $30k+ |

A practical V1 structure: **one software entity** (sells the SaaS licence, clients run bots on their own accounts and accept the terms) and the **managed service under the same or a second entity** with a lawyer-drafted MM agreement. Check separately whether any team member's country of residence restricts crypto activity, since that can create personal exposure regardless of where the entity sits.

**Documents you need before client #1**

- [ ] MM Services Agreement: scope, KPIs/SLA, fees, no price or return guarantee, client owns inventory, liability cap, termination, confidentiality
- [ ] Software Terms of Service + Acceptable Use Policy (bans manipulation, pump-and-dump, sanctioned users)
- [ ] Client KYB checklist: company docs, UBOs, token audit, team doxxing, sanctions screening, exchange listing proof
- [ ] Privacy policy and data processing terms
- [ ] Internal market-abuse policy and surveillance log (needed for MiCA-facing clients)
- [ ] Risk disclosure the client signs (inventory loss in crashes, exchange insolvency, API outages)

## Stage 1 (V1): launch-ready MVP spec

V1 ships in two phases on one engine: **Phase 1a** launches 1 Biconomy adapter, 7 strategies, a 4-level kill switch and a read-only client dashboard on 2 small servers; **Phase 1b** adds five venues and self-serve once 1-2 clients pay. V1 is done when 3 paying clients run 30 days with spread and depth SLAs met at least 95% of the time.

**Launch phases (cost-first)**

| Phase | Starts when | Venues | Product | Infra / month (USD, est.) | One-off (USD, est.) |
| --- | --- | --- | --- | --- | --- |
| 1a: Biconomy launch | Now | Biconomy | Managed only; read-only dashboard, Telegram alerts and digest, CSV weekly report, manual USDT invoices | $20-50 (+$100-200 AI tools) | $1k-3k (lawyer-reviewed contract templates, \~$100 test balance) |
| 1b: Multi-venue | 1-2 paying clients signed | + MEXC, Coinstore, LBank, XT, BingX | + self-serve bots, PDF reports, billing, affiliate | $70-370 (+$100-400 AI tools) | $3k-15k entity, funded from setup fees |

**V1 goals and non-goals**

| Goals | Non-goals (later) |
| --- | --- |
| Spot MM on Biconomy first, then 5 more core CEXs, client-funded accounts | DEX, perps, hedging (V2-V3) |
| Managed + self-serve on one engine | Firm capital, token loans |
| Latency under \~150 ms per order round trip is fine | Colocation, sub-ms latency (V3) |
| Multi-tenant from day one (tenant\_id everywhere) | Sub-accounts and team roles (V2) |
| Exchange-KPI compliance as core feature | ML pricing models (V2-V3) |

**Exchange adapters (priority order)**

| # | Exchange | Phase | Why | API notes to check |
| --- | --- | --- | --- | --- |
| 1 | Biconomy | 1a (launch) | Launch venue; direct BD access; one venue is enough to prove KPIs to the first clients | Thin docs; budget extra time; confirm rate limits, batch orders and STP with exchange support |
| 2 | MEXC | 1b | Biggest small-cap venue; clear ST rules; MM program | WS user stream needs listenKey refresh; batch orders; strict rate limits on small accounts |
| 3 | Coinstore | 1b | Core target venue | Thin docs |
| 4 | LBank | 1b | Frequent small-cap listings | Slower WS; test reconnects |
| 5 | XT | 1b | Common T3 venue | Check batch and cancel-all |
| 6 | BingX | 1b | Growing spot listings | Check spot WS order updates |
| Later | Similar venues (Gate, BitMart and others) | On client demand | Same client profile | Use CCXT (Go or a Python sidecar) as a generic adapter; promote to native when a client pays |

**Unified adapter contract (every adapter must implement)**

```go
type Exchange interface {
    Name() string
    Capabilities() Caps            // batch, postOnly, STP modes, cancelAll, wsOrders
    LoadMarkets(ctx context.Context) ([]Market, error) // tick, lot, minNotional
    SubscribeBook(ctx context.Context, sym string, depth int) (<-chan BookEvent, error)
    SubscribeTrades(ctx context.Context, sym string) (<-chan TradeEvent, error)
    SubscribeUser(ctx context.Context) (<-chan UserEvent, error) // orders, fills, balances
    PlaceOrders(ctx context.Context, reqs []OrderReq) ([]OrderAck, error)
    CancelOrders(ctx context.Context, sym string, ids []string) error
    CancelAll(ctx context.Context, sym string) error
    OpenOrders(ctx context.Context, sym string) ([]Order, error)
    Balances(ctx context.Context) (map[string]Balance, error)
    Limiter() RateLimiter          // weight-based, per key and per IP
}
```

Acceptance per adapter: passes the shared conformance test suite (place, amend by cancel/replace, partial fill, cancel-all, WS disconnect + resync, clock skew, rate-limit backoff, precision rounding) against the live venue with a $50 test balance.

**V1 strategies**

| Strategy | Key parameters | Guardrails |
| --- | --- | --- |
| Liquidity / spread bot | target spread %, levels per side, level spacing, size curve, refresh interval, jitter | max order size, max total notional, price band |
| Depth shaper | depth target in USDT for ±1/2/5%, side ratio | inventory caps |
| Inventory skew | target token:USDT ratio, skew strength, max skew | max drift before pause |
| Reference price sync | reference venue(s) or weighted index, max deviation %, follow speed | stale reference timeout |
| Price-band guard | hard floor/ceiling, behaviour outside band (widen, pause, one-sided) | client-signed band changes only |
| TWAP / VWAP sell | total qty, duration, max % of volume, min price | daily cap, pause on drop > X% |
| TWAP buy | total USDT, duration, max price | daily cap |
| Gap filler | max empty tick band, filler size | counts toward inventory caps |
| Exchange-KPI controller | per venue rule set (spread ≤ 2%, volume floor, depth floor) | can only tighten within the guardrails above |
| Volume module | **not built in V1 (Path A)** | self-trade prevention enforced on every order |

Strategies are pure functions of (market state, inventory, params) → desired order set; an **order manager** diffs desired vs live orders and sends minimal cancels/places. This one design choice keeps strategies simple for agents to write and test.

**Risk controls (enforced outside strategies, cannot be overridden by a strategy)**

1. Pre-trade checks on every order: size, notional, price band, distance from reference, tick/lot rounding, self-trade policy.
2. Per-bot limits: max inventory deviation, max notional per minute, max open orders, max daily mark-to-market drawdown.
3. Data guards: cancel all if book data is older than N seconds, if WS is down, or if clock skew exceeds the venue limit.
4. Volatility circuit breaker: widen or pause when 1-minute move exceeds X% or reference venues disagree by more than Y%.
5. **Kill switch at 4 levels:** bot, token, tenant, global. Triggered from portal, Telegram command, risk rule or a CLI. A kill means cancel-all on every affected account, then lock.
6. Dead-man's switch: if the engine heartbeat stops, a watchdog process on a second host runs cancel-all for all accounts.
7. Every limit change is logged with who, what, before, after.

**Security baseline**

- API secrets stored with **envelope encryption**: each secret encrypted with a data key; data keys wrapped by a cloud KMS key (AWS KMS or GCP KMS) or self-hosted Vault transit. Plaintext exists only in the trading process memory.
- The portal and API can write secrets but never read them back.
- Static egress IPs on trading hosts; client keys whitelisted to them; reject keys with withdraw/transfer rights.
- Portal: email + TOTP or passkey 2FA, session timeouts, RBAC (owner, viewer) in V1.
- Admin access only over WireGuard/Tailscale; no public SSH; least-privilege cloud IAM.
- Append-only audit log (orders, fills, config, key events, logins).
- Secrets never in logs, traces or Telegram messages; log scrubbing tests in CI.
- Encrypted backups, tested restore.

**Lean deployment**

- Phase 1a: 1 small trading VPS (2-4 vCPU, 4-8 GB) in the region closest to Biconomy's servers (measure in week 1), with a static IP, \~$10-40/month.
- Phase 1a: 1 watchdog VPS (\~$4-6/month) with its own static IP; clients whitelist both IPs. It also runs the API behind Cloudflare.
- Postgres + TimescaleDB and NATS on the trading host (no managed services); nightly encrypted backups to the Cloudflare R2 free tier.
- Portal on Cloudflare Pages/Workers free tier; Prometheus + Grafana self-hosted with Telegram alerts (add Loki in Phase 1b).
- Phase 1b: upgrade the trading host to 4 vCPU / 16 GB, move the API to its own small host, and switch to managed Postgres when you pass \~10 clients.

**V1 PRD modules (one PRD per module for your agents)**

| PRD | Module | Done when |
| --- | --- | --- |
| PRD-01 | Core domain + config (tenants, tokens, venues, accounts, bots) | Schema migrated, CRUD API, tenant isolation tests |
| PRD-02 | Adapter SDK + conformance suite | Suite runs against a mock venue |
| PRD-03..08 | One adapter per exchange (Biconomy in 1a, five more in 1b) | Passes conformance on live venue |
| PRD-11 | Market data service (books, trades, reference price) | Book rebuilt from snapshots + deltas, gap detection |
| PRD-12 | Order manager (desired-vs-live diff) | No orphan orders after 24 h chaos test |
| PRD-13 | Strategy runtime + 9 strategies (7 at Biconomy launch) | Each passes backtest-on-recorded-data + paper mode |
| PRD-14 | Risk engine + kill switch + watchdog | Kill to zero open orders in under 5 s on all venues |
| PRD-15 | Secrets service (KMS) | Pen-test checklist passes |
| PRD-16 | Metrics + KPI engine | Matches metric definitions table exactly |
| PRD-17 | Client portal | All V1 screens; Lighthouse and auth tests |
| PRD-18 | Reports (PDF/CSV, Telegram digest) | Weekly report auto-sent for test tenant |
| PRD-19 | Billing + affiliate (crypto invoices) | Invoice, payment status, referral attribution |
| PRD-20 | Ops: deploy, backup, monitoring, runbooks | Restore drill and kill drill documented |

## Stage 2 (V2): growth, established MM firm

V2 starts when you pass \~15 managed clients or \~100 live bots, and adds DEX liquidity, hedged cross-venue MM, a full client portal with sub-accounts and presets, and horizontally scaled infrastructure.

**Entry triggers (start V2 when 2+ are true)**

- More than 15 managed tokens or 100 live bots.
- Clients ask for DEX pools or BTC/ETH pairs on a regular basis.
- One trading host exceeds 50% CPU at peak or one IP hits rate limits weekly.
- You hire your first trading ops person.

**New strategies and features**

| Feature | Detail |
| --- | --- |
| Volatility-adaptive quoting (Avellaneda-Stoikov style) | Spread and skew from realised volatility, inventory and order-flow imbalance |
| Cross-exchange hedged MM | Quote on a thin venue, hedge fills on the deepest venue for that token |
| Multi-pair triangulation | Keep TOKEN/USDT, TOKEN/BTC, TOKEN/ETH consistent |
| Launch / TGE mode | Opening price discovery curve, staged depth build-up, anti-sniper first minutes |
| Treasury programs | Scheduled multi-venue distribution and buyback with client approval workflow |
| DEX v1 | EVM (BSC/PancakeSwap, Base, Ethereum/Uniswap v3) and Solana (Raydium, Orca): price sync between CEX and pool, concentrated liquidity range management, MEV-protected routing |
| Liquidity analytics | Market quality score per venue, competitor-MM detection, toxic-flow tagging |
| Strategy backtester | Replay recorded order books to test parameter changes before going live |
| Exchange MM program automation | Track each venue's MM obligations and rebate tier, alert before you miss them |

**Client portal upgrades**

- Organisations with team members and roles (owner, trader, viewer, finance).
- Sub-account management where venues support it; per-sub-account budgets.
- Strategy presets ("New listing", "ST rescue", "Steady distribution", "Quiet market") with client-safe parameter ranges.
- Approval workflow: parameter changes outside the preset range need owner approval.
- Branded reports, custom KPI targets per venue, monthly SLA invoice credit automation.
- Public status page and incident history.
- Client API (read metrics, start/pause bots) for larger projects.

**Infrastructure upgrades**

| Area | V1 | V2 |
| --- | --- | --- |
| Compute | 2 hosts | Engine sharded by venue across 3-6 hosts, auto-failover per shard |
| IPs | 2 static IPs | Pool of static IPs, keys pinned per IP group to spread rate limits |
| Messaging | NATS single node | NATS JetStream cluster (3 nodes) |
| Database | Postgres + Timescale on host | Managed Postgres with replica; Timescale or ClickHouse for ticks |
| Secrets | Cloud KMS | KMS + HSM-backed keys, per-tenant key, quarterly rotation |
| Chain access | None | Paid RPC (Alchemy/QuickNode/Helius) + private tx relays |
| Observability | Self-hosted Grafana | Grafana Cloud or self-hosted HA, on-call paging (PagerDuty/Opsgenie) |
| Security | Checklist | External pen test, bug bounty, SOC 2 readiness work starts |

**V2 operations**

- 24/7 coverage with 2-3 ops staff across at least two time zones.
- Weekly risk review of every client's inventory exposure.
- Exchange relationship manager covering MM program renewals and listing pipeline.

## Stage 3 (V3): T1-T2 institutional MM firm

V3 is a different business: you trade firm capital (token loans, own inventory, perps), so it needs a licensed entity, a risk desk, a low-latency engine and audited controls before the code matters.

**Entry triggers**

- Profitable V2 with 50+ tokens and 12+ months of clean operating history.
- $2M+ of firm trading capital available (estimate; T1 desks run far more).
- Licensed entity (e.g. VARA/ADGM, MiCA CASP or equivalent) and an independent compliance officer.

**Institutional engine**

| Component | Spec |
| --- | --- |
| Hot path | Rust (or C++) per-venue gateways and quoting loop; lock-free queues; kernel-bypass networking only where colocated |
| Venue placement | Servers in the same cloud region/zone as each major venue's matching engine (most large CEXs run on AWS Tokyo or Singapore); measure tick-to-trade |
| Latency target | Tick-to-order under 1 ms internal; network round trip set by venue location |
| Market data | Full L2/L3 books, normalised, recorded to object storage for research |
| Pricing | Fair-value models from cross-venue order flow, perps basis and funding |

**Cross-venue smart order routing and hybrid liquidity**

- Router picks venue and order type by expected cost: fees, depth, latency, gas, MEV risk.
- CEX + DEX hybrid: quote CEX books and manage AMM ranges from one inventory view; rebalance with on-chain transfers and OTC.
- **Delta-neutral hedging:** hold spot inventory for quoting, hedge net delta on perps (Binance, Bybit, OKX, Hyperliquid); manage funding cost and basis risk.
- Inventory and capital moved by a treasury service with multi-sig and withdrawal allowlists (this is where withdrawal-enabled keys appear, so they live in a separate, isolated custody system).

**Institutional risk engine**

- Real-time firm-wide exposure by token, venue, counterparty and chain.
- Value-at-risk and stress tests (−50% in 1 hour, venue insolvency, stablecoin depeg).
- Venue counterparty limits (max capital per exchange).
- Option book risk for loan + call deals (Greeks, exercise scenarios).
- Pre-trade and post-trade surveillance for spoofing, layering and self-trades.

**Compliance and audit**

- Immutable audit store (WORM storage) of orders, quotes, config and decisions.
- Market abuse surveillance with suspicious-order reports (MiCA Article 92 style).
- SOC 2 Type II, ISO 27001, annual external audits.
- Client and counterparty KYB, sanctions screening, travel-rule tooling for transfers.

**Business lines unlocked**

- Loan + call option and retainer deals for funded launches.
- OTC desk and treasury management for foundations.
- Exchange-side liquidity (designated MM for exchanges, white-label for launchpads).

## System architecture and data model

Every order passes market data → strategy → risk → order manager → adapter in one process, so the risk engine is the single gate no strategy can bypass, and V2/V3 scale by sharding this same pipeline per venue.

&#91;embedded content: V1 architecture · trading host, watchdog host, Biconomy first then 5 venues\]

The API never touches exchanges directly: it writes config and kill commands that the risk engine enforces, and the watchdog on the second host cancels everything if the engine's heartbeat stops.

**Mermaid version for your PRDs and agents**

```mermaid
flowchart LR
  subgraph Client
    U[Client users] --> P[Portal - Cloudflare]
    T[Telegram bot]
  end
  P --> API[API service - Go]
  T --> API
  API --> PG[(Postgres + Timescale)]
  API -- config / kill --> BUS{{NATS}}
  subgraph TH[Trading host - static IP]
    MD[Market data] --> ST[Strategy runtime]
    ST --> RK[Risk engine]
    RK --> OM[Order manager]
    OM --> AD[Venue adapters]
  end
  BUS --> RK
  AD <--> EX[(Exchanges: Biconomy in 1a, then MEXC, Coinstore, LBank, XT, BingX)]
  EX --> MD
  AD --> KMS[Cloud KMS - decrypt keys at start]
  TH --> PG
  TH --> MON[Prometheus / Grafana / Loki]
  MON --> ALERT[Telegram alerts]
  WD[Watchdog host] -. heartbeat .- TH
  WD -- cancel-all --> EX
```

**Where V2 and V3 plug in**

- V2: run one engine shard per venue group on separate hosts; add `dex-gateway` (EVM + Solana) beside `Venue adapters`; NATS becomes a JetStream cluster; add a `backtest` service reading recorded books.
- V3: replace the adapter + order manager hot path with Rust gateways per colocated venue; add `router` (smart order routing), `hedger` (perps delta) and `treasury` (custody, transfers) services; risk engine becomes firm-wide.

**Core data model (V1)**

| Table | Key fields | Notes |
| --- | --- | --- |
| tenants | id, name, plan, kyb\_status | Every other table carries tenant\_id |
| users | id, tenant\_id, email, role, mfa | Owner/viewer in V1 |
| tokens | id, tenant\_id, symbol, contract, chain |  |
| venues | id, name, adapter, rules\_json | Exchange KPI rules (ST thresholds) live here |
| accounts | id, tenant\_id, venue\_id, key\_ref, ip\_group, status | key\_ref points to the encrypted secret, never the secret |
| secrets | id, ciphertext, wrapped\_dek, kms\_key\_id, created\_at | Write-only from API |
| bots | id, tenant\_id, account\_id, symbol, strategy, params\_json, limits\_json, state |  |
| orders | id, bot\_id, venue\_order\_id, side, price, qty, status, ts | Hypertable |
| fills | id, order\_id, price, qty, fee, fee\_asset, ts | Hypertable |
| balances | account\_id, asset, free, locked, ts | Snapshot every 60 s |
| book\_snapshots | venue, symbol, ts, bids, asks | Sampled every 5 s for KPI engine |
| kpi\_samples | bot\_id, ts, spread, depth\_1, depth\_2, depth\_5, uptime | Feeds dashboard and SLA billing |
| audit\_log | id, actor, action, before, after, ts | Append-only |
| invoices | id, tenant\_id, period, amount, status, tx\_hash | Crypto payments |

**Key internal events (NATS subjects)**

| Subject | Producer → consumer |
| --- | --- |
| `md.book.<venue>.<symbol>` | Market data → strategies, KPI engine |
| `bot.desired.<bot>` | Strategy → risk engine |
| `bot.approved.<bot>` | Risk engine → order manager |
| `exec.report.<account>` | Adapter → order manager, ledger |
| `ctl.kill.<scope>` | API, Telegram, risk rules → risk engine, watchdog |
| `ops.heartbeat` | Engine → watchdog |

## Infrastructure and operating costs

V1 Phase 1a runs on about **$20-50/month of infra** (\~$120-270 with AI and office tooling) and under **$3k one-off** before client #1; Phase 1b rises to \~$190-830/month, V2 to \~$2.4k-8.8k and V3 to \~$22k-95k+ before staff. All figures are estimates from typical 2026 list prices; confirm vendor quotes before budgeting.

**Monthly cost by stage (USD, estimate)**

| Item | V1 Phase 1a (Biconomy) | V1 Phase 1b (6 venues) | V2 | V3 |
| --- | --- | --- | --- | --- |
| Trading compute | $10-40 (1 VPS, 2-4 vCPU / 4-8 GB) | $50-120 (4 vCPU / 16 GB) | $400-1,500 (3-6 hosts, sharded) | $5,000-25,000 (dedicated/colocated per major venue) |
| Standby, watchdog, API host | $4-6 (watchdog also runs the API) | $20-50 | Included above | Included above |
| Static IPs | $0 (included with VPS) | $0-15 | $30-100 (IP pool) | $100-500 |
| Database and storage | $0 (on host) + $0 backups (R2 free tier) | $0 (on host) + $5-15 backups | $150-500 (managed Postgres + replica, tick store) | $1,000-5,000 (ClickHouse cluster, data lake) |
| Messaging | $0 (NATS on host) | $0 (NATS on host) | $100-300 (JetStream cluster) | $500-2,000 |
| Secrets / KMS / HSM | $1-3 | $1-10 | $50-300 | $3,000-20,000 (custody platform + HSM) |
| Portal hosting (Cloudflare) | $0 (free tier) | $0-25 | $25-200 | $200-1,000 |
| Observability and paging | $0 (self-hosted, Telegram) | $0 (self-hosted, Telegram) | $150-500 | $1,000-5,000 |
| Market / reference data | $0 (public exchange feeds, free CoinGecko tier) | $0-130 | $200-1,000 | $2,000-10,000 (historical L2 vendors) |
| Blockchain RPC | $0 (CEX only) | $0 (CEX only) | $100-600 | $2,000-10,000 |
| Security testing | $0 (checklist) | $0 (checklist) | $700-2,000 (pen test + bounty, amortised) | $5,000-15,000 (SOC 2, ISO, audits amortised) |
| AI coding tools | $100-200 | $100-400 | $400-1,500 | $2,000+ |
| Email, domain, docs, CRM | $5-20 (free tiers) | $20-60 | $100-300 | $500-2,000 |
| Total infra + tooling | \~$120-270 | \~$190-830 | \~$2,400-8,800 | \~$22,000-95,000+ |

**One-off costs**

| Item | V1 Phase 1a | V1 Phase 1b | V2 | V3 |
| --- | --- | --- | --- | --- |
| Entity setup | $0 until client #1 is ready to sign; then set up from the setup fee (confirm timing with counsel) | $3k-15k | Second entity or licence upgrade $10k-50k | Licence $100k+ |
| Legal docs (MM agreement, ToS, KYB) | $1k-3k (templates + one lawyer review) | $2k-7k (full set) | Updates $2k-5k | Full compliance programme |
| Exchange test balances | \~$100 (Biconomy only) | \~$250 ($50 × 5 venues) | \~$1k | Firm capital $2M+ |
| Brand and website | In-house | In-house | In-house | In-house |

**People (the real cost driver)**

| Stage | Team | Monthly (estimate) |
| --- | --- | --- |
| V1 | Core team + agents in 1a; 1 part-time trading ops contractor from client #2; 1 sales/BD on commission | $1k-3k |
| V2 | 2 engineers, 2-3 ops (24/7), 1 BD, 1 account manager, part-time compliance | $12k-30k |
| V3 | Quant, low-latency engineers, risk, compliance officer, security, ops, BD (15-40 people) | $150k-500k+ |

**V1 cost rules:** one venue (Biconomy) until revenue, one region, database and NATS on the trading host, Cloudflare and R2 free tiers, self-hosted monitoring, manual USDT invoicing, no paid data feeds, and every new adapter or host upgrade triggered by a signed client rather than a forecast.

## Tech stack, repo layout and AI-agent execution plan

Use **Go for the engine and API, TypeScript/React for the portal, Postgres + TimescaleDB and NATS**, in one monorepo where interfaces and conformance tests are written before any adapter or strategy, so agents work in parallel against fixed contracts.

**Stack decision**

| Layer | Choice | Why | Rejected |
| --- | --- | --- | --- |
| Engine, adapters, risk, API | Go | Strong concurrency for many WS feeds, single static binary, fast compiles, agents write idiomatic Go well; CCXT also ships a Go edition for fallback adapters | Python (GIL and runtime errors at scale), Rust (slower to build with agents; keep for V3 hot path) |
| Portal | TypeScript, React (Next.js or Vite) on Cloudflare | Team's existing stack; free hosting |  |
| Database | Postgres 16 + TimescaleDB | One DB for config, ledger and time series in V1 | Separate tick DB until V2 |
| Messaging | NATS (JetStream in V2) | Tiny ops footprint, request/reply + streams | Kafka (overkill) |
| Cache / state | In-process + NATS KV | Avoids running Redis in V1 |  |
| Secrets | Cloud KMS envelope encryption | Cheap, audited | Plain env vars |
| Reports | Go HTML templates → PDF (headless Chromium) | Same data layer |  |
| V3 hot path | Rust gateways | Latency |  |

**Monorepo layout**

```text
mm-platform/
  CLAUDE.md / AGENTS.md        # agent rules: style, tests, forbidden actions
  docs/prd/                    # PRD-01 ... PRD-20 (from the V1 table)
  docs/adr/                    # architecture decision records
  engine/
    cmd/engine/                # trading process
    cmd/watchdog/              # dead-man's switch on second host
    cmd/recorder/              # records books/trades for replay
    cmd/mmctl/                 # ops CLI (kill, pause, status)
    internal/domain/           # tenants, tokens, venues, accounts, bots, orders
    internal/adapters/         # one folder per venue + ccxt fallback
    internal/adapters/conformance/
    internal/marketdata/
    internal/ordermanager/
    internal/strategy/         # liquidity, depth, skew, refsync, band, twap, gapfill, kpi
    internal/strategy/volume/  # build tag, only if Path B is chosen
    internal/risk/
    internal/secrets/
    internal/kpi/
  api/                         # REST + WebSocket for portal, auth, billing
  portal/                      # React client dashboard + admin console
  sim/                         # mock exchange + order book replay
  infra/                       # docker compose, provisioning, runbooks
```

**Agent workflow rules**

1. **Contract first:** the Architect agent writes `domain`, the `Exchange` interface, the strategy interface and the conformance suite; humans review before anything else starts.
2. **Mock exchange before real exchange:** `sim/` implements a matching engine so every strategy and risk test runs offline and deterministically.
3. **One PRD = one branch = one agent session.** Adapters run in parallel (one agent per venue) because they only touch their own folder.
4. **Test gates:** unit tests, conformance suite, 24 h paper run on live data and a replay test per strategy before merge.
5. **Human-only zones:** `risk/`, `secrets/`, kill switch and anything that sets limits need line-by-line human review plus an Auditor agent pass.
6. **Agents never see live secrets.** Use testnet or $50 test accounts with separate keys; production secrets only in KMS.
7. **ADR for every structural choice**, so later agents keep context.

Map roles to the AI sub-agent team: Architect owns contracts and ADRs, Planner splits PRDs into tasks, Backend agents own adapters and strategies, Frontend and UI/UX own the portal, Auditor owns risk/secrets review, Documenter owns runbooks.

**V1 build plan (core team + agents)**

**Phase 1a: Biconomy launch (\~8 weeks)**

1. Weeks 1-2: ADRs, domain schema, `Exchange` interface, conformance suite, mock exchange (PRD-01, 02).
2. Weeks 2-3: Biconomy adapter, market data service, order manager (PRD-03, 11, 12).
3. Weeks 3-5: 7 launch strategies (spread, depth, inventory skew, price band, TWAP sell, TWAP buy, Exchange-KPI controller), risk engine, kill switch, watchdog, paper mode (PRD-13, 14).
4. Weeks 5-6: secrets service, KPI engine, read-only client dashboard and Telegram digest (PRD-15, 16, core of 17).
5. Weeks 6-8: pre-launch drills, 2-week pilot on small balances, first paid client.

**Phase 1b: after 1-2 paying clients (\~6 weeks)**

1. Weeks 1-4: MEXC, Coinstore, LBank, XT and BingX adapters in parallel, one agent per venue (PRD-04 to 08); reference price sync and gap filler strategies.
2. Weeks 3-6: self-serve onboarding, PDF reports, billing and affiliate, ops hardening, host upgrade (rest of PRD-17, 18, 19, 20).

**Later stages**

| Stage | Duration (estimate) | Team |
| --- | --- | --- |
| V2 | 5-7 months after V1 launch | Core team + 2 engineers + agents |
| V3 | 12-24 months after V2, gated by capital and licence | 10+ engineers incl. low-latency and quant |

## Critical risks and pitfalls

The four risks that end small MM firms are legal action over volume, a client wiped out in a crash, a leaked API key and an exchange banning your IPs; each has a control built into V1.

| Risk | How it happens | Impact | V1 mitigation |
| --- | --- | --- | --- |
| Wash-trading liability | Self-matched volume for a client; sting tokens like NexFundAI; exchange surveillance | Criminal charges, client delistings, exchange blacklist | Volume decision documented; STP on by default; KYB; AUP banning manipulation; surveillance log |
| Inventory wipeout in a crash | Token drops 60% in minutes; bot keeps buying the dip on all venues | Client loses most of its USDT; dispute, churn | Volatility breaker, max inventory deviation, max daily drawdown, one-sided mode, client-signed price band |
| Getting picked off | Stale quotes while the reference venue moves; arbitrage bots hit you | Steady bleed of client inventory | Stale-data cancel, reference-price sync, quote refresh with jitter, min distance from fair value |
| Rate-limit ban | Too many cancels/replaces per second; many keys on one IP | IP or account banned during a launch | Weight-based limiter per key and per IP, order diffing (minimal churn), backoff on 429/418, IP pool in V2, MM-program API tiers |
| API key theft | DB leak, log leak, compromised laptop, supply-chain attack | Client funds traded away (withdrawals disabled, but a thief can still trade against itself) | KMS envelope encryption, no-readback API, trade-only key check, IP whitelist, dependency pinning, 2FA, WireGuard-only admin |
| Orphan orders | Engine crash leaves orders live | Unmanaged risk | Order manager reconciles on start; watchdog cancel-all on missed heartbeat |
| Exchange outage or insolvency | Venue freezes withdrawals or API (FTX-style) | Client funds stuck | Per-venue exposure shown to client; recommend inventory caps per venue; incident runbook |
| Precision and rule bugs | Wrong tick/lot rounding, min notional | Rejected orders, gaps in book, ST risk | Market metadata refresh, conformance tests per venue |
| Bad clients | Rug pulls, scam tokens, sanctioned founders | Legal and exchange relationship damage | KYB, sanctions screening, right to terminate |
| Client misreading PnL | Token falls, client blames the MM | Churn, disputes | PnL attribution split; risk disclosure; weekly report narrative |
| Single point of failure (one operator) | The only on-call person is asleep or offline during an incident | ST tags, angry clients | Auto-kill rules, Telegram paging, a second ops person by client #5 |
| Agent-written code defects | Plausible code with subtle risk bugs | Real money losses | Human-only review zones, replay + paper gates, mutation tests on risk module |
| Exchange ToS conflict | Many accounts or keys from one entity; account sharing | Account freezes | Each client uses its own KYC'd account; get written MM status from each venue |

**Pre-launch drills (do all before client #1)**

- [ ] Kill-switch drill: global kill to zero open orders on all venues in under 5 seconds
- [ ] Crash drill: replay a recorded −40% hour and confirm breakers fire
- [ ] Disconnect drill: drop WS and network on the trading host; watchdog cancels everything
- [ ] Key leak drill: rotate every client key within 1 hour using the runbook
- [ ] Restore drill: rebuild the trading host from backup and resume

## Decisions you still need to make

Six of eight decisions remain open before PRD-01 starts; the volume-bot choice is the only one that changes code scope, and the plan works either way.

| # | Decision | Options | Recommendation | Changes |
| --- | --- | --- | --- | --- |
| 1 | Volume bot | Path A compliant only / Path B geo-restricted module | Decided: Path A now, revisit only after counsel's written opinion | Builds `strategies/volume` or not; contracts and client screening |
| 2 | Entity jurisdiction | UAE free zone, BVI/Seychelles, licensed UAE, EU | UAE free-zone software entity for V1, after lawyer review | Banking, client geography, invoices |
| 3 | Launch venues | Biconomy first or several venues at once | Decided: Biconomy only until 1-2 paying clients, then MEXC, Coinstore, LBank, XT, BingX | Build time |
| 4 | Hosting region | Tokyo or Singapore | Measure latency to Biconomy in week 1; re-check when Phase 1b venues are added | Infra |
| 5 | Self-serve at launch or managed only | Both / managed first | Managed first for 1-2 months, open self-serve once ops is stable | Portal scope |
| 6 | Price list | Table in Pricing section | Validate with first 10 prospects | Revenue |
| 7 | Brand and firm name | Under an existing company brand or a new brand | Separate brand to isolate risk | Marketing |
| 8 | First hire | Trading ops vs sales | Trading ops (24/7 coverage) | Risk |

## Sources

- [EasyMM](https://www.easymm.io/), [Coinner Market Maker](https://marketmaker.coinner.co/), [OpenLiquid](https://openliquid.io/), [Kairon Labs services](https://kaironlabs.com/services), [BeLiquid](https://beliquid.agency/), [OctoBot Market Making listing](https://www.goodfirms.co/software/octobot-market-making) (the OctoBot MM site itself did not load)
- [Flowdesk on retainer vs loan/call](https://flowdesk.co/updates/blogs/67215e228e4bf46d9bd3f247/), [Flowdesk approach](https://flowdesk.gitbook.io), [Spark MM comparison](https://www.spark.money/tools/crypto-market-maker-comparison), [Cointelegraph on loan option deals](https://cointelegraph.com/features/market-maker-deals-quietly-killing-crypto-projects), [crypto.news on MM retainers](https://crypto.news/how-crypto-market-makers-work-firms-behind-every-trade/)
- [DOJ: Operation Token Mirrors charges](https://www.justice.gov/usao-ma/pr/eighteen-individuals-and-entities-charged-international-operation-targeting-widespread), [DOJ: CLS Global sentence](https://www.justice.gov/usao-ma/pr/cryptocurrency-financial-services-firm-sentenced-cryptocurrency-wash-trading), [DOJ: Gotbit sentence](https://www.justice.gov/usao-ma/pr/cryptocurrency-financial-services-firm-gotbit-and-founder-sentenced-market-manipulation)
- [ESMA: MiCA Article 91](https://www.esma.europa.eu/publications-and-data/interactive-single-rulebook/mica/article-91-prohibition-market-manipulation), [MEXC ST Warning Rules](https://www.mexc.com/support/articles/4407134392857), [MEXC Market Maker Program](https://www.mexc.com/support/articles/17827791520875), [Bybit MM Incentive Program](https://www.bybit.com/en/help-center/article/Introduction-to-the-Market-Maker-Incentive-Program)
- [Hummingbot](https://github.com/hummingbot/hummingbot)
