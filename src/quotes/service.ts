import { query } from "../db/pool.js";

export interface AnchorRouteable {
  id: string;
  slug: string;
  name: string;
  toml_cache: Record<string, unknown> | null;
}

export interface QuoteCandidate {
  anchorSlug: string;
  anchorId: string;
  anchorName: string;
  destAmount: number | null;
  price: number | null;
  feeBps: number | null;
  latencyMs: number;
  error: string | null;
  rawResponse: unknown;
}

export interface QuoteResult {
  candidates: QuoteCandidate[];
  chosen: QuoteCandidate | null;
  totalLatencyMs: number;
}

const QUOTE_TIMEOUT_MS = 2_000;

interface QuoteAnchorResp {
  buy_amount?: string;
  price?: string;
  fee_bps?: number;
  [k: string]: unknown;
}

/**
 * Request a SEP-38 quote from a single anchor.
 *
 * The anchor's `ANCHOR_QUOTE_SERVER` URL is read from its cached TOML. We POST
 * to `<server>/quote` with the SEP-38 body. Each call has its own AbortSignal
 * timeout so a slow anchor can't block the aggregate response.
 */
async function fetchOneQuote(
  anchor: AnchorRouteable,
  sourceAsset: string,
  destAsset: string,
  sourceAmount: number,
): Promise<QuoteCandidate> {
  const started = Date.now();
  const baseUrl =
    (anchor.toml_cache?.["ANCHOR_QUOTE_SERVER"] as string | undefined) ?? null;

  if (!baseUrl) {
    return {
      anchorSlug: anchor.slug,
      anchorId: anchor.id,
      anchorName: anchor.name,
      destAmount: null,
      price: null,
      feeBps: null,
      latencyMs: Date.now() - started,
      error: "anchor has no ANCHOR_QUOTE_SERVER in its TOML",
      rawResponse: null,
    };
  }

  try {
    const res = await fetch(`${baseUrl}/quote`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        sell_asset: sourceAsset,
        buy_asset: destAsset,
        sell_amount: String(sourceAmount),
      }),
      signal: AbortSignal.timeout(QUOTE_TIMEOUT_MS),
    });
    const body = (await res.json().catch(() => ({}))) as QuoteAnchorResp;
    const latencyMs = Date.now() - started;
    if (!res.ok) {
      return {
        anchorSlug: anchor.slug,
        anchorId: anchor.id,
        anchorName: anchor.name,
        destAmount: null,
        price: null,
        feeBps: null,
        latencyMs,
        error: `HTTP ${res.status}`,
        rawResponse: body,
      };
    }
    return {
      anchorSlug: anchor.slug,
      anchorId: anchor.id,
      anchorName: anchor.name,
      destAmount: body.buy_amount ? parseFloat(body.buy_amount) : null,
      price: body.price ? parseFloat(body.price) : null,
      feeBps: typeof body.fee_bps === "number" ? body.fee_bps : null,
      latencyMs,
      error: null,
      rawResponse: body,
    };
  } catch (err) {
    return {
      anchorSlug: anchor.slug,
      anchorId: anchor.id,
      anchorName: anchor.name,
      destAmount: null,
      price: null,
      feeBps: null,
      latencyMs: Date.now() - started,
      error: (err as Error).message,
      rawResponse: null,
    };
  }
}

export async function routeQuote(params: {
  sourceAsset: string;
  destAsset: string;
  sourceAmount: number;
}): Promise<QuoteResult> {
  const started = Date.now();
  const anchors = await query<AnchorRouteable>(
    `SELECT id, slug, name, toml_cache
     FROM anchors
     WHERE health_status = 'up' AND toml_cache IS NOT NULL`,
  );

  const candidates = await Promise.all(
    anchors.rows.map((a) =>
      fetchOneQuote(a, params.sourceAsset, params.destAsset, params.sourceAmount),
    ),
  );

  // Rank winners by destAmount (higher = better for the customer).
  const winners = candidates
    .filter((c) => c.destAmount !== null && c.error === null)
    .sort((a, b) => (b.destAmount ?? 0) - (a.destAmount ?? 0));
  const chosen = winners[0] ?? null;

  return {
    candidates,
    chosen,
    totalLatencyMs: Date.now() - started,
  };
}
