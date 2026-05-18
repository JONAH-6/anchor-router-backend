import type { Request, Response, NextFunction } from "express";
import bcrypt from "bcryptjs";
import { query } from "../db/pool.js";

export interface ApiKeyRequest extends Request {
  customer?: { id: string; email: string };
  apiKeyId?: string;
}

const PREFIX = "dr_live_";

interface KeyRow {
  id: string;
  customer_id: string;
  key_prefix: string;
  key_hash: string;
  revoked_at: Date | null;
  email: string;
}

// API key format: "dr_live_<32-hex>" — 8-char human prefix + 32 hex chars = 40 chars.
// The DB stores the first 12 chars as `key_prefix` for fast lookup, and a bcrypt
// hash of the full key as `key_hash` for verification.
export function parseKeyPrefix(rawKey: string): string | null {
  if (!rawKey.startsWith(PREFIX)) return null;
  return rawKey.slice(0, 12);
}

export async function apiKeyRequired(
  req: ApiKeyRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  const header = req.headers.authorization;
  if (!header || !header.startsWith("Bearer ")) {
    res.status(401).json({ error: "missing bearer api key" });
    return;
  }
  const rawKey = header.slice(7);
  const prefix = parseKeyPrefix(rawKey);
  if (!prefix) {
    res.status(401).json({ error: "invalid api key format (expected dr_live_…)" });
    return;
  }

  try {
    // Look up candidates by prefix (usually one row).
    const candidates = await query<KeyRow>(
      `SELECT k.id, k.customer_id, k.key_prefix, k.key_hash, k.revoked_at, c.email
       FROM api_keys k JOIN customers c ON c.id = k.customer_id
       WHERE k.key_prefix = $1 AND k.revoked_at IS NULL`,
      [prefix],
    );
    for (const row of candidates.rows) {
      if (await bcrypt.compare(rawKey, row.key_hash)) {
        req.customer = { id: row.customer_id, email: row.email };
        req.apiKeyId = row.id;
        // Update last_used_at non-blockingly.
        void query("UPDATE api_keys SET last_used_at = NOW() WHERE id = $1", [
          row.id,
        ]).catch(() => {});
        next();
        return;
      }
    }
    res.status(401).json({ error: "invalid api key" });
  } catch (err) {
    next(err);
  }
}
