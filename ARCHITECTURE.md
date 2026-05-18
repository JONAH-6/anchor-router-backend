# Anchor Router — Architecture

> Technical deep dive: system architecture, the parallel SEP-38 routing engine, anchor health state machine, dual-auth flow, mock-anchor pattern, DB schema, full API reference, configuration, deploy, security, repo layout, roadmap.

Pair-reads with [README.md](./README.md) (overview + quickstart) and [PITCH.md](./PITCH.md) (problem + market + why now). This file is for engineers who need to understand or modify the backend.

---

## Table of contents

1. [System architecture](#1-system-architecture)
2. [How quote routing works](#2-how-quote-routing-works)
3. [The mock-anchor pattern](#3-the-mock-anchor-pattern)
4. [Database schema](#4-database-schema)
5. [API reference](#5-api-reference)
6. [Authentication: dual mode](#6-authentication-dual-mode)
7. [Configuration](#7-configuration)
8. [Local development](#8-local-development)
9. [Production deployment](#9-production-deployment)
10. [Security model](#10-security-model)
11. [Repository layout](#11-repository-layout)
12. [Known limitations & roadmap](#12-known-limitations--roadmap)

---

## 1. System architecture

```mermaid
flowchart LR
    Customer[Fintech customer<br/>or curl]
    Browser[Browser — companion frontend repo<br/>localhost:3000 / Vercel]
    API[Express 5 API<br/>localhost:3001 / Render]
    DB[(PostgreSQL 17<br/>local Docker<br/>or Neon in prod)]
    Job[Background job<br/>setInterval 60s]
    A1[Mock anchor A — Lagos<br/>in-process at /mock/anchor-a]
    A2[Mock anchor B — Nairobi<br/>in-process at /mock/anchor-b]
    A3[Mock anchor C — Johannesburg<br/>in-process at /mock/anchor-c]
    LA[Live anchor<br/>e.g. Cowrie SEP-38 endpoint<br/>future contributor work]

    Customer -- "POST /v1/quotes<br/>Bearer dr_live_..." --> API
    Browser -- "JSON + JWT" --> API
    API <--> DB
    API -- "parallel SEP-38 fan-out<br/>Promise.all + 2s timeout" --> A1
    API --> A2
    API --> A3
    API -.-> LA
    Job -- "every 60s<br/>fetch /.well-known/stellar.toml" --> A1
    Job --> A2
    Job --> A3
    Job -.-> LA
```

Three things are happening continuously:

1. **Customers POST quotes.** Routes through `apiKeyRequired` middleware in `src/apiKeys/middleware.ts`, hits `routeQuote()` in `src/quotes/service.ts`, which fans out to every healthy anchor in parallel.
2. **Browser users POST quotes too,** but via the public rate-limited `/v1/demo/quote` endpoint with no API key — that's the live "Try the demo" widget on the frontend.
3. **A background job polls SEP-1 TOMLs every 60 seconds** (`startAnchorRefreshJob` in `src/anchors/service.ts`). Each anchor's `health_status` flips between `up` / `down` / `unknown` based on whether their TOML responded. The quote engine only fans out to anchors marked `up`.

**The mock anchors are routes on the same Express app.** No separate process. No external HTTP. The backend serves both `/v1/quotes` (the routing engine) and `/mock/anchor-{a,b,c}/.well-known/stellar.toml` + `/mock/anchor-{a,b,c}/quote` (the mock anchors). The routing engine fetches the mocks the same way it would fetch a real anchor — over plain HTTP — so the abstraction is honest. Swap a mock for Cowrie's live endpoint and nothing else changes.

## 2. How quote routing works

`routeQuote()` in `src/quotes/service.ts` is the heart of the system. Sequence:

```mermaid
sequenceDiagram
    autonumber
    participant FE as Customer / curl
    participant API as POST /v1/quotes
    participant Auth as apiKeyRequired
    participant DB as Postgres
    participant Engine as routeQuote()
    participant A1 as Anchor A
    participant A2 as Anchor B
    participant A3 as Anchor C

    FE->>API: { sourceAsset, destAsset, sourceAmount }<br/>Authorization: Bearer dr_live_xxx
    API->>Auth: verify api key
    Auth->>DB: SELECT api_keys WHERE key_prefix=$1 AND revoked_at IS NULL
    Auth->>Auth: bcrypt.compare(rawKey, key_hash)
    Auth->>DB: UPDATE api_keys SET last_used_at = NOW() (fire-and-forget)
    Auth-->>API: { customer.id }
    API->>Engine: routeQuote(params)
    Engine->>DB: SELECT anchors WHERE health_status='up' AND toml_cache IS NOT NULL
    par parallel fetch with 2s per-anchor timeout
        Engine->>A1: POST /quote { sell_asset, buy_asset, sell_amount }
        A1-->>Engine: { buy_amount, price, fee_bps } or error
    and
        Engine->>A2: POST /quote ...
        A2-->>Engine: ...
    and
        Engine->>A3: POST /quote ...
        A3-->>Engine: ...
    end
    Engine->>Engine: filter winners (destAmount !== null && error === null)<br/>sort by destAmount descending<br/>chosen = winners[0]
    Engine-->>API: { candidates[], chosen, totalLatencyMs }
    API->>DB: INSERT quotes (customer_id, source/dest, chosen_anchor_id, best_dest_amount, raw_responses, latency_ms)
    API-->>FE: 201 { quoteId, chosen, candidates, totalLatencyMs }
```

### Anchor health state machine

```mermaid
stateDiagram-v2
    [*] --> unknown : Seeded into anchors table
    unknown --> up : SEP-1 TOML 200 OK<br/>toml_cache populated
    unknown --> down : fetch failed or non-200
    up --> down : subsequent fetch failed
    down --> up : subsequent fetch 200 OK
    up --> up : refresh cycle, still healthy
```

The 60-second refresh is `setInterval` in `startAnchorRefreshJob()` (`src/anchors/service.ts`). On each tick:

1. `SELECT id, slug, toml_url FROM anchors`
2. For each anchor, `fetch(toml_url, { signal: AbortSignal.timeout(5000) })`
3. On 200, parse the TOML body, store in `toml_cache` JSONB, set `health_status='up'`, update `toml_fetched_at` and `health_checked_at`
4. On non-200 or timeout, set `health_status='down'`, update `health_checked_at`

`routeQuote()` filters anchors with `WHERE health_status = 'up' AND toml_cache IS NOT NULL` — so a down anchor is silently skipped on the next quote request. No retries within a single quote, no half-state.

### Why parallel + per-anchor timeout

Sequential fan-out would serialize the slowest anchor's latency. Twenty anchors at 500ms each = 10 seconds. Parallel with `Promise.all` and `AbortSignal.timeout(2000)` = bounded at 2 seconds total. The slow anchors return an `error: "HTTP 500"` or `error: "timeout"` entry in `candidates[]` and the winner is selected from whichever finished in time. The fintech customer always gets a response within ~2.1 seconds in the worst case.

### Why rank by `buy_amount`, not `price`

`price` is the rate-per-unit ratio. `buy_amount` is the actual destination-currency amount the customer receives after fees. Two anchors can quote the same `price` but one charges 50 bps and the other charges 25 bps — the lower-fee one wins on `buy_amount`. We rank by what the customer **actually receives**, not the headline rate.

## 3. The mock-anchor pattern

The three mock anchors in `src/anchors/mock.ts` are not test scaffolding — they're shipping fixtures. The verified flow runs against them; running it against external testnet anchors would mean:

- External anchors are rate-limited; reviewers running the demo would hit limits
- External anchors flap (their stellar.toml goes 503 randomly)
- The demo would be non-deterministic — the chosen anchor would depend on whose endpoint was healthiest at the time

The mocks solve all three. They give realistic SEP-1 TOML output, realistic SEP-38 quote responses, and the routing engine treats them identically to a real anchor (it just fetches HTTP).

### `MOCK_ANCHORS` spec

`src/anchors/mock.ts` defines an array of `MockAnchorSpec`:

```ts
{
  slug: "anchor-a",
  name: "Anchor A (Lagos)",
  jurisdiction: "Nigeria",
  pairs: {
    USD: { NGN: 0.985, KES: 0.978, GHS: 0.981 },
    EUR: { NGN: 0.983 },
  },
  feeBps: 50,
  description: "Demo NGN-focused West Africa anchor. Replace with Cowrie / Yellow Card in production.",
}
```

`pairs[src][dst]` is a multiplier against canonical mid-market rates (`MID_RATE` map in the same file). For a USD→NGN quote:

```
gross_dest = source_amount * (MID_RATE.NGN / MID_RATE.USD) * pairs.USD.NGN
net_dest = gross_dest * (1 - fee_bps / 10_000)
price = net_dest / source_amount
```

The three mocks have different specialisms by design:

- `anchor-a` (Lagos) — best NGN rate (multiplier 0.985), 50 bps fee
- `anchor-b` (Nairobi) — best KES rate (0.991), 35 bps fee
- `anchor-c` (Johannesburg) — best ZAR rate (0.994), 25 bps fee

So a USD→NGN quote is won by `anchor-a`, USD→KES is won by `anchor-b`, USD→ZAR by `anchor-c`. The routing engine doesn't know any of this — it sees three SEP-38 responses and picks the highest `buy_amount`.

### Replacing a mock with a live anchor

Real-anchor integration is a roadmap item. The process:

1. Remove (or keep, doesn't matter) the mock's entry in `MOCK_ANCHORS`
2. INSERT a row into the `anchors` table with `slug='cowrie'`, `name='Cowrie'`, `toml_url='https://cowrie.io/.well-known/stellar.toml'`, `is_mock=FALSE`
3. The 60s health monitor will pick it up on the next tick
4. `routeQuote()` will fan out to its SEP-38 endpoint (read from the cached TOML's `ANCHOR_QUOTE_SERVER`) automatically

No code change required for the routing engine. That's the win of treating mocks as fixtures over the same interface as live anchors.

## 4. Database schema

```mermaid
erDiagram
    customers ||--o{ api_keys : "issues"
    customers ||--o{ quotes : "requests"
    anchors ||--o{ quotes : "wins"

    customers {
        uuid id PK
        text email UK
        text password_hash
        text company_name
        timestamptz created_at
    }
    api_keys {
        uuid id PK
        uuid customer_id FK
        text label
        text key_prefix "first 12 chars of full key"
        text key_hash "bcrypt of full key"
        timestamptz last_used_at
        timestamptz revoked_at
        timestamptz created_at
    }
    anchors {
        uuid id PK
        text slug UK
        text name
        text toml_url
        jsonb toml_cache "parsed SEP-1"
        timestamptz toml_fetched_at
        text health_status "up | down | unknown"
        timestamptz health_checked_at
        bool is_mock
        timestamptz created_at
    }
    quotes {
        uuid id PK
        uuid customer_id FK
        text source_asset
        text dest_asset
        numeric source_amount
        uuid chosen_anchor_id FK
        numeric best_dest_amount
        jsonb raw_responses "all candidate responses for audit"
        int latency_ms
        timestamptz created_at
    }
```

Migrations live in `migrations/*.sql` and run idempotently on every boot via `src/db/migrate.ts`. `001_init.sql` is the only one today.

**JSONB usage:** `anchors.toml_cache` holds the parsed SEP-1 TOML (output of `parseSimpleToml()`), `quotes.raw_responses` holds the full `candidates[]` array. Querying inside JSONB is intentionally avoided — the dashboard surfaces the top-level columns; deep audit happens via stellar.expert links and tx_hash lookups. Adding indexes on JSONB paths is a roadmap item if the analytics surface grows.

## 5. API reference

All routes mounted in `src/index.ts`:

### Public

| Method | Path | Rate-limited | Handler | Purpose |
|---|---|---|---|---|
| GET | `/health` | no | inline | Boot probe; returns network + env |
| GET | `/v1/anchors` | no | `src/anchors/routes.ts` | List of registered anchors with SEP-1 highlights + health |
| GET | `/v1/anchors/:slug` | no | `src/anchors/routes.ts` | Single anchor with full cached TOML |
| POST | `/v1/demo/quote` | 30 / 5min / IP | `src/quotes/routes.ts` `demoQuotesRouter` | Quote without an API key — for browser demo widget |
| GET | `/mock/anchor-{a,b,c}/.well-known/stellar.toml` | no | `src/anchors/mock.ts` | Mock SEP-1 endpoint |
| POST | `/mock/anchor-{a,b,c}/quote` | no | `src/anchors/mock.ts` | Mock SEP-38 endpoint |

### Dashboard (JWT bearer)

| Method | Path | Rate-limited | Handler |
|---|---|---|---|
| POST | `/auth/signup` | 20 / 15min / IP | `src/auth/routes.ts` |
| POST | `/auth/login` | 20 / 15min / IP | `src/auth/routes.ts` |
| GET | `/auth/me` | no | `src/auth/routes.ts` |
| GET | `/api-keys` | no | `src/apiKeys/routes.ts` |
| POST | `/api-keys` | no | `src/apiKeys/routes.ts` |
| DELETE | `/api-keys/:id` | no | `src/apiKeys/routes.ts` |

### API (API key bearer, `dr_live_…`)

| Method | Path | Handler |
|---|---|---|
| POST | `/v1/quotes` | `src/quotes/routes.ts` |
| GET | `/v1/quotes` | `src/quotes/routes.ts` |
| GET | `/v1/quotes/:id` | `src/quotes/routes.ts` |

### Example: route a quote

```bash
curl http://localhost:3001/v1/quotes \
  -X POST \
  -H "Authorization: Bearer dr_live_190cfd281e0a14c03088e1aa..." \
  -H "Content-Type: application/json" \
  -d '{ "sourceAsset": "USD", "destAsset": "NGN", "sourceAmount": 1000 }'
```

Response (with three healthy mock anchors):

```json
{
  "quoteId": "8ec38120-21e3-4cfb-8787-2ee54d4f6f2f",
  "chosen": {
    "anchorSlug": "anchor-a",
    "anchorName": "Anchor A (Lagos)",
    "destAmount": 1617123.75,
    "price": 1617.1237,
    "feeBps": 50,
    "latencyMs": 11,
    "error": null
  },
  "candidates": [
    { "anchorSlug": "anchor-a", "destAmount": 1617123.75, "feeBps": 50, ... },
    { "anchorSlug": "anchor-b", "destAmount": 1598186.7,  "feeBps": 35, ... },
    { "anchorSlug": "anchor-c", "destAmount": 1594852.875, "feeBps": 25, ... }
  ],
  "totalLatencyMs": 17
}
```

## 6. Authentication: dual mode

```mermaid
flowchart TD
    Req[Incoming request]
    Bearer{Authorization<br/>Bearer header?}
    Prefix{Token starts with<br/>dr_live_ ?}
    JWT[authRequired middleware<br/>jwt.verify with JWT_SECRET]
    ApiKey[apiKeyRequired middleware<br/>bcrypt.compare against key_hash]
    Dash[Dashboard routes<br/>/auth/me, /api-keys/*]
    API[API routes<br/>/v1/quotes/*]
    Reject[401 Unauthorized]

    Req --> Bearer
    Bearer -- no --> Reject
    Bearer -- yes --> Prefix
    Prefix -- yes --> ApiKey
    Prefix -- no --> JWT
    JWT --> Dash
    ApiKey --> API
```

Two parallel auth modes, one Bearer header. The middlewares inspect the token prefix to decide which path to take:

- **`authRequired`** (`src/auth/middleware.ts`) — used by dashboard routes. Verifies a JWT signed with `JWT_SECRET`. Explicitly **rejects** tokens that start with `dr_live_` so an API key can't accidentally be used to access dashboard surfaces.
- **`apiKeyRequired`** (`src/apiKeys/middleware.ts`) — used by API routes. Looks up by the 12-char `key_prefix` (O(1) indexed lookup), then bcrypt-compares the full Bearer value against `key_hash`. Updates `last_used_at` fire-and-forget. Rejects revoked keys.

### API key format

Keys look like: `dr_live_190cfd281e0a14c03088e1aa92c5e8b3`

- `dr_live_` — 8-char human-readable prefix; identifies live (vs future test) keys at a glance in logs
- 32 hex chars (16 random bytes) — cryptographic strength

The DB stores:

- `key_prefix` = first 12 chars (`dr_live_190c`) — indexed for fast lookup
- `key_hash` = `bcrypt(rawKey, 12)` — slow to brute-force

Verification is constant-time at the bcrypt level. Even if an attacker knows the prefix, they can't reverse the hash to derive the remaining 32 hex chars in any tractable timeframe.

### One-time key visibility

When a customer creates an API key via `POST /api-keys`, the raw key string is returned in the response **once**:

```json
{
  "id": "...",
  "label": "Production",
  "keyPrefix": "dr_live_190c",
  "key": "dr_live_190cfd281e0a14c03088e1aa92c5e8b3",
  ...
}
```

Subsequent `GET /api-keys` listings omit the `key` field — only the prefix is shown. This forces customers to save the key on creation; if they lose it, they revoke + create new. No "show me my key again" recovery path. Standard for production-grade API key management (Stripe, AWS, GitHub PATs all work this way).

## 7. Configuration

All env vars are Zod-validated at boot in `src/env.ts`. The process exits with a clear error if any required var is missing or malformed.

| Variable | Required | Description |
|---|---|---|
| `DATABASE_URL` | yes | Postgres URL. `sslmode=require` auto-enables TLS (`src/db/pool.ts` `needsSsl()`). |
| `PORT` | no (default 3001) | Render injects this in production |
| `NODE_ENV` | no (default `development`) | `development` / `production` / `test` |
| `JWT_SECRET` | yes | Min 32 chars; `openssl rand -hex 64` |
| `SECRET_ENCRYPTION_KEY` | yes | 32-byte hex (64 chars); `openssl rand -hex 32`. Reserved for future per-customer signing-key storage; not currently load-bearing. |
| `STELLAR_NETWORK` | yes | `testnet` / `public`. UI labeling + future Stellar SDK switches. |
| `PUBLIC_BASE_URL` | yes | Public URL where this backend is reachable. Mock anchors emit their `ANCHOR_QUOTE_SERVER` in stellar.toml as `${PUBLIC_BASE_URL}/mock/<slug>`. **In production, set this to your Render URL** or mock-anchor TOML fetches will silently fail. |
| `FRONTEND_ORIGIN` | no | Comma-separated CORS allowlist. `http://localhost:3000` is **always** allowed in code regardless. |

## 8. Local development

Prerequisites: Docker, Node 22+, openssl.

```bash
# 1. Postgres
docker compose up -d              # postgres on :5432

# 2. Secrets
openssl rand -hex 64              # → JWT_SECRET
openssl rand -hex 32              # → SECRET_ENCRYPTION_KEY

# 3. Env
cp .env.example .env
# Paste the secrets. Keep PUBLIC_BASE_URL=http://localhost:3001 for local.

# 4. Run
npm install
npm run dev                        # tsx watch on :3001
```

Expected boot output:

```
[migrate] applying 001_init.sql
[migrate] applied 1 migration(s)
[seed] registered anchor anchor-a → http://localhost:3001/mock/anchor-a/.well-known/stellar.toml
[seed] registered anchor anchor-b → http://localhost:3001/mock/anchor-b/.well-known/stellar.toml
[seed] registered anchor anchor-c → http://localhost:3001/mock/anchor-c/.well-known/stellar.toml
[seed] complete
[boot] anchor-router backend listening on :3001
[boot] stellar network: testnet
[boot] cors allowlist: http://localhost:3000, http://127.0.0.1:3000
[boot] public base url: http://localhost:3001
```

Verify everything works:

```bash
# Health
curl http://localhost:3001/health

# After a few seconds (for the 60s job to fire), all 3 anchors should show health=up
curl http://localhost:3001/v1/anchors | jq '.[] | { slug, healthStatus, demoFeeBps }'

# Public demo quote
curl http://localhost:3001/v1/demo/quote \
  -X POST -H 'Content-Type: application/json' \
  -d '{ "sourceAsset": "USD", "destAsset": "NGN", "sourceAmount": 1000 }' | jq
```

`docker compose down -v` wipes Postgres for a clean slate.

## 9. Production deployment

### Database — Neon

1. [neon.tech](https://neon.tech) → create project, copy pooled connection string (contains `sslmode=require`).

### Backend — Render Web Service

1. Push this repo to GitHub.
2. [Render dashboard](https://dashboard.render.com) → New → Web Service → connect repo.
3. Settings:
   - Environment: Node
   - Build command: `npm install && npm run build`
   - Start command: `npm start`
   - Plan: Free
4. Environment variables:
   - `NODE_ENV=production`
   - `DATABASE_URL` = Neon string
   - `JWT_SECRET` = `openssl rand -hex 64`
   - `SECRET_ENCRYPTION_KEY` = `openssl rand -hex 32`
   - `STELLAR_NETWORK=testnet`
   - `PUBLIC_BASE_URL` = your Render service URL (e.g. `https://anchor-router-backend.onrender.com`) — **must be set, or mock-anchor TOMLs will reference localhost and break in production**
   - `FRONTEND_ORIGIN` = leave blank initially; set after frontend deploys
5. Deploy. Render runs `npm install && npm run build` → `npm start` → migrations + seed run idempotently.
6. After deploy, update `PUBLIC_BASE_URL` to the actual Render URL Render assigned, and trigger a Manual Deploy to apply.
7. Once the companion frontend deploys, set `FRONTEND_ORIGIN` to its production URL and Manual Deploy again.

The `render.yaml` Blueprint provisions the service with non-secret env vars pre-filled. Secret values stay `sync: false` and you set them manually.

### Free-tier caveat

Render's free Web Service spins down after 15 min of inactivity. First request after cold start can take ~30 sec. Acceptable for a demo. Upgrade to Starter ($7/mo) for always-on.

### Alternative hosts

The repo ships a production multi-stage Dockerfile (non-root user, `npm ci --omit=dev`). Build with `docker build -t anchor-router .` then deploy to Fly.io machines, Railway, Cloud Run, or self-host.

## 10. Security model

| Concern | Mitigation | Where |
|---|---|---|
| Cross-origin abuse | CORS allowlist via `FRONTEND_ORIGIN`; localhost always permitted | `src/index.ts` `ALLOWED_ORIGINS` |
| Common web attacks | `helmet()` security headers — HSTS, X-Frame-Options, X-Content-Type-Options, Referrer-Policy | `src/index.ts` |
| Brute-force auth | `express-rate-limit`: 20 attempts / 15min / IP on `/auth/signup` + `/auth/login` | `src/index.ts` `authLimiter` |
| Public demo abuse | `express-rate-limit`: 30 / 5min / IP on `/v1/demo/quote` | `src/quotes/routes.ts` `demoLimiter` |
| Reverse-proxy spoofing | `app.set("trust proxy", 1)` for Render's X-Forwarded-For | `src/index.ts` |
| Password storage | bcryptjs 12 rounds | `src/auth/hash.ts` |
| API key storage | Stored as bcrypt hash + 12-char prefix; raw key shown to customer ONCE on creation; revoked keys filtered out at auth time | `src/apiKeys/middleware.ts`, `src/apiKeys/routes.ts` |
| JWT theft | 7-day expiry, signed with `JWT_SECRET` from env, Bearer in `Authorization` header | `src/auth/middleware.ts` |
| Replay / CSRF | Not applicable — Bearer tokens (not cookies) → no implicit credential submission | — |
| TLS | Terminated automatically by Render + Vercel edges | — |
| Mixing auth modes | JWT and API key paths explicitly separated; `authRequired` rejects API keys, `apiKeyRequired` rejects JWTs | `src/auth/middleware.ts`, `src/apiKeys/middleware.ts` |

## 11. Repository layout

```
backend/
├── migrations/
│   └── 001_init.sql        Initial schema (customers, api_keys, anchors, quotes)
├── src/
│   ├── index.ts            App entry — helmet + CORS + rate-limit + routers + boot
│   ├── env.ts              Zod-validated env loader
│   ├── db/
│   │   ├── pool.ts         pg.Pool with auto-SSL detection
│   │   └── migrate.ts      Idempotent migration runner
│   ├── auth/
│   │   ├── hash.ts         bcrypt + AES-256-GCM helpers
│   │   ├── middleware.ts   signToken() + authRequired() (JWT-only)
│   │   └── routes.ts       POST /auth/{signup,login}, GET /auth/me
│   ├── apiKeys/
│   │   ├── middleware.ts   apiKeyRequired() (bcrypt-compare against key_hash)
│   │   └── routes.ts       GET/POST /api-keys, DELETE /api-keys/:id
│   ├── anchors/
│   │   ├── routes.ts       GET /v1/anchors, GET /v1/anchors/:slug
│   │   ├── service.ts      parseSimpleToml(), refreshAnchorToml(), startAnchorRefreshJob()
│   │   └── mock.ts         MOCK_ANCHORS spec + in-process SEP-1/SEP-38 handlers
│   ├── quotes/
│   │   ├── routes.ts       POST/GET /v1/quotes (API key) + POST /v1/demo/quote (public)
│   │   └── service.ts      routeQuote() — the parallel fan-out engine
│   └── seed.ts             Idempotent registration of the 3 mock anchors
├── docker-compose.yml      Local Postgres 17
├── Dockerfile              Production multi-stage build
├── Dockerfile.dev          Dev image
├── render.yaml             Render Blueprint
├── tsconfig.json
├── package.json
├── ARCHITECTURE.md         ← you are here
├── PITCH.md                Why this exists + market + why Stellar
├── README.md               Overview + quickstart + links
└── .env.example
```

## 12. Known limitations & roadmap

Each item is a scoped task (1–3 days) — clean contribution entry points:

- **Integrate Cowrie anchor (production)** — replace `anchor-a` mock with live Cowrie SEP-1 + SEP-38 endpoints. Includes SEP-10 auth handshake.
- **Integrate ClickPesa anchor** — same shape, East Africa corridor.
- **Integrate Yellow Card anchor** — same shape, multi-country.
- **Integrate Settle Network** — Argentinian peso corridor.
- **Integrate MoneyGram USDC corridor** — global cash-in/out.
- **SEP-10 auth orchestration** — once we have live anchors, a wallet handshake per anchor is needed before any transactional flow (SEP-31). Currently the API only quotes.
- **SEP-12 KYC composition** — single customer record → many anchor KYC profiles, all kept in sync via SEP-12 callbacks.
- **SEP-31 transactional execution** — after the customer accepts a quote, build and submit the SEP-31 send. Today the customer's wallet does this off-platform.
- **Redis quote cache** — short-TTL cache of common quote requests to reduce anchor load + improve p99.
- **Real-time WebSocket quote streaming** — push best-rate updates as anchors' SEP-38 quotes change.
- **Soroban fee-collection contract** — anchor revenue-share on-chain. Currently we'd take a flat platform fee at the application layer.
- **Multi-language SDKs** — TypeScript, Python, Go, Ruby. Today the API ships curl + raw HTTP.
- **HA quote engine** — replace `setInterval` health monitor with BullMQ + leader election so multi-instance Render deploys don't double-poll.
- **Upgrade SEP-1 parser** — replace the home-grown `parseSimpleToml()` with `@iarna/toml` for full TOML spec support (arrays, nested tables, etc.).
- **Anchor SLA enforcement** — Soroban contract that slashes anchor stake when their `health_status` falls below SLA thresholds.
- **Bulk-quote endpoint** — `POST /v1/quotes/batch` for fintechs routing many quotes in parallel.
