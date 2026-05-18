import { query } from "../db/pool.js";

export interface AnchorRow {
  id: string;
  slug: string;
  name: string;
  toml_url: string;
  toml_cache: Record<string, unknown> | null;
  toml_fetched_at: Date | null;
  health_status: "up" | "down" | "unknown";
  health_checked_at: Date | null;
  is_mock: boolean;
  created_at: Date;
}

/**
 * Minimal SEP-1 stellar.toml parser. Handles key=value plus simple [SECTION]
 * blocks (no arrays). Sufficient for the metadata we actually consume in MVP.
 * Replacing this with @iarna/toml is a tracked roadmap item.
 */
export function parseSimpleToml(text: string): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  let current: Record<string, string> = result as Record<string, string>;
  let inSection: string | null = null;
  for (const lineRaw of text.split(/\r?\n/)) {
    const line = lineRaw.trim();
    if (!line || line.startsWith("#")) continue;
    const sectionMatch = /^\[([\w_.]+)\]$/.exec(line);
    if (sectionMatch) {
      inSection = sectionMatch[1] || null;
      if (inSection) {
        const next: Record<string, string> = {};
        (result as Record<string, unknown>)[inSection] = next;
        current = next;
      }
      continue;
    }
    const kvMatch = /^([\w_]+)\s*=\s*(.*)$/.exec(line);
    if (!kvMatch) continue;
    const [, key, rawValue] = kvMatch;
    if (!key) continue;
    let value: string = (rawValue ?? "").trim();
    if (value.startsWith('"') && value.endsWith('"')) {
      value = value.slice(1, -1);
    }
    current[key] = value;
  }
  return result;
}

export async function refreshAnchorToml(anchor: AnchorRow): Promise<void> {
  try {
    const res = await fetch(anchor.toml_url, {
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) {
      await query(
        `UPDATE anchors SET health_status = 'down', health_checked_at = NOW() WHERE id = $1`,
        [anchor.id],
      );
      return;
    }
    const text = await res.text();
    const parsed = parseSimpleToml(text);
    await query(
      `UPDATE anchors
       SET toml_cache = $1, toml_fetched_at = NOW(),
           health_status = 'up', health_checked_at = NOW()
       WHERE id = $2`,
      [JSON.stringify(parsed), anchor.id],
    );
  } catch {
    await query(
      `UPDATE anchors SET health_status = 'down', health_checked_at = NOW() WHERE id = $1`,
      [anchor.id],
    );
  }
}

export async function refreshAllAnchors(): Promise<void> {
  const result = await query<AnchorRow>(
    "SELECT id, slug, name, toml_url, toml_cache, toml_fetched_at, health_status, health_checked_at, is_mock, created_at FROM anchors",
  );
  await Promise.all(result.rows.map((a) => refreshAnchorToml(a)));
}

/**
 * Background polling job: runs an initial refresh on boot, then every
 * `intervalMs`. Production should swap setInterval for a proper queue
 * (BullMQ) with distributed locking — tracked roadmap item.
 */
export function startAnchorRefreshJob(intervalMs = 60_000): NodeJS.Timeout {
  refreshAllAnchors().catch((err) =>
    console.error("[anchors] initial refresh failed", err),
  );
  return setInterval(() => {
    refreshAllAnchors().catch((err) =>
      console.error("[anchors] periodic refresh failed", err),
    );
  }, intervalMs);
}
