import { env } from "./env.js";
import { query } from "./db/pool.js";
import { MOCK_ANCHORS } from "./anchors/mock.js";

/**
 * Seed the 3 mock anchors. Idempotent — looks up by slug, only inserts when
 * missing. The toml_url for each mock anchor points back at this backend's
 * own /mock/<slug>/.well-known/stellar.toml endpoint.
 */
export async function seed(): Promise<void> {
  for (const spec of MOCK_ANCHORS) {
    const existing = await query<{ id: string }>(
      "SELECT id FROM anchors WHERE slug = $1",
      [spec.slug],
    );
    if (existing.rowCount === 0) {
      const tomlUrl = `${env.PUBLIC_BASE_URL}/mock/${spec.slug}/.well-known/stellar.toml`;
      await query(
        `INSERT INTO anchors (slug, name, toml_url, is_mock)
         VALUES ($1, $2, $3, TRUE)`,
        [spec.slug, spec.name, tomlUrl],
      );
      console.log(`[seed] registered anchor ${spec.slug} → ${tomlUrl}`);
    }
  }
  console.log("[seed] complete");
}

if (import.meta.url === `file://${process.argv[1]}`) {
  seed()
    .then(() => process.exit(0))
    .catch((err) => {
      console.error("[seed] failed", err);
      process.exit(1);
    });
}
