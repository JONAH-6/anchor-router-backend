import { Router } from "express";
import { query } from "../db/pool.js";
import type { AnchorRow } from "./service.js";

export const anchorsRouter: Router = Router();

function serialize(a: AnchorRow) {
  // Extract a few SEP-1 highlights for the directory listing.
  const toml = a.toml_cache as Record<string, unknown> | null;
  const doc = (toml?.["DOCUMENTATION"] as Record<string, string> | undefined) ?? undefined;
  return {
    id: a.id,
    slug: a.slug,
    name: a.name,
    tomlUrl: a.toml_url,
    healthStatus: a.health_status,
    healthCheckedAt: a.health_checked_at,
    tomlFetchedAt: a.toml_fetched_at,
    isMock: a.is_mock,
    documentation: doc
      ? {
          orgName: doc["ORG_NAME"],
          orgDescription: doc["ORG_DESCRIPTION"],
          orgUrl: doc["ORG_URL"],
          orgJurisdiction: doc["ORG_JURISDICTION"],
          orgLicenseNumber: doc["ORG_LICENSE_NUMBER"],
        }
      : null,
    demoFeeBps: toml?.["DEMO_FEE_BPS"] ? Number(toml["DEMO_FEE_BPS"]) : null,
    demoCorridors: (toml?.["DEMO_CORRIDORS"] as string | undefined) ?? null,
    networkPassphrase: (toml?.["NETWORK_PASSPHRASE"] as string | undefined) ?? null,
    anchorQuoteServer: (toml?.["ANCHOR_QUOTE_SERVER"] as string | undefined) ?? null,
  };
}

anchorsRouter.get("/", async (_req, res, next) => {
  try {
    const result = await query<AnchorRow>(
      `SELECT id, slug, name, toml_url, toml_cache, toml_fetched_at,
              health_status, health_checked_at, is_mock, created_at
       FROM anchors
       ORDER BY name ASC`,
    );
    res.json(result.rows.map(serialize));
  } catch (err) {
    next(err);
  }
});

anchorsRouter.get("/:slug", async (req, res, next) => {
  try {
    const slug = req.params.slug;
    if (typeof slug !== "string" || !slug) {
      res.status(400).json({ error: "slug required" });
      return;
    }
    const result = await query<AnchorRow>(
      `SELECT id, slug, name, toml_url, toml_cache, toml_fetched_at,
              health_status, health_checked_at, is_mock, created_at
       FROM anchors WHERE slug = $1`,
      [slug],
    );
    if (result.rowCount === 0) {
      res.status(404).json({ error: "anchor not found" });
      return;
    }
    const a = result.rows[0]!;
    res.json({
      ...serialize(a),
      tomlCache: a.toml_cache, // include the full parsed TOML on the detail endpoint
    });
  } catch (err) {
    next(err);
  }
});
