# Anchor Router — Pitch

> Why this exists, who hurts today, the market, why now, the before/after, and why Stellar makes it possible.

Pair-reads with [README.md](./README.md) (overview + quickstart) and [ARCHITECTURE.md](./ARCHITECTURE.md) (technical deep dive). This is the convincing-material file.

---

## Table of contents

1. [The problem](#1-the-problem)
2. [Market opportunity](#2-market-opportunity)
3. [Why now](#3-why-now)
4. [The solution](#4-the-solution)
5. [Why Stellar](#5-why-stellar)
6. [Sources](#6-sources)

---

## 1. The problem

### The pain

The Stellar ecosystem has **20+ active regulated anchors** — Cowrie (Nigeria), ClickPesa (East Africa), Yellow Card (34 African countries), Settle Network (Argentina), Tempo (EU), Bitnob, Bitso, MoneyGram USDC corridor, Vibrant, Conduit, Flutterwave-via-Stellar, Onafriq, and others. Each is a regulated entity offering fiat on/off-ramps for specific corridors.

A Stellar fintech today — a wallet, a B2B payments app, a neobank, a marketplace — must integrate each anchor separately:

- Read each anchor's **SEP-1** `stellar.toml` for metadata
- Implement **SEP-10** auth handshake per anchor (each has different signing-key + challenge format)
- Implement **SEP-12** KYC submission per anchor (each has different required fields)
- Implement **SEP-38** quote requests per anchor
- Implement **SEP-24** interactive deposit/withdraw per anchor (each has different UX webhooks)
- Implement **SEP-31** programmatic sends per anchor (each has different webhook formats)
- Handle each anchor's distinct error envelopes, rate-limit headers, sandbox auth quirks

**Cost: 6–12 weeks of engineering per anchor.** Result: most Stellar fintechs ship with **1 or 2** anchors integrated and take whatever rate is offered. Anchor competition is muted because integrators can't price-shop in real time.

### Who hurts: the buyer persona

**CTO of a Stellar fintech** — a wallet, a B2B payments app, a neobank, a marketplace. They want to ship 20+ corridors and they have engineering capacity for 1–2 integrations per quarter. The gap is the entire product.

### Why nobody has built this

SDF's anchor-platform.stellar.org docs describe **the spec** — they're not a runtime aggregator. The reference implementations are for the **anchor side** (helping a regulated entity stand up SEP endpoints), not the **integrator side** (helping fintechs consume them). Builders have always been the customers, never the addressed users.

### Cost asymmetry

Stellar fees are $0.000001 per transaction. Traditional correspondents charge **7–12% per cross-border B2B settlement** (IMF, November 2025). The gap is enormous — but only realizable if you can route to the cheapest licensed anchor for any given corridor. Without an aggregator, you can't.

## 2. Market opportunity

### TAM

| Metric | Figure | Source |
|---|---|---|
| **Plaid** (the comp — "one API for many banks") | $13.4B valuation 2021, ~$700M ARR 2024 | Bloomberg / Sacra |
| **Stripe Connect** (the platform comp) | 5M+ active platforms, multi-billion ARR | Stripe press |
| Stablecoin B2B payments 2025 | **~$240B** (60% of $400B total stablecoin volume) | Bessemer, FXC Intel |
| Growth: stablecoin B2B 2023 → 2025 | **~100×** | Bessemer Stablecoins Atlas |
| Active Stellar anchors globally | 20+ regulated | Stellar ecosystem directory |
| Global cross-border B2B flows | ~$33T/year, $2.5T trade-finance gap | ICC Trade Register 2025 |

### Comparable cross-border / stablecoin B2B fundings

| Company | Stage | Source |
|---|---|---|
| **Tazapay** (multi-rail cross-border B2B) | $36M Series B Aug 2025 + extension Mar 2026, $10B annualized, **300% YoY**, co-led by **Ripple + Circle Ventures** | PR Newswire |
| **Conduit** (stablecoin cross-border B2B) | $36M Series A May 2025, **Circle Ventures led** | CoinDesk |
| **Bridge** (stablecoin payments) | **Acquired by Stripe for $1.1B Oct 2024** — largest crypto-fintech M&A on record | Stripe press |
| **Airwallex** (multi-currency virtual accounts) | $1.2B ARR Mar 2026 (from $600M end-2024), **$8B valuation** | Sacra |
| **Yellow Card** (B2B-pivot Stellar anchor) | $88M raised, $6B+ processed, 34 African countries, **Mastercard partner** May 2026 | Yellow Card press, Mastercard release |

### The monotonicity argument

As the Stellar anchor count grows (2-3× since 2023, accelerating), **integration cost compounds while the aggregator's value compounds faster**. The product gets more valuable with every new anchor SDF brings into the ecosystem — same dynamic that made Plaid more valuable with every new bank.

A Stellar fintech that integrates 20 anchors directly is doing 20 × 6–12 weeks of work, then doing it again every time an SEP version bumps. With Anchor Router, they integrate once and inherit every future anchor automatically.

## 3. Why now

Six 2024–2026 shifts that make this the right moment to plant the flag:

1. **Stablecoin B2B 100× growth** 2023 → 2025 (Bessemer Stablecoins Atlas). The volume curve is here; integrators urgently need infra.
2. **Stripe acquired Bridge for $1.1B** in October 2024 — largest crypto-fintech M&A on record. Enterprise-grade stablecoin rails are now a boardroom topic at every Series B+ fintech.
3. **Yellow Card pivots to B2B** in January 2026 + **Mastercard partnership** in May 2026 — the Stellar anchor ecosystem is consolidating into enterprise customers (and competing for fintech integrators).
4. **Tazapay + Conduit Series A/B rounds** in 2025 (both Circle Ventures-backed) — top crypto investors are signaling that cross-border stablecoin B2B is the wedge of the decade.
5. **SDF 2026 stated priorities** include "cross-border / asset adoption" and "enterprise / institutional" — direct ecosystem-strategy alignment.
6. **Stellar Year in Review 2025** confirms ~200–300% YoY growth in anchor-mediated B2B volume — the curve we need to ride.

This combination — exploding volume + enterprise-grade rails now standard + investor consensus + SDF strategic alignment + zero on-Stellar aggregator competitor — is the rare moment when an opinionated infra product wins fast.

## 4. The solution

A B2B HTTP API that gives fintechs **one integration** for the entire Stellar anchor network.

- Fintech POSTs `{ sourceAsset, destAsset, sourceAmount }` with an API key (`dr_live_…`).
- The backend fans out to every healthy registered anchor's SEP-38 endpoint in parallel with a 2-second per-anchor timeout.
- Responses are ranked by destination amount (best deal wins for the customer).
- The chosen quote + every candidate response + total fan-out latency are persisted for analytics.
- The fintech receives a single JSON response with the winner and a `candidates[]` array showing what each anchor offered (transparency over black-box pricing).

### Before / after

| Dimension | Status quo (per-anchor direct integration) | With Anchor Router |
|---|---|---|
| Time to ship N corridors | 6–12 weeks × N (one team integrating one at a time) | **1 integration**; corridors arrive as anchors register |
| FX rate competition | None — fintech takes whatever the one integrated anchor offers | **Every quote is the best of N parallel SEP-38 responses** |
| Anchor failure handling | If your one anchor goes down, your product goes down | Health-monitored allowlist; failed anchors silently skipped per-request |
| Audit / transparency | "Trust the rate the anchor quoted us" | Every losing candidate logged + viewable per quote |
| Onboarding new anchor to your product | New 6–12 week project | Anchor self-registers via SEP-1 TOML; we pick them up automatically |
| Customer view of fees | Implicit, baked into FX spread | Explicit `fee_bps` per candidate in every response |
| p99 latency for quote request | Variable, sequential per-anchor | Bounded at ~2.1s by per-anchor timeout |

### What this backend specifically does

- Periodic SEP-1 TOML fetching + caching + health monitoring per anchor (60-second interval)
- Parallel SEP-38 quote routing (single `Promise.all` with AbortSignal timeouts)
- Customer signup + JWT-authed dashboard for API key management
- API key issuance (`dr_live_<32 hex>`), bcrypt-hashed in DB, shown to user ONCE on creation
- Three in-process mock anchors so the demo works without external dependencies (real-anchor integrations are tracked roadmap items)
- A public, rate-limited `/v1/demo/quote` endpoint that runs the routing engine without an API key

### What it does NOT do (yet — every item is on the roadmap)

- Real anchor integrations (Cowrie, ClickPesa, Yellow Card, etc.) — mock-only
- SEP-10 wallet authentication orchestration across anchors
- SEP-12 KYC composition (one customer object → many anchor KYC profiles)
- SEP-31 transactional execution (we quote; the customer's wallet does the SEP-31 send)
- Webhook fan-out and retries
- Redis-based hot quote cache
- Soroban fee-collection smart contract (the on-chain revenue-share with anchors)
- Multi-language SDKs (we ship raw HTTP + curl examples)
- Real-time WebSocket quote streaming

## 5. Why Stellar

Anchor Router is a **Stellar-only product by construction**:

- **SEP-1, SEP-10, SEP-12, SEP-24, SEP-31, SEP-38** are Stellar-specific HTTP standards. No other chain ecosystem has a comparable cross-anchor metadata + auth + KYC + quote + transactional protocol family.
- Stellar's anchor ecosystem (regulated entities offering fiat ramps via well-defined SEP protocols) has no peer on Ethereum or Solana — those chains route through CEXes or bespoke OTC, not through standardized regulated anchors.
- The economics matter: routing a small-value cross-border payment (median Africa remittance ~$200) requires fee-per-tx in fractions of a cent. Stellar's **$0.000001** fee makes per-quote economics work; Ethereum's $1–$20 doesn't.

### Honest "where Stellar is overkill"

The quote-routing engine itself is HTTP fan-out — pure SEP-1 reading + SEP-38 calling. **No transactions get submitted to the chain by the routing service itself.** We don't need Soroban, we don't need claimable balances, we don't need anything beyond the SDK's basic types and HTTP semantics. The Stellar protocol underpins the **anchors we route across**, not the routing service itself.

A Soroban fee-collection contract (where anchors auto-share routing fees on-chain) is a v2 roadmap item — that's where the protocol re-enters as more than an HTTP standard.

## 6. Sources

- [Stellar 2025 Year in Review](https://stellar.org/blog/ecosystem/stellar-2025-year-in-review)
- [Bessemer Stablecoins Atlas](https://www.bvp.com/atlas/stablecoins-from-defi-primitive-to-global-financial-infrastructure)
- [FXC Intel — stablecoins 2025 roundup](https://www.fxcintel.com/research/reports/ct-stablecoins-2025-roundup)
- [Tazapay Series B (PR Newswire)](https://www.prnewswire.com/news-releases/tazapay-raises-36m-in-total-series-b-funding-to-scale-next-generation-payment-rails-globally-circle-ventures-leads-extension-302725915.html)
- [Conduit Series A (CoinDesk, May 28 2025)](https://www.coindesk.com/business/2025/05/28/conduit-raises-36m-to-expand-stablecoin-based-cross-border-payments-beyond-swift)
- [Airwallex valuation (Sacra)](https://sacra.com/c/airwallex/)
- [Yellow Card / Mastercard partnership (Cointelegraph)](https://cointelegraph.com/news/visa-yellow-card-stablecoin-payments-africa)
- [Yellow Card pivot to B2B (Techpoint Africa)](https://techpoint.africa/insight/techpoint-digest-1216/)
- [ICC Trade Register 2025 commentary](https://iccwbo.org/wp-content/uploads/sites/3/2025/10/ICC-Market-Commentary_Trade-Register-2025.pdf)
- [IMF cross-border payments diagnostic (Nov 5 2025)](https://www.imf.org/en/publications/technical-assistance-reports/issues/2025/11/05/south-africa-technical-assistance-report-cross-border-payments-south-africa-zimbabwe-571586)
- [Stellar Anchor Platform docs (SEP-31)](https://developers.stellar.org/docs/platforms/anchor-platform/sep-guide/sep31)
- [SEP-38 spec](https://github.com/stellar/stellar-protocol/blob/master/ecosystem/sep-0038.md)
