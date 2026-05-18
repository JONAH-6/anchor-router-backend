import express, { type NextFunction, type Request, type Response } from "express";
import cors from "cors";
import helmet from "helmet";
import rateLimit from "express-rate-limit";
import { env, isProduction } from "./env.js";
import { migrate } from "./db/migrate.js";
import { seed } from "./seed.js";
import { authRouter } from "./auth/routes.js";
import { apiKeysRouter } from "./apiKeys/routes.js";
import { anchorsRouter } from "./anchors/routes.js";
import { mountMockAnchorRoutes } from "./anchors/mock.js";
import { startAnchorRefreshJob } from "./anchors/service.js";
import { quotesRouter, demoQuotesRouter } from "./quotes/routes.js";

const app = express();

app.set("trust proxy", 1);

app.use(
  helmet({
    contentSecurityPolicy: false,
    crossOriginResourcePolicy: { policy: "cross-origin" },
  }),
);

// CORS allowlist driven by FRONTEND_ORIGIN env (comma-separated). Always allow
// localhost:3000 for dev.
const ALLOWED_ORIGINS = (() => {
  const fromEnv = (env.FRONTEND_ORIGIN ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const set = new Set<string>(["http://localhost:3000", "http://127.0.0.1:3000"]);
  for (const o of fromEnv) set.add(o);
  return set;
})();

app.use(
  cors({
    origin: (origin, cb) => {
      if (!origin) return cb(null, true);
      if (ALLOWED_ORIGINS.has(origin)) return cb(null, true);
      cb(null, false);
    },
    credentials: false,
  }),
);

app.use(express.json({ limit: "1mb" }));

// Brute-force protection on auth endpoints.
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "too many auth attempts; try again in 15 minutes" },
});

app.get("/health", (_req, res) => {
  res.json({
    status: "ok",
    stellarNetwork: env.STELLAR_NETWORK,
    env: isProduction ? "production" : "development",
  });
});

// Mock anchor routes (in-process SEP-1 + SEP-38 responders for the demo).
mountMockAnchorRoutes(app, env.PUBLIC_BASE_URL);

// Public endpoints.
app.use("/v1/anchors", anchorsRouter);
app.use("/v1/demo", demoQuotesRouter); // POST /v1/demo/quote

// Auth + dashboard.
app.use("/auth/signup", authLimiter);
app.use("/auth/login", authLimiter);
app.use("/auth", authRouter);
app.use("/api-keys", apiKeysRouter);

// API-key-auth quote endpoints.
app.use("/v1/quotes", quotesRouter);

// Global error handler.
app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
  console.error("[error]", err);
  res.status(500).json({ error: err.message || "internal error" });
});

async function start(): Promise<void> {
  await migrate();
  try {
    await seed();
  } catch (e) {
    console.error("[boot] seed failed (non-fatal):", e);
  }
  app.listen(env.PORT, () => {
    console.log(`[boot] anchor-router backend listening on :${env.PORT}`);
    console.log(`[boot] stellar network: ${env.STELLAR_NETWORK}`);
    console.log(`[boot] cors allowlist: ${Array.from(ALLOWED_ORIGINS).join(", ")}`);
    console.log(`[boot] public base url: ${env.PUBLIC_BASE_URL}`);
    // Kick off background anchor TOML refresh on a 60s interval (re-fetches
    // every anchor's stellar.toml + updates health). The first refresh runs
    // immediately so mock anchors populate within seconds of boot.
    startAnchorRefreshJob(60_000);
  });
}

start().catch((err) => {
  console.error("[boot] fatal", err);
  process.exit(1);
});
