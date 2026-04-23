import { Router } from "express";
import { z } from "zod";
import type { Ctx } from "../ctx.js";
import { recordDeployment } from "../lib/services.js";
import { requireApiKey } from "../middleware/apiKey.js";
import { slugify, stats } from "./public.js";

/**
 * The reusable public API. Add new endpoints here: they automatically get
 * API-key auth, per-key rate limiting and usage metering.
 */
export function v1Router(ctx: Ctx) {
  const r = Router();
  r.use(requireApiKey(ctx.db, ctx.cfg.API_RATE_LIMIT_PER_MIN));

  r.get("/whoami", (req, res) => res.json({ keyId: req.keyId, userId: req.userId }));

  r.post("/text/slugify", (req, res) => {
    const { text } = z.object({ text: z.string().max(5000) }).parse(req.body);
    res.json({ slug: slugify(text) });
  });

  r.post("/text/stats", (req, res) => {
    const { text } = z.object({ text: z.string().max(100_000) }).parse(req.body);
    res.json(stats(text));
  });

  // For CI: report a deployment of one of your projects, authenticated with an API key.
  r.post("/projects/:id/deployments", (req, res) => {
    res.status(201).json({ id: recordDeployment(ctx, req.userId!, Number(req.params.id), req.body) });
  });

  return r;
}
