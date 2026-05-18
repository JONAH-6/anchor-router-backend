import "dotenv/config";
import { z } from "zod";

const EnvSchema = z.object({
  DATABASE_URL: z.string().url(),
  PORT: z.coerce.number().int().positive().default(3001),
  JWT_SECRET: z.string().min(32),
  SECRET_ENCRYPTION_KEY: z.string().regex(/^[0-9a-f]{64}$/i),

  STELLAR_NETWORK: z.enum(["testnet", "public"]).default("testnet"),
  PUBLIC_BASE_URL: z.string().url().default("http://localhost:3001"),

  FRONTEND_ORIGIN: z.string().optional(),
  NODE_ENV: z.enum(["development", "production", "test"]).default("development"),
});

export const env = EnvSchema.parse(process.env);

export const isProduction = env.NODE_ENV === "production";
export const isTestnet = env.STELLAR_NETWORK === "testnet";
