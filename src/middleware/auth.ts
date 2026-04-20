import type { RequestHandler } from "express";
import type { Ctx } from "../ctx.js";
import { HttpError } from "../lib/errors.js";
import { verifyToken } from "../lib/token.js";

declare module "express-serve-static-core" {
  interface Request { userId?: number; sessionId?: string; keyId?: number }
}

/** Verifies the JWT, then checks the server-side session is live and the account is active. */
export const requireAuth = ({ db, cfg }: Ctx): RequestHandler => async (req, _res, next) => {
  const header = req.headers.authorization ?? "";
  if (!header.startsWith("Bearer ")) return next(new HttpError(401, "Missing bearer token"));
  try {
    const { userId, sid } = await verifyToken(cfg.JWT_SECRET, header.slice(7));
    const row = db.prepare(`SELECT u.status FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.id = ? AND s.user_id = ? AND s.revoked_at IS NULL`).get(sid, userId) as { status: string } | undefined;
    if (!row || row.status !== "active") return next(new HttpError(401, "Session expired or revoked"));
    db.prepare("UPDATE sessions SET last_seen_at = CURRENT_TIMESTAMP WHERE id = ?").run(sid);
    req.userId = userId;
    req.sessionId = sid;
    next();
  } catch {
    next(new HttpError(401, "Invalid or expired token"));
  }
};
