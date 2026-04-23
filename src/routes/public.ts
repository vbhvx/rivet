import { Router } from "express";
import { z } from "zod";
import type { Ctx } from "../ctx.js";
import { MODULES, PLANS, TEMPLATES, STACKS } from "../lib/catalog.js";
import { rateLimit } from "../lib/limiter.js";

/** Unauthenticated endpoints used by the marketing site. */
export function publicRouter(ctx: Ctx) {
  const { db, cfg } = ctx;
  const r = Router();

  r.get("/catalog", (_req, res) => {
    res.json({ templates: TEMPLATES, modules: MODULES.filter((m) => m.kind === "module"), addons: MODULES.filter((m) => m.kind === "addon"), stacks: STACKS });
  });
  r.get("/plans", (_req, res) => res.json({ plans: PLANS }));

  r.post("/contact", rateLimit(5, 60 * 60_000, "contact:"), (req, res) => {
    const b = z.object({
      name: z.string().trim().min(1).max(100), email: z.string().trim().email().max(200),
      subject: z.string().trim().max(150).optional(), message: z.string().trim().min(10).max(5000),
    }).parse(req.body);
    db.prepare("INSERT INTO contact_messages (name, email, subject, message) VALUES (?, ?, ?, ?)").run(b.name, b.email, b.subject ?? null, b.message);
    res.status(201).json({ ok: true });
  });

  // Keyless demo of the /v1 text endpoints for the Explore page.
  const demo = Router();
  demo.use(rateLimit(30, 60_000, "demo:"));
  demo.post("/slugify", (req, res) => {
    const { text } = z.object({ text: z.string().max(500) }).parse(req.body);
    res.json({ slug: slugify(text) });
  });
  demo.post("/stats", (req, res) => {
    const { text } = z.object({ text: z.string().max(5000) }).parse(req.body);
    res.json(stats(text));
  });
  r.use("/demo", demo);

  // Dev convenience: read captured emails (verification links, OTP codes) without an SMTP server.
  if (cfg.NODE_ENV !== "production") {
    r.get("/dev/outbox", (req, res) => {
      const to = String(req.query.to ?? "").toLowerCase();
      res.json({ messages: ctx.mailer.outbox.filter((m) => !to || m.to === to).slice(-20).reverse() });
    });
  }
  return r;
}

export const slugify = (text: string) => text.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase()
  .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
export const stats = (text: string) => {
  const words = text.trim() ? text.trim().split(/\s+/).length : 0;
  return { characters: text.length, words, readingTimeMinutes: Math.max(1, Math.ceil(words / 220)) };
};
