import express, { type ErrorRequestHandler } from "express";
import { EventEmitter } from "node:events";
import { fileURLToPath } from "node:url";
import multer from "multer";
import { ZodError } from "zod";
import type { Config } from "./config.js";
import type { Ctx } from "./ctx.js";
import type { DB } from "./db.js";
import { HttpError } from "./lib/errors.js";
import { createMailer, type Mailer } from "./lib/mailer.js";
import { accountRouter } from "./routes/account.js";
import { authRouter } from "./routes/auth.js";
import { billingRouter } from "./routes/billing.js";
import { engageRouter } from "./routes/engage.js";
import { filesRouter } from "./routes/files.js";
import { keysRouter } from "./routes/keys.js";
import { publicRouter } from "./routes/public.js";
import { v1Router } from "./routes/v1.js";
import { workspaceRouter } from "./routes/workspace.js";

export interface AppOverrides { mailer?: Mailer; fetch?: typeof fetch }

export function createApp(db: DB, cfg: Config, overrides: AppOverrides = {}) {
  const ctx: Ctx = { db, cfg, mailer: overrides.mailer ?? createMailer(cfg), bus: new EventEmitter().setMaxListeners(0), fetch: overrides.fetch ?? fetch };
  const app = express();
  app.disable("x-powered-by");
  if (cfg.TRUST_PROXY) app.set("trust proxy", cfg.TRUST_PROXY);
  app.use((_req, res, next) => {
    res.set({ "X-Content-Type-Options": "nosniff", "X-Frame-Options": "DENY", "Referrer-Policy": "same-origin" });
    next();
  });
  app.use(express.json({ limit: "100kb" }));

  app.use(express.static(fileURLToPath(new URL("../public", import.meta.url)), { extensions: ["html"] }));
  app.get("/health", (_req, res) => res.json({ ok: true }));
  app.use("/api/auth", authRouter(ctx));
  app.use("/api/keys", keysRouter(ctx));
  app.use("/api/files", filesRouter(ctx));
  app.use("/api/billing", billingRouter(ctx));
  app.use("/api", publicRouter(ctx));
  app.use("/api", accountRouter(ctx));
  app.use("/api", workspaceRouter(ctx));
  app.use("/api", engageRouter(ctx));
  app.use("/v1", v1Router(ctx));

  app.use((_req, res) => res.status(404).json({ error: "Not found" }));

  const onError: ErrorRequestHandler = (err, _req, res, _next) => {
    if (err instanceof ZodError) return void res.status(400).json({ error: "Validation failed", issues: err.issues });
    if (err instanceof HttpError) return void res.status(err.status).json({ error: err.message, ...(err.code && { code: err.code }) });
    if (err instanceof multer.MulterError) return void res.status(err.code === "LIMIT_FILE_SIZE" ? 413 : 400).json({ error: err.message });
    if (err?.type === "entity.parse.failed") return void res.status(400).json({ error: "Invalid JSON" });
    console.error(err);
    res.status(500).json({ error: "Internal server error" });
  };
  app.use(onError);
  return app;
}
