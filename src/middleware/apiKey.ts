import { createHash } from "node:crypto";
import type { RequestHandler } from "express";
import type { DB } from "../db.js";
import { HttpError } from "../lib/errors.js";

export const hashKey = (key: string) => createHash("sha256").update(key).digest("hex");

/** Authenticates `x-api-key` (or Bearer rk_...), rate-limits per key, and records usage. */
export function requireApiKey(db: DB, limitPerMinute: number): RequestHandler {
  const windows = new Map<number, { start: number; count: number }>();
  const find = db.prepare("SELECT k.id, k.user_id FROM api_keys k JOIN users u ON u.id = k.user_id WHERE k.key_hash = ? AND k.revoked_at IS NULL AND u.status = 'active'");
  const touch = db.prepare("UPDATE api_keys SET last_used_at = CURRENT_TIMESTAMP WHERE id = ?");
  const log = db.prepare("INSERT INTO usage (key_id, endpoint, status, duration_ms) VALUES (?, ?, ?, ?)");

  return (req, res, next) => {
    const bearer = req.headers.authorization?.startsWith("Bearer rk_") ? req.headers.authorization.slice(7) : undefined;
    const key = (req.headers["x-api-key"] as string | undefined) ?? bearer;
    if (!key) return next(new HttpError(401, "Missing API key (x-api-key header)"));
    const row = find.get(hashKey(key)) as { id: number; user_id: number } | undefined;
    if (!row) return next(new HttpError(401, "Invalid or revoked API key"));

    req.keyId = row.id;
    req.userId = row.user_id;
    const started = Date.now();
    res.on("finish", () => { touch.run(row.id); log.run(row.id, `${req.method} ${req.baseUrl}${req.path}`, res.statusCode, Date.now() - started); });

    const now = Date.now();
    let w = windows.get(row.id);
    if (!w || now - w.start >= 60_000) windows.set(row.id, (w = { start: now, count: 0 }));
    w.count++;
    res.setHeader("X-RateLimit-Limit", limitPerMinute);
    res.setHeader("X-RateLimit-Remaining", Math.max(0, limitPerMinute - w.count));
    if (w.count > limitPerMinute) {
      res.setHeader("Retry-After", Math.ceil((w.start + 60_000 - now) / 1000));
      return next(new HttpError(429, "Rate limit exceeded"));
    }
    next();
  };
}
