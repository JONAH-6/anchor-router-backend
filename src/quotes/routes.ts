import { Router } from "express";
import rateLimit from "express-rate-limit";
import { z } from "zod";
import { query } from "../db/pool.js";
import { apiKeyRequired, type ApiKeyRequest } from "../apiKeys/middleware.js";
import { routeQuote } from "./service.js";

export const quotesRouter: Router = Router();
export const demoQuotesRouter: Router = Router();

const QuoteBody = z.object({
  sourceAsset: z.string().min(1).max(20),
  destAsset: z.string().min(1).max(20),
  sourceAmount: z.coerce.number().positive().max(1_000_000_000),
});

interface QuoteRow {
  id: string;
  customer_id: string;
  source_asset: string;
  dest_asset: string;
  source_amount: string;
  chosen_anchor_id: string | null;
  best_dest_amount: string | null;
  raw_responses: unknown;
  latency_ms: number | null;
  created_at: Date;
  chosen_anchor_slug?: string | null;
  chosen_anchor_name?: string | null;
}

function serialize(q: QuoteRow) {
  return {
    id: q.id,
    sourceAsset: q.source_asset,
    destAsset: q.dest_asset,
    sourceAmount: Number(q.source_amount),
    chosenAnchorSlug: q.chosen_anchor_slug ?? null,
    chosenAnchorName: q.chosen_anchor_name ?? null,
    bestDestAmount: q.best_dest_amount === null ? null : Number(q.best_dest_amount),
    rawResponses: q.raw_responses,
    latencyMs: q.latency_ms,
    createdAt: q.created_at,
  };
}

// --- Authenticated quote endpoint ---------------------------------------------
// Customers POST with their API key. Result is persisted to quotes table.

quotesRouter.post("/", apiKeyRequired, async (req: ApiKeyRequest, res, next) => {
  try {
    const parsed = QuoteBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "invalid input", details: parsed.error.flatten() });
      return;
    }
    const result = await routeQuote({
      sourceAsset: parsed.data.sourceAsset.toUpperCase(),
      destAsset: parsed.data.destAsset.toUpperCase(),
      sourceAmount: parsed.data.sourceAmount,
    });

    const inserted = await query<QuoteRow>(
      `INSERT INTO quotes (customer_id, source_asset, dest_asset, source_amount,
                           chosen_anchor_id, best_dest_amount, raw_responses, latency_ms)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING *`,
      [
        req.customer!.id,
        parsed.data.sourceAsset.toUpperCase(),
        parsed.data.destAsset.toUpperCase(),
        parsed.data.sourceAmount,
        result.chosen?.anchorId ?? null,
        result.chosen?.destAmount ?? null,
        JSON.stringify(result.candidates),
        result.totalLatencyMs,
      ],
    );

    res.status(201).json({
      quoteId: inserted.rows[0]!.id,
      chosen: result.chosen,
      candidates: result.candidates,
      totalLatencyMs: result.totalLatencyMs,
    });
  } catch (err) {
    next(err);
  }
});

quotesRouter.get("/", apiKeyRequired, async (req: ApiKeyRequest, res, next) => {
  try {
    const rows = await query<QuoteRow>(
      `SELECT q.*, a.slug AS chosen_anchor_slug, a.name AS chosen_anchor_name
       FROM quotes q LEFT JOIN anchors a ON a.id = q.chosen_anchor_id
       WHERE q.customer_id = $1
       ORDER BY q.created_at DESC
       LIMIT 100`,
      [req.customer!.id],
    );
    res.json(rows.rows.map(serialize));
  } catch (err) {
    next(err);
  }
});

quotesRouter.get("/:id", apiKeyRequired, async (req: ApiKeyRequest, res, next) => {
  try {
    const id = req.params.id;
    if (typeof id !== "string" || !id) {
      res.status(400).json({ error: "id required" });
      return;
    }
    const rows = await query<QuoteRow>(
      `SELECT q.*, a.slug AS chosen_anchor_slug, a.name AS chosen_anchor_name
       FROM quotes q LEFT JOIN anchors a ON a.id = q.chosen_anchor_id
       WHERE q.id = $1 AND q.customer_id = $2`,
      [id, req.customer!.id],
    );
    if (rows.rowCount === 0) {
      res.status(404).json({ error: "quote not found" });
      return;
    }
    res.json(serialize(rows.rows[0]!));
  } catch (err) {
    next(err);
  }
});

// --- Public demo endpoint -----------------------------------------------------
// No API key required; rate-limited to deter abuse. Not persisted.

const demoLimiter = rateLimit({
  windowMs: 5 * 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "demo endpoint rate limit; sign up for an API key for higher limits" },
});

demoQuotesRouter.post("/quote", demoLimiter, async (req, res, next) => {
  try {
    const parsed = QuoteBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "invalid input" });
      return;
    }
    const result = await routeQuote({
      sourceAsset: parsed.data.sourceAsset.toUpperCase(),
      destAsset: parsed.data.destAsset.toUpperCase(),
      sourceAmount: parsed.data.sourceAmount,
    });
    res.json({
      chosen: result.chosen,
      candidates: result.candidates,
      totalLatencyMs: result.totalLatencyMs,
    });
  } catch (err) {
    next(err);
  }
});
