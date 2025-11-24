import { createHash, randomBytes, randomInt, randomUUID } from "node:crypto";
import type { Request } from "express";
import { z } from "zod";
import type { Ctx } from "../ctx.js";
import type { DB } from "../db.js";
import { getPlan, type Plan } from "./catalog.js";
import { HttpError } from "./errors.js";
import { signToken } from "./token.js";

export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
export const num = (v: unknown) => Number(v);
export const DAY = 86_400_000;
export const sqlTime = (d: Date) => d.toISOString().replace("T", " ").slice(0, 19);

export function logActivity(db: DB, userId: number, type: string, message: string) {
  db.prepare("INSERT INTO activity (user_id, type, message) VALUES (?, ?, ?)").run(userId, type, message);
}

export function notify(ctx: Ctx, userId: number, title: string, body = "") {
  const { lastInsertRowid } = ctx.db.prepare("INSERT INTO notifications (user_id, title, body) VALUES (?, ?, ?)").run(userId, title, body);
  ctx.bus.emit(`user:${userId}`, { id: Number(lastInsertRowid), title, body, created_at: sqlTime(new Date()), read_at: null });
}

export interface UserRow {
  id: number; email: string; name: string | null; password_hash: string; email_verified_at: string | null;
  status: string; locale: string; timezone: string; mfa_method: string | null; totp_secret: string | null;
  totp_pending: string | null; onboarding_json: string; onboarded_at: string | null; created_at: string;
}

export const getUser = (db: DB, id: number) => db.prepare("SELECT * FROM users WHERE id = ?").get(id) as UserRow | undefined;

export function publicUser(u: UserRow) {
  return {
    id: u.id, email: u.email, name: u.name, email_verified: !!u.email_verified_at, status: u.status,
    locale: u.locale, timezone: u.timezone, mfa_method: u.mfa_method, onboarded: !!u.onboarded_at,
    has_password: u.password_hash.includes(":"), created_at: u.created_at,
  };
}

export async function issueSession(ctx: Ctx, userId: number, req: Request) {
  const sid = randomUUID();
  ctx.db.prepare("INSERT INTO sessions (id, user_id, user_agent, ip) VALUES (?, ?, ?, ?)")
    .run(sid, userId, String(req.headers["user-agent"] ?? "").slice(0, 200), req.ip ?? null);
  return signToken(ctx.cfg.JWT_SECRET, userId, sid);
}

export function revokeSessions(db: DB, userId: number, exceptSid?: string) {
  db.prepare("UPDATE sessions SET revoked_at = CURRENT_TIMESTAMP WHERE user_id = ? AND revoked_at IS NULL AND id IS NOT ?")
    .run(userId, exceptSid ?? null);
}

/** One-time emailed tokens (verify email / reset password). Only the hash is stored. */
export function createEmailToken(db: DB, userId: number, kind: string, ttlMs: number): string {
  const token = randomBytes(32).toString("hex");
  db.prepare("UPDATE auth_tokens SET used_at = CURRENT_TIMESTAMP WHERE user_id = ? AND kind = ? AND used_at IS NULL").run(userId, kind);
  db.prepare("INSERT INTO auth_tokens (user_id, kind, token_hash, expires_at) VALUES (?, ?, ?, ?)")
    .run(userId, kind, sha256(token), sqlTime(new Date(Date.now() + ttlMs)));
  return token;
}

export function consumeEmailToken(db: DB, kind: string, token: string): number {
  const row = db.prepare("SELECT id, user_id FROM auth_tokens WHERE kind = ? AND token_hash = ? AND used_at IS NULL AND expires_at > ?")
    .get(kind, sha256(token), sqlTime(new Date())) as { id: number; user_id: number } | undefined;
  if (!row) throw new HttpError(400, "This link is invalid or has expired");
  db.prepare("UPDATE auth_tokens SET used_at = CURRENT_TIMESTAMP WHERE id = ?").run(row.id);
  return row.user_id;
}

/** 6-digit email OTP, 10 min, max 5 attempts. */
export async function sendEmailOtp(ctx: Ctx, user: UserRow, reason: string) {
  const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
  ctx.db.prepare("UPDATE auth_tokens SET used_at = CURRENT_TIMESTAMP WHERE user_id = ? AND kind = 'email_otp' AND used_at IS NULL").run(user.id);
  ctx.db.prepare("INSERT INTO auth_tokens (user_id, kind, token_hash, expires_at) VALUES (?, 'email_otp', ?, ?)")
    .run(user.id, sha256(`${user.id}:${code}`), sqlTime(new Date(Date.now() + 10 * 60_000)));
  await ctx.mailer.send({ to: user.email, subject: `Your Rivet code: ${code}`, text: `Your one-time code for ${reason} is ${code}. It expires in 10 minutes. If you didn't request it, ignore this email.` });
}

export function checkEmailOtp(db: DB, userId: number, code: string): boolean {
  const row = db.prepare("SELECT id, token_hash, attempts FROM auth_tokens WHERE user_id = ? AND kind = 'email_otp' AND used_at IS NULL AND expires_at > ? ORDER BY id DESC LIMIT 1")
    .get(userId, sqlTime(new Date())) as { id: number; token_hash: string; attempts: number } | undefined;
  if (!row) return false;
  if (row.token_hash === sha256(`${userId}:${code}`)) {
    db.prepare("UPDATE auth_tokens SET used_at = CURRENT_TIMESTAMP WHERE id = ?").run(row.id);
    return true;
  }
  db.prepare("UPDATE auth_tokens SET attempts = attempts + 1, used_at = CASE WHEN attempts + 1 >= 5 THEN CURRENT_TIMESTAMP ELSE NULL END WHERE id = ?").run(row.id);
  return false;
}

export async function sendVerificationEmail(ctx: Ctx, user: UserRow) {
  const token = createEmailToken(ctx.db, user.id, "verify_email", DAY);
  await ctx.mailer.send({
    to: user.email, subject: "Verify your email for Rivet",
    text: `Confirm your email address:\n${ctx.cfg.APP_URL}/app/#/verify?token=${token}\n\nThis link expires in 24 hours.`,
  });
}

// ---- Subscriptions / plan limits -------------------------------------------------

export interface SubRow { user_id: number; plan: string; status: string; current_period_end: string | null; cancel_at_period_end: number }

export function createInvoice(db: DB, userId: number, description: string, amount: number) {
  db.prepare("INSERT INTO invoices (user_id, description, amount_cents) VALUES (?, ?, ?)").run(userId, description, amount);
}

/**
 * Applies any due renewal/cancellation lazily (no scheduler needed). Simulated provider:
 * a renewal "charges" the default payment method; with none on file the plan lapses to free.
 */
export function settleSubscription(db: DB, userId: number): SubRow {
  db.prepare("INSERT OR IGNORE INTO subscriptions (user_id) VALUES (?)").run(userId);
  let sub = db.prepare("SELECT * FROM subscriptions WHERE user_id = ?").get(userId) as unknown as SubRow;
  const now = sqlTime(new Date());
  while (sub.plan !== "free" && sub.current_period_end && sub.current_period_end <= now) {
    const plan = getPlan(sub.plan);
    const hasCard = !!db.prepare("SELECT 1 FROM payment_methods WHERE user_id = ?").get(userId);
    if (sub.cancel_at_period_end || !hasCard) {
      db.prepare("UPDATE subscriptions SET plan = 'free', status = 'active', current_period_end = NULL, cancel_at_period_end = 0 WHERE user_id = ?").run(userId);
      logActivity(db, userId, "billing", sub.cancel_at_period_end ? "Subscription ended; moved to Starter" : "Renewal failed (no payment method); moved to Starter");
    } else {
      const next = sqlTime(new Date(Date.parse(sub.current_period_end.replace(" ", "T") + "Z") + 30 * DAY));
      db.prepare("UPDATE subscriptions SET current_period_end = ? WHERE user_id = ?").run(next, userId);
      createInvoice(db, userId, `${plan.name} plan renewal`, plan.price_cents);
      logActivity(db, userId, "billing", `${plan.name} plan renewed`);
    }
    sub = db.prepare("SELECT * FROM subscriptions WHERE user_id = ?").get(userId) as unknown as SubRow;
  }
  return sub;
}

export const planFor = (db: DB, userId: number): Plan => getPlan(settleSubscription(db, userId).plan);

export function usageCounts(db: DB, userId: number) {
  const c = (sql: string) => num((db.prepare(sql).get(userId) as { c: number }).c);
  return {
    workspaces: c("SELECT COUNT(*) c FROM workspaces WHERE owner_id = ?"),
    projects: c("SELECT COUNT(*) c FROM projects WHERE owner_id = ? AND status = 'active'"),
    api_keys: c("SELECT COUNT(*) c FROM api_keys WHERE user_id = ? AND revoked_at IS NULL"),
    storage_bytes: c("SELECT COALESCE(SUM(size), 0) c FROM files WHERE user_id = ?"),
  };
}

export function assertWithinLimit(db: DB, userId: number, resource: "workspaces" | "projects" | "api_keys") {
  const plan = planFor(db, userId);
  if (usageCounts(db, userId)[resource] >= plan.limits[resource]) {
    throw new HttpError(402, `Your ${plan.name} plan allows ${plan.limits[resource]} ${resource.replace("_", " ")}. Upgrade to add more.`, "plan_limit");
  }
}

// ---- Deployments -------------------------------------------------------------------

export const deploymentSchema = z.object({
  environment: z.enum(["development", "staging", "production"]).default("production"),
  status: z.enum(["success", "failed"]).default("success"),
  duration_ms: z.number().int().min(0).max(86_400_000).optional(),
  commit: z.string().trim().max(64).optional(),
});

/** Shared by the dashboard (JWT) and CI (API key) entry points. */
export function recordDeployment(ctx: Ctx, userId: number, projectId: number, input: unknown): number {
  const b = deploymentSchema.parse(input ?? {});
  const p = ctx.db.prepare("SELECT id, name FROM projects WHERE id = ? AND owner_id = ?").get(projectId, userId) as { id: number; name: string } | undefined;
  if (!p) throw new HttpError(404, "Project not found");
  const { lastInsertRowid } = ctx.db.prepare("INSERT INTO deployments (project_id, environment, status, duration_ms, commit_sha) VALUES (?, ?, ?, ?, ?)")
    .run(p.id, b.environment, b.status, b.duration_ms ?? null, b.commit ?? null);
  logActivity(ctx.db, userId, "deploy", `Deployment ${b.status} for "${p.name}" (${b.environment})`);
  if (b.status === "failed") notify(ctx, userId, `Deployment failed: ${p.name}`, `${b.environment} deployment reported as failed.`);
  return Number(lastInsertRowid);
}
