import { Router } from "express";
import { z } from "zod";
import crypto from "node:crypto";
import bcrypt from "bcryptjs";
import { query } from "../db/pool.js";
import { authRequired, type AuthedRequest } from "../auth/middleware.js";

export const apiKeysRouter: Router = Router();

interface ApiKeyRow {
  id: string;
  customer_id: string;
  label: string;
  key_prefix: string;
  last_used_at: Date | null;
  revoked_at: Date | null;
  created_at: Date;
}

function serialize(r: ApiKeyRow) {
  return {
    id: r.id,
    label: r.label,
    keyPrefix: r.key_prefix,
    lastUsedAt: r.last_used_at,
    revokedAt: r.revoked_at,
    createdAt: r.created_at,
  };
}

const CreateBody = z.object({
  label: z.string().min(1).max(64),
});

apiKeysRouter.get("/", authRequired, async (req: AuthedRequest, res, next) => {
  try {
    const rows = await query<ApiKeyRow>(
      `SELECT id, customer_id, label, key_prefix, last_used_at, revoked_at, created_at
       FROM api_keys WHERE customer_id = $1
       ORDER BY created_at DESC`,
      [req.customer!.id],
    );
    res.json(rows.rows.map(serialize));
  } catch (err) {
    next(err);
  }
});

apiKeysRouter.post("/", authRequired, async (req: AuthedRequest, res, next) => {
  try {
    const parsed = CreateBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "invalid input" });
      return;
    }
    // Generate "dr_live_<32 hex>" key. The full string is shown ONCE; the DB
    // stores a bcrypt hash for verification and a 12-char prefix for lookup.
    const rawKey = `dr_live_${crypto.randomBytes(16).toString("hex")}`;
    const keyPrefix = rawKey.slice(0, 12);
    const keyHash = await bcrypt.hash(rawKey, 12);

    const inserted = await query<ApiKeyRow>(
      `INSERT INTO api_keys (customer_id, label, key_prefix, key_hash)
       VALUES ($1, $2, $3, $4)
       RETURNING id, customer_id, label, key_prefix, last_used_at, revoked_at, created_at`,
      [req.customer!.id, parsed.data.label, keyPrefix, keyHash],
    );
    const k = inserted.rows[0]!;
    res.status(201).json({
      ...serialize(k),
      key: rawKey, // shown ONCE here; the dashboard must persist it client-side or the user copies it
    });
  } catch (err) {
    next(err);
  }
});

apiKeysRouter.delete("/:id", authRequired, async (req: AuthedRequest, res, next) => {
  try {
    const id = req.params.id;
    if (typeof id !== "string" || !id) {
      res.status(400).json({ error: "id required" });
      return;
    }
    const updated = await query(
      `UPDATE api_keys SET revoked_at = NOW()
       WHERE id = $1 AND customer_id = $2 AND revoked_at IS NULL`,
      [id, req.customer!.id],
    );
    if (updated.rowCount === 0) {
      res.status(404).json({ error: "api key not found or already revoked" });
      return;
    }
    res.status(204).end();
  } catch (err) {
    next(err);
  }
});
