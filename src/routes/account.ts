import { Router } from "express";
import { randomBytes } from "node:crypto";
import { resolve } from "node:path";
import { unlinkSync } from "node:fs";
import { z } from "zod";
import type { Ctx } from "../ctx.js";
import { HttpError } from "../lib/errors.js";
import { hashPassword, verifyPassword } from "../lib/password.js";
import { STACKS, getPlan } from "../lib/catalog.js";
import {
  checkEmailOtp, getUser, logActivity, notify, planFor, publicUser, revokeSessions, sendEmailOtp,
  settleSubscription, sha256, usageCounts, type UserRow,
} from "../lib/services.js";
import { newTotpSecret, otpauthUri, verifyTotp } from "../lib/totp.js";
import { createLimiter } from "../lib/limiter.js";
import { requireAuth } from "../middleware/auth.js";

/** Re-checks the password (or, for password-less OAuth accounts, the typed email) before a sensitive action. */
async function confirmIdentity(user: UserRow, body: { password?: string; confirm?: string }) {
  if (user.password_hash.includes(":")) {
    if (!body.password || !(await verifyPassword(body.password, user.password_hash))) throw new HttpError(403, "Incorrect password");
  } else if ((body.confirm ?? "").toLowerCase() !== user.email) {
    throw new HttpError(403, "Type your email address to confirm");
  }
}

function recoveryCodes(ctx: Ctx, userId: number): string[] {
  ctx.db.prepare("DELETE FROM recovery_codes WHERE user_id = ?").run(userId);
  const codes = Array.from({ length: 8 }, () => randomBytes(5).toString("hex"));
  const ins = ctx.db.prepare("INSERT INTO recovery_codes (user_id, code_hash) VALUES (?, ?)");
  for (const c of codes) ins.run(userId, sha256(c));
  return codes;
}

export function accountRouter(ctx: Ctx) {
  const { db, cfg } = ctx;
  const r = Router();
  r.use(requireAuth(ctx));
  const stepUpFails = createLimiter(10, 15 * 60_000);
  const guard = (userId: number) => { if (!stepUpFails.hit(String(userId))) throw new HttpError(429, "Too many attempts, try again later"); };

  const mkProfile = (userId: number) => {
    const u = getUser(db, userId)!;
    const sub = settleSubscription(db, userId);
    const connected = db.prepare("SELECT provider, email, created_at FROM oauth_accounts WHERE user_id = ?").all(userId);
    return { user: publicUser(u), plan: getPlan(sub.plan).id, connected_accounts: connected };
  };

  // ---- Account / profile -------------------------------------------------------
  r.get("/account", (req, res) => res.json(mkProfile(req.userId!)));

  r.patch("/account", (req, res) => {
    const b = z.object({
      name: z.string().trim().min(1).max(100), locale: z.string().regex(/^[a-z]{2}(-[A-Z]{2})?$/),
      timezone: z.string().max(60).refine((tz) => { try { Intl.DateTimeFormat(undefined, { timeZone: tz }); return true; } catch { return false; } }, "Unknown timezone"),
    }).partial().parse(req.body);
    const u = getUser(db, req.userId!)!;
    db.prepare("UPDATE users SET name = ?, locale = ?, timezone = ? WHERE id = ?")
      .run(b.name ?? u.name, b.locale ?? u.locale, b.timezone ?? u.timezone, u.id);
    logActivity(db, u.id, "account", "Updated account settings");
    res.json(mkProfile(u.id));
  });

  r.get("/account/activity", (req, res) => {
    const limit = Math.min(100, Number(req.query.limit) || 30);
    const before = Number(req.query.before) || Number.MAX_SAFE_INTEGER;
    res.json({ activity: db.prepare("SELECT id, type, message, created_at FROM activity WHERE user_id = ? AND id < ? ORDER BY id DESC LIMIT ?").all(req.userId!, before, limit) });
  });

  r.post("/account/deactivate", async (req, res) => {
    const b = z.object({ password: z.string().max(200).optional(), confirm: z.string().optional() }).parse(req.body);
    const user = getUser(db, req.userId!)!;
    guard(user.id);
    await confirmIdentity(user, b);
    db.prepare("UPDATE users SET status = 'deactivated', deactivated_at = CURRENT_TIMESTAMP WHERE id = ?").run(user.id);
    revokeSessions(db, user.id);
    logActivity(db, user.id, "account", "Account deactivated");
    res.json({ ok: true });
  });

  r.delete("/account", async (req, res) => {
    const b = z.object({ password: z.string().max(200).optional(), confirm: z.string().optional() }).parse(req.body ?? {});
    const user = getUser(db, req.userId!)!;
    guard(user.id);
    await confirmIdentity(user, b);
    const files = db.prepare("SELECT stored_name FROM files WHERE user_id = ?").all(user.id) as Array<{ stored_name: string }>;
    db.prepare("DELETE FROM users WHERE id = ?").run(user.id); // cascades to every owned row
    for (const f of files) { try { unlinkSync(resolve(cfg.UPLOAD_DIR, f.stored_name)); } catch { /* already gone */ } }
    res.status(204).end();
  });

  // ---- Security -----------------------------------------------------------------
  r.get("/security", (req, res) => {
    const u = getUser(db, req.userId!)!;
    const codes = db.prepare("SELECT COUNT(*) c FROM recovery_codes WHERE user_id = ? AND used_at IS NULL").get(u.id) as { c: number };
    const sessions = db.prepare("SELECT id, user_agent, ip, created_at, last_seen_at FROM sessions WHERE user_id = ? AND revoked_at IS NULL ORDER BY last_seen_at DESC").all(u.id) as Array<{ id: string }>;
    res.json({
      email_verified: !!u.email_verified_at, mfa_method: u.mfa_method, recovery_codes_remaining: Number(codes.c),
      has_password: u.password_hash.includes(":"),
      sessions: sessions.map((s) => ({ ...s, current: s.id === req.sessionId })),
    });
  });

  r.post("/security/totp/setup", (req, res) => {
    const u = getUser(db, req.userId!)!;
    if (u.mfa_method) throw new HttpError(409, "Disable the current two-factor method first");
    const secret = newTotpSecret();
    db.prepare("UPDATE users SET totp_pending = ? WHERE id = ?").run(secret, u.id);
    res.json({ secret, otpauth_uri: otpauthUri(secret, u.email) });
  });

  r.post("/security/totp/enable", (req, res) => {
    const { code } = z.object({ code: z.string().trim() }).parse(req.body);
    const u = getUser(db, req.userId!)!;
    guard(u.id);
    if (!u.totp_pending) throw new HttpError(400, "Start setup first");
    if (!verifyTotp(u.totp_pending, code)) throw new HttpError(400, "That code is incorrect");
    db.prepare("UPDATE users SET mfa_method = 'totp', totp_secret = totp_pending, totp_pending = NULL WHERE id = ?").run(u.id);
    logActivity(db, u.id, "security", "Enabled authenticator-app 2FA");
    notify(ctx, u.id, "Two-factor enabled", "Authenticator-app verification is now required at sign-in.");
    res.json({ ok: true, recovery_codes: recoveryCodes(ctx, u.id) });
  });

  r.post("/security/email-otp/enable", async (req, res) => {
    const u = getUser(db, req.userId!)!;
    if (u.mfa_method) throw new HttpError(409, "Disable the current two-factor method first");
    if (!u.email_verified_at) throw new HttpError(403, "Verify your email first", "email_unverified");
    await sendEmailOtp(ctx, u, "enabling two-factor");
    res.json({ ok: true });
  });

  r.post("/security/email-otp/confirm", (req, res) => {
    const { code } = z.object({ code: z.string().trim() }).parse(req.body);
    const u = getUser(db, req.userId!)!;
    guard(u.id);
    if (u.mfa_method) throw new HttpError(409, "Two-factor is already enabled");
    if (!checkEmailOtp(db, u.id, code)) throw new HttpError(400, "That code is incorrect or expired");
    db.prepare("UPDATE users SET mfa_method = 'email' WHERE id = ?").run(u.id);
    logActivity(db, u.id, "security", "Enabled email-code 2FA");
    res.json({ ok: true, recovery_codes: recoveryCodes(ctx, u.id) });
  });

  r.post("/security/mfa/disable", async (req, res) => {
    const b = z.object({ password: z.string().max(200).optional(), confirm: z.string().optional() }).parse(req.body);
    const u = getUser(db, req.userId!)!;
    guard(u.id);
    await confirmIdentity(u, b);
    db.prepare("UPDATE users SET mfa_method = NULL, totp_secret = NULL, totp_pending = NULL WHERE id = ?").run(u.id);
    db.prepare("DELETE FROM recovery_codes WHERE user_id = ?").run(u.id);
    logActivity(db, u.id, "security", "Disabled two-factor authentication");
    res.json({ ok: true });
  });

  r.post("/security/password", async (req, res) => {
    const b = z.object({ current_password: z.string().max(200).optional(), new_password: z.string().min(8).max(200) }).parse(req.body);
    const u = getUser(db, req.userId!)!;
    guard(u.id);
    if (u.password_hash.includes(":") && !(await verifyPassword(b.current_password ?? "", u.password_hash))) throw new HttpError(403, "Current password is incorrect");
    db.prepare("UPDATE users SET password_hash = ? WHERE id = ?").run(await hashPassword(b.new_password), u.id);
    revokeSessions(db, u.id, req.sessionId); // sign out everywhere else
    logActivity(db, u.id, "security", "Changed password");
    res.json({ ok: true });
  });

  r.delete("/security/sessions/:id", (req, res) => {
    const { changes } = db.prepare("UPDATE sessions SET revoked_at = CURRENT_TIMESTAMP WHERE id = ? AND user_id = ? AND revoked_at IS NULL").run(String(req.params.id), req.userId!);
    if (!changes) throw new HttpError(404, "Session not found");
    res.status(204).end();
  });

  r.delete("/security/sessions", (req, res) => {
    revokeSessions(db, req.userId!, req.sessionId); // all except the current one
    res.status(204).end();
  });

  // ---- Onboarding ---------------------------------------------------------------
  const prefsSchema = z.object({
    stack: z.array(z.enum(STACKS as [string, ...string[]])).max(10),
    theme: z.enum(["system", "light", "dark"]),
    notifications: z.object({ email: z.boolean(), product: z.boolean(), digest: z.boolean() }),
  }).partial();

  const readOnboarding = (u: UserRow) => {
    const j = JSON.parse(u.onboarding_json || "{}") as { org?: string; role?: string; preferences?: z.infer<typeof prefsSchema> };
    const ws = db.prepare("SELECT id, name, region, environment FROM workspaces WHERE owner_id = ? ORDER BY id LIMIT 1").get(u.id) ?? null;
    const has = (sql: string) => !!db.prepare(sql).get(u.id);
    const steps = [
      { id: "workspace", title: "Set up your workspace", description: "Name it and pick a default region and environment.", done: !!ws, link: "#/onboarding" },
      { id: "verify", title: "Verify your email", description: "Required before you can create API keys.", done: !!u.email_verified_at, link: "#/security" },
      { id: "project", title: "Create your first project", description: "Pick a template and the modules you need.", done: has("SELECT 1 FROM projects WHERE owner_id = ?"), link: "#/projects" },
      { id: "generate", title: "Generate the starter kit", description: "Download the scaffold for your project.", done: has("SELECT 1 FROM activity WHERE user_id = ? AND type = 'generate'"), link: "#/projects" },
      { id: "key", title: "Create an API key", description: "Call the metered /v1 API.", done: has("SELECT 1 FROM api_keys WHERE user_id = ?"), link: "#/security" },
      { id: "deploy", title: "Record a deployment", description: "Report a deploy from CI to see deployment analytics.", done: has("SELECT 1 FROM deployments d JOIN projects p ON p.id = d.project_id WHERE p.owner_id = ?"), link: "#/projects" },
    ];
    return {
      completed: !!u.onboarded_at,
      profile: { name: u.name, org: j.org ?? "", role: j.role ?? "" },
      preferences: { stack: [], theme: "system", notifications: { email: true, product: true, digest: false }, ...j.preferences },
      workspace: ws, steps,
    };
  };

  r.get("/onboarding", (req, res) => res.json(readOnboarding(getUser(db, req.userId!)!)));

  r.put("/onboarding", (req, res) => {
    const b = z.object({
      profile: z.object({ name: z.string().trim().min(1).max(100), org: z.string().trim().max(100), role: z.string().trim().max(60) }).partial(),
      preferences: prefsSchema,
      workspace: z.object({ name: z.string().trim().min(1).max(80), region: z.enum(["us-east", "us-west", "eu-west", "ap-south"]), environment: z.enum(["development", "staging", "production"]) }).partial(),
      complete: z.boolean(),
    }).partial().parse(req.body);
    const u = getUser(db, req.userId!)!;
    const cur = JSON.parse(u.onboarding_json || "{}") as Record<string, unknown>;
    const next = { ...cur, ...(b.profile?.org !== undefined && { org: b.profile.org }), ...(b.profile?.role !== undefined && { role: b.profile.role }),
      preferences: { ...(cur.preferences as object | undefined), ...b.preferences } };
    db.prepare("UPDATE users SET name = ?, onboarding_json = ? WHERE id = ?").run(b.profile?.name ?? u.name, JSON.stringify(next), u.id);
    if (b.workspace) {
      const ws = db.prepare("SELECT id FROM workspaces WHERE owner_id = ? ORDER BY id LIMIT 1").get(u.id) as { id: number } | undefined;
      if (ws) db.prepare("UPDATE workspaces SET name = COALESCE(?, name), region = COALESCE(?, region), environment = COALESCE(?, environment) WHERE id = ?")
        .run(b.workspace.name ?? null, b.workspace.region ?? null, b.workspace.environment ?? null, ws.id);
      else if (b.workspace.name) {
        db.prepare("INSERT INTO workspaces (owner_id, name, region, environment) VALUES (?, ?, ?, ?)")
          .run(u.id, b.workspace.name, b.workspace.region ?? "us-east", b.workspace.environment ?? "production");
        logActivity(db, u.id, "workspace", `Created workspace "${b.workspace.name}"`);
      }
    }
    if (b.complete) {
      const hasWs = db.prepare("SELECT 1 FROM workspaces WHERE owner_id = ?").get(u.id);
      if (!hasWs) throw new HttpError(400, "Create a workspace to finish onboarding");
      db.prepare("UPDATE users SET onboarded_at = COALESCE(onboarded_at, CURRENT_TIMESTAMP) WHERE id = ?").run(u.id);
      logActivity(db, u.id, "account", "Completed onboarding");
    }
    res.json(readOnboarding(getUser(db, u.id)!));
  });

  // Plan limits vs current usage (used by the UI to show upgrade prompts)
  r.get("/account/limits", (req, res) => res.json({ plan: planFor(db, req.userId!), usage: usageCounts(db, req.userId!) }));

  return r;
}
