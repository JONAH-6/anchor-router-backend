import { Router } from "express";
import { z } from "zod";
import { query } from "../db/pool.js";
import { hashPassword, verifyPassword } from "./hash.js";
import { signToken, authRequired, type AuthedRequest } from "./middleware.js";

interface CustomerRow {
  id: string;
  email: string;
  password_hash: string;
  company_name: string | null;
  created_at: Date;
}

const SignupBody = z.object({
  email: z.string().email(),
  password: z.string().min(8).max(200),
  companyName: z.string().min(1).max(120),
});

const LoginBody = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

export const authRouter: Router = Router();

authRouter.post("/signup", async (req, res, next) => {
  try {
    const parsed = SignupBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "invalid input", details: parsed.error.flatten() });
      return;
    }
    const existing = await query<{ id: string }>(
      "SELECT id FROM customers WHERE email = $1",
      [parsed.data.email.toLowerCase()],
    );
    if (existing.rowCount > 0) {
      res.status(409).json({ error: "email already registered" });
      return;
    }
    const passwordHash = await hashPassword(parsed.data.password);
    const inserted = await query<CustomerRow>(
      `INSERT INTO customers (email, password_hash, company_name)
       VALUES ($1, $2, $3)
       RETURNING id, email, password_hash, company_name, created_at`,
      [parsed.data.email.toLowerCase(), passwordHash, parsed.data.companyName],
    );
    const c = inserted.rows[0]!;
    const token = signToken({ id: c.id, email: c.email });
    res.status(201).json({
      token,
      customer: { id: c.id, email: c.email, companyName: c.company_name },
    });
  } catch (err) {
    next(err);
  }
});

authRouter.post("/login", async (req, res, next) => {
  try {
    const parsed = LoginBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "invalid input" });
      return;
    }
    const result = await query<CustomerRow>(
      "SELECT id, email, password_hash, company_name, created_at FROM customers WHERE email = $1",
      [parsed.data.email.toLowerCase()],
    );
    if (result.rowCount === 0) {
      res.status(401).json({ error: "invalid credentials" });
      return;
    }
    const c = result.rows[0]!;
    const ok = await verifyPassword(parsed.data.password, c.password_hash);
    if (!ok) {
      res.status(401).json({ error: "invalid credentials" });
      return;
    }
    const token = signToken({ id: c.id, email: c.email });
    res.json({
      token,
      customer: { id: c.id, email: c.email, companyName: c.company_name },
    });
  } catch (err) {
    next(err);
  }
});

authRouter.get("/me", authRequired, async (req: AuthedRequest, res, next) => {
  try {
    const result = await query<CustomerRow>(
      "SELECT id, email, password_hash, company_name, created_at FROM customers WHERE id = $1",
      [req.customer!.id],
    );
    if (result.rowCount === 0) {
      res.status(404).json({ error: "customer not found" });
      return;
    }
    const c = result.rows[0]!;
    res.json({
      customer: { id: c.id, email: c.email, companyName: c.company_name },
    });
  } catch (err) {
    next(err);
  }
});
