import { Router } from "express";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import type { Ctx } from "../ctx.js";
import { HttpError } from "../lib/errors.js";
import { requireAuth } from "../middleware/auth.js";
import { hashKey } from "../middleware/apiKey.js";
import { assertWithinLimit, getUser, logActivity } from "../lib/services.js";

export function keysRouter(ctx: Ctx) {
  const { db } = ctx;
  const r = Router();
  r.use(requireAuth(ctx));

  r.post("/", (req, res) => {
    const { name } = z.object({ name: z.string().trim().min(1).max(60) }).parse(req.body);
    if (!getUser(db, req.userId!)?.email_verified_at) throw new HttpError(403, "Verify your email before creating API keys", "email_unverified");
    assertWithinLimit(db, req.userId!, "api_keys");
    const key = "rk_" + randomBytes(24).toString("hex");
    const { lastInsertRowid } = db.prepare("INSERT INTO api_keys (user_id, name, prefix, key_hash) VALUES (?, ?, ?, ?)")
      .run(req.userId!, name, key.slice(0, 9), hashKey(key));
    logActivity(db, req.userId!, "security", `Created API key "${name}"`);
    // The plaintext key is shown exactly once.
    res.status(201).json({ id: Number(lastInsertRowid), name, key });
  });

  r.get("/", (req, res) => {
    const keys = db.prepare(`
      SELECT k.id, k.name, k.prefix, k.created_at, k.last_used_at, k.revoked_at,
             (SELECT COUNT(*) FROM usage u WHERE u.key_id = k.id) AS requests
      FROM api_keys k WHERE k.user_id = ? ORDER BY k.id DESC`).all(req.userId!);
    res.json({ keys });
  });

  r.delete("/:id", (req, res) => {
    const { changes } = db.prepare("UPDATE api_keys SET revoked_at = CURRENT_TIMESTAMP WHERE id = ? AND user_id = ? AND revoked_at IS NULL")
      .run(Number(req.params.id), req.userId!);
    if (!changes) throw new HttpError(404, "Key not found");
    logActivity(db, req.userId!, "security", "Revoked an API key");
    res.status(204).end();
  });

  r.get("/usage/summary", (req, res) => {
    const daily = db.prepare(`
      SELECT date(u.created_at) AS day, COUNT(*) AS requests, SUM(u.status >= 400) AS errors
      FROM usage u JOIN api_keys k ON k.id = u.key_id
      WHERE k.user_id = ? AND u.created_at >= date('now', '-13 days')
      GROUP BY day ORDER BY day`).all(req.userId!);
    res.json({ daily });
  });

  return r;
}
