import type { Request, Response, NextFunction } from "express";
import jwt from "jsonwebtoken";
import { env } from "../env.js";

export interface AuthedRequest extends Request {
  customer?: { id: string; email: string };
}

export function signToken(payload: { id: string; email: string }): string {
  return jwt.sign(payload, env.JWT_SECRET, { expiresIn: "7d" });
}

export function authRequired(
  req: AuthedRequest,
  res: Response,
  next: NextFunction,
): void {
  const header = req.headers.authorization;
  if (!header || !header.startsWith("Bearer ")) {
    res.status(401).json({ error: "missing bearer token" });
    return;
  }
  const token = header.slice(7);

  // API keys also use Authorization: Bearer, so we have to distinguish.
  // Anything starting with "dr_live_" is an API key, not a JWT — let the
  // route's apiKeyAuth handle it instead.
  if (token.startsWith("dr_live_")) {
    res.status(401).json({ error: "this endpoint requires a JWT, not an API key" });
    return;
  }

  try {
    const decoded = jwt.verify(token, env.JWT_SECRET) as { id: string; email: string };
    req.customer = decoded;
    next();
  } catch {
    res.status(401).json({ error: "invalid or expired token" });
  }
}
