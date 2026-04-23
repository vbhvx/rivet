import { Router } from "express";
import multer from "multer";
import { randomUUID } from "node:crypto";
import { mkdirSync, unlinkSync } from "node:fs";
import { extname, resolve } from "node:path";
import type { Ctx } from "../ctx.js";
import { HttpError } from "../lib/errors.js";
import { requireAuth } from "../middleware/auth.js";
import { planFor, usageCounts } from "../lib/services.js";

interface FileRow { id: number; original_name: string; stored_name: string; mime_type: string; size: number; created_at: string }

export function filesRouter(ctx: Ctx) {
  const { db, cfg } = ctx;
  const dir = resolve(cfg.UPLOAD_DIR);
  mkdirSync(dir, { recursive: true });
  const upload = multer({
    storage: multer.diskStorage({
      destination: dir,
      filename: (_req, file, cb) => cb(null, randomUUID() + extname(file.originalname).slice(0, 10)),
    }),
    limits: { fileSize: cfg.MAX_UPLOAD_MB * 1024 * 1024, files: 1 },
  });

  const r = Router();
  r.use(requireAuth(ctx));

  r.post("/", upload.single("file"), (req, res) => {
    if (!req.file) throw new HttpError(400, "Expected multipart field 'file'");
    const f = req.file;
    const plan = planFor(db, req.userId!);
    if (usageCounts(db, req.userId!).storage_bytes + f.size > plan.limits.storage_mb * 1024 * 1024) {
      try { unlinkSync(resolve(dir, f.filename)); } catch { /* ignore */ }
      throw new HttpError(402, `Storage limit reached for the ${plan.name} plan (${plan.limits.storage_mb} MB). Upgrade for more.`, "plan_limit");
    }
    const { lastInsertRowid } = db.prepare(
      "INSERT INTO files (user_id, original_name, stored_name, mime_type, size) VALUES (?, ?, ?, ?, ?)",
    ).run(req.userId!, f.originalname, f.filename, f.mimetype, f.size);
    res.status(201).json({ file: { id: Number(lastInsertRowid), name: f.originalname, size: f.size, mimeType: f.mimetype } });
  });

  r.get("/", (req, res) => {
    const files = db.prepare("SELECT id, original_name AS name, mime_type AS mimeType, size, created_at FROM files WHERE user_id = ? ORDER BY id DESC")
      .all(req.userId!);
    res.json({ files });
  });

  const owned = (id: string, userId: number) => {
    const row = db.prepare("SELECT * FROM files WHERE id = ? AND user_id = ?").get(Number(id), userId) as FileRow | undefined;
    if (!row) throw new HttpError(404, "File not found");
    return row;
  };

  r.get("/:id/download", (req, res) => {
    const row = owned(req.params.id, req.userId!);
    res.download(resolve(dir, row.stored_name), row.original_name);
  });

  r.delete("/:id", (req, res) => {
    const row = owned(req.params.id, req.userId!);
    db.prepare("DELETE FROM files WHERE id = ?").run(row.id);
    try { unlinkSync(resolve(dir, row.stored_name)); } catch { /* already gone */ }
    res.status(204).end();
  });

  return r;
}
