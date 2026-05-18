import type { Request, Response, Router as RouterType } from "express";
import { Router } from "express";

// 3 in-process mock anchors. Each serves a SEP-1 stellar.toml and a SEP-38
// quote endpoint. The mocks let the demo work without depending on external
// testnet anchors (which are rate-limited and flaky).
//
// Real anchor integrations (Cowrie, ClickPesa, etc.) replace these one by one
// as roadmap items land.

export interface MockAnchorSpec {
  slug: "anchor-a" | "anchor-b" | "anchor-c";
  name: string;
  jurisdiction: string;
  // Per-asset support: for each (src, dst) pair, a rate multiplier vs the
  // canonical mid-market rate of the destination per 1 unit source.
  pairs: Record<string, Record<string, number>>;
  feeBps: number;        // fee in basis points (1 bp = 0.01%)
  description: string;
}

// Canonical "mid-market" rates per 1 USD. Demo data only.
const MID_RATE: Record<string, number> = {
  USD: 1,
  NGN: 1650,
  KES: 129,
  ZAR: 18.5,
  EUR: 0.92,
  MXN: 17.2,
  GHS: 15.7,
};

export const MOCK_ANCHORS: MockAnchorSpec[] = [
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
  },
  {
    slug: "anchor-b",
    name: "Anchor B (Nairobi)",
    jurisdiction: "Kenya",
    pairs: {
      USD: { KES: 0.991, NGN: 0.972, ZAR: 0.989 },
    },
    feeBps: 35,
    description: "Demo East Africa anchor. Replace with ClickPesa in production.",
  },
  {
    slug: "anchor-c",
    name: "Anchor C (Johannesburg)",
    jurisdiction: "South Africa",
    pairs: {
      USD: { ZAR: 0.994, NGN: 0.969, MXN: 0.987 },
      EUR: { ZAR: 0.992 },
    },
    feeBps: 25,
    description: "Demo southern Africa anchor. Replace with Settle in production.",
  },
];

function tomlFor(spec: MockAnchorSpec, baseUrl: string): string {
  // Minimal SEP-1 stellar.toml. Real anchors include FEDERATION_SERVER, AUTH_SERVER,
  // SIGNING_KEY, NETWORK_PASSPHRASE, CURRENCIES, DOCUMENTATION, etc.
  const corridors = Object.entries(spec.pairs)
    .flatMap(([src, dsts]) => Object.keys(dsts).map((d) => `${src}->${d}`))
    .join(", ");
  // Top-level (un-sectioned) keys come BEFORE any [SECTION] so our SEP-1
  // parser treats them as top-level rather than nested inside the previous
  // section. Real anchors put DOCUMENTATION at the bottom and arbitrary
  // top-level keys near the top; we follow that convention.
  return `# SEP-1 stellar.toml for ${spec.name}
NETWORK_PASSPHRASE="Test SDF Network ; September 2015"
WEB_AUTH_ENDPOINT="${baseUrl}/mock/${spec.slug}/auth"
ANCHOR_QUOTE_SERVER="${baseUrl}/mock/${spec.slug}"
TRANSFER_SERVER_SEP0024="${baseUrl}/mock/${spec.slug}/sep24"
DIRECT_PAYMENT_SERVER="${baseUrl}/mock/${spec.slug}/sep31"

# Mock-only metadata used by the aggregator dashboard. Real anchors don't
# advertise these — they're a convenience for the demo UI.
DEMO_FEE_BPS="${spec.feeBps}"
DEMO_CORRIDORS="${corridors}"

[DOCUMENTATION]
ORG_NAME="${spec.name}"
ORG_DESCRIPTION="${spec.description}"
ORG_URL="${baseUrl}/mock/${spec.slug}"
ORG_OFFICIAL_EMAIL="ops@${spec.slug}.example"
ORG_JURISDICTION="${spec.jurisdiction}"
ORG_LICENSE_NUMBER="MOCK-${spec.slug.toUpperCase()}-${spec.jurisdiction.slice(0, 2).toUpperCase()}-0001"
`;
}

interface QuoteRequestBody {
  sell_asset?: string;
  buy_asset?: string;
  sell_amount?: string;
}

// SEP-38 lookalike: returns a quote price quoted in `buy_asset` per unit
// `sell_asset`. We don't implement the full SEP-38 envelope (no quote_id, no
// expires_at, no fee_details, etc.) — we return the essentials the routing
// engine needs. Real anchors get fully integrated as contributor issues.
function buildQuoteResponse(spec: MockAnchorSpec, body: QuoteRequestBody) {
  const sell = body.sell_asset?.toUpperCase();
  const buy = body.buy_asset?.toUpperCase();
  const amount = parseFloat(body.sell_amount ?? "0");
  if (!sell || !buy || !(amount > 0)) {
    return { error: "missing or invalid sell_asset / buy_asset / sell_amount" } as const;
  }
  const multiplier = spec.pairs[sell]?.[buy];
  if (multiplier === undefined) {
    return { error: `pair ${sell}->${buy} not supported by ${spec.slug}` } as const;
  }
  const midRateBuy = MID_RATE[buy];
  const midRateSell = MID_RATE[sell];
  if (midRateBuy === undefined || midRateSell === undefined) {
    return { error: `asset rate not known for ${sell} or ${buy}` } as const;
  }
  // Cross-rate via USD then apply anchor's multiplier and fee.
  const grossDest = amount * (midRateBuy / midRateSell) * multiplier;
  const feeMul = 1 - spec.feeBps / 10_000;
  const netDest = grossDest * feeMul;
  const price = netDest / amount; // buy_asset per 1 sell_asset
  return {
    anchor_slug: spec.slug,
    sell_asset: sell,
    buy_asset: buy,
    sell_amount: amount.toFixed(7),
    buy_amount: netDest.toFixed(7),
    price: price.toFixed(7),
    fee_bps: spec.feeBps,
    expires_at: new Date(Date.now() + 60_000).toISOString(),
  } as const;
}

export function mountMockAnchorRoutes(app: RouterType, baseUrl: string): void {
  for (const spec of MOCK_ANCHORS) {
    const r = Router();
    r.get("/.well-known/stellar.toml", (_req: Request, res: Response) => {
      res.type("text/plain").send(tomlFor(spec, baseUrl));
    });
    r.post("/quote", (req: Request, res: Response) => {
      const result = buildQuoteResponse(spec, req.body as QuoteRequestBody);
      if ("error" in result) {
        res.status(400).json(result);
        return;
      }
      res.json(result);
    });
    app.use(`/mock/${spec.slug}`, r);
  }
}
