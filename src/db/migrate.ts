import { readFile, readdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join, resolve } from "node:path";
import { pool } from "./pool.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const migrationsDir = resolve(__dirname, "../../migrations");

export async function migrate(): Promise<void> {
  const files = (await readdir(migrationsDir))
    .filter((f) => f.endsWith(".sql"))
    .sort();

  if (files.length === 0) {
    console.log("[migrate] no migration files found");
    return;
  }

  for (const file of files) {
    const sql = await readFile(join(migrationsDir, file), "utf-8");
    console.log(`[migrate] applying ${file}`);
    await pool.query(sql);
  }
  console.log(`[migrate] applied ${files.length} migration(s)`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  migrate()
    .then(() => process.exit(0))
    .catch((err) => {
      console.error("[migrate] failed", err);
      process.exit(1);
    });
}
