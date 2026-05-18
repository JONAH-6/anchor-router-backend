import pg from "pg";
import { env } from "../env.js";

function needsSsl(url: string): boolean {
  return /sslmode=(require|verify-ca|verify-full)/i.test(url);
}

export const pool = new pg.Pool({
  connectionString: env.DATABASE_URL,
  max: 10,
  idleTimeoutMillis: 30_000,
  ssl: needsSsl(env.DATABASE_URL) ? { rejectUnauthorized: false } : undefined,
});

pool.on("error", (err) => {
  console.error("[db] unexpected pool error", err);
});

export type QueryResult<T> = { rows: T[]; rowCount: number };

export async function query<T = unknown>(
  text: string,
  params?: unknown[],
): Promise<QueryResult<T>> {
  const res = await pool.query(text, params as never[]);
  return { rows: res.rows as T[], rowCount: res.rowCount ?? 0 };
}
