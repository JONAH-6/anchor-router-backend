# Anchor Router — Backend

> The B2B API + quote-routing engine for Anchor Router. One HTTP call from a fintech customer fans out to every healthy Stellar anchor in parallel, ranks their SEP-38 quotes by destination amount, and returns the winner plus every loser for transparency.

This repo is a standalone GitHub repository — no monorepo glue, no shared build pipeline. A separate frontend (Next.js developer dashboard + public marketing site) consumes this API, but you can develop, deploy, and exercise this backend without it. The only coupling is `FRONTEND_ORIGIN`, used by the CORS allowlist.

What lives here: the Express server, the Postgres schema, the SEP-1 TOML fetcher, the parallel SEP-38 routing engine, the API-key authentication layer, and three in-process mock Stellar anchors that ship with the demo. Every endpoint can be exercised with `curl`.

---

## Documentation in this repo

- **[PITCH.md](./PITCH.md)** — Why this exists. 6–12 weeks per anchor integration is the entire product for Stellar fintechs; Plaid is the $13.4B comp; stablecoin B2B grew 100× from 2023→2025; Stripe paid $1.1B for Bridge. The market, the comparable funding, the why-now thesis, and the before/after.
- **[ARCHITECTURE.md](./ARCHITECTURE.md)** — How it works. System diagram, parallel SEP-38 routing sequence, anchor health state machine, dual-auth flow, mock-anchor pattern, ER diagram, full API reference, Render+Neon deploy walkthrough, security model, repo layout, roadmap.
- **README.md** (this file) — Overview, stack, local quickstart. Read in 60 seconds.

---

## Stack

| Layer | Choice | Version |
|---|---|---|
| Runtime | Node.js | 22+ |
| Framework | Express | 5 |
| DB driver | `pg` raw | 8 |
| DB | Postgres | 17 (local) / Neon (prod) |
| Dashboard auth | JWT bearer (jsonwebtoken) | 9 |
| API auth | bcrypt-hashed API keys (`dr_live_…`) | bcrypt |
| At-rest encryption | AES-256-GCM | node crypto |
| Validation | Zod | 4 |
| Security headers | helmet | 8 |
| Rate limiting | express-rate-limit | 8 |
| Stellar | `@stellar/stellar-sdk` | 15 |
| Dev runner | tsx (watch) | 4 |
| Deploy target | Render Web Service (free tier) | — |

---

## Quickstart (local dev)

Prerequisites: Docker, Node 22+, openssl.

```bash
docker compose up -d              # postgres on :5432

openssl rand -hex 64              # → JWT_SECRET
openssl rand -hex 32              # → SECRET_ENCRYPTION_KEY

cp .env.example .env              # paste the secrets; keep PUBLIC_BASE_URL=http://localhost:3001

npm install
npm run dev                        # tsx watch on :3001
```

First boot registers 3 mock anchors (Lagos, Nairobi, Johannesburg) and starts the 60-second SEP-1 TOML refresh job. Within seconds all three should show `health=up`. Verify:

```bash
curl http://localhost:3001/health
curl http://localhost:3001/v1/anchors | jq '.[] | { slug, healthStatus, demoFeeBps }'

curl http://localhost:3001/v1/demo/quote \
  -X POST -H 'Content-Type: application/json' \
  -d '{ "sourceAsset": "USD", "destAsset": "NGN", "sourceAmount": 1000 }' | jq
```

Full local-dev walkthrough + production deploy guide: see [ARCHITECTURE.md §8–9](./ARCHITECTURE.md#8-local-development).

---

## API surface (5-second skim)

```
Public:     GET /health, GET /v1/anchors, GET /v1/anchors/:slug, POST /v1/demo/quote
Mock:       GET /mock/anchor-{a,b,c}/.well-known/stellar.toml, POST /mock/anchor-{a,b,c}/quote
Dashboard:  POST /auth/{signup,login}, GET /auth/me, GET/POST/DELETE /api-keys
API:        POST /v1/quotes, GET /v1/quotes, GET /v1/quotes/:id
```

Full table with auth modes, rate-limits, example request/response in [ARCHITECTURE.md §5](./ARCHITECTURE.md#5-api-reference).

---

## License

MIT.

**Companion frontend repository:** the Next.js developer dashboard + public marketing site lives in a separate GitHub repository (link it here once you push it: `https://github.com/<your-org>/anchor-router-frontend`). It calls this backend at the URL configured in its `NEXT_PUBLIC_API_URL` env var.
