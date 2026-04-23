import { Router, type Request } from "express";
import { z } from "zod";
import type { Ctx } from "../ctx.js";
import { HttpError } from "../lib/errors.js";
import { createLimiter, rateLimit } from "../lib/limiter.js";
import { hashPassword, verifyPassword } from "../lib/password.js";
import {
  checkEmailOtp, consumeEmailToken, createEmailToken, getUser, issueSession, logActivity, notify,
  publicUser, revokeSessions, sendEmailOtp, sendVerificationEmail, sha256, type UserRow,
} from "../lib/services.js";
import { signPurposeToken, verifyPurposeToken } from "../lib/token.js";
import { verifyTotp } from "../lib/totp.js";
import { requireAuth } from "../middleware/auth.js";
import { oauthRouter } from "./oauth.js";

const email = z.string().trim().email().toLowerCase();
const password = z.string().min(8).max(200);

export function authRouter(ctx: Ctx) {
  const { db, cfg } = ctx;
  const r = Router();
  r.use(rateLimit(cfg.AUTH_RATE_LIMIT, 15 * 60_000, "auth:"));
  const loginFails = createLimiter(10, 15 * 60_000); // per email
  const mfaFails = createLimiter(10, 15 * 60_000);   // per user

  async function finishLogin(req: Request, user: UserRow) {
    return { token: await issueSession(ctx, user.id, req), user: publicUser(user) };
  }

  /** After a verified primary factor: either start MFA or open a session. */
  async function afterPrimaryAuth(req: Request, user: UserRow): Promise<Record<string, unknown>> {
    if (user.mfa_method) {
      if (user.mfa_method === "email") await sendEmailOtp(ctx, user, "signing in");
      const mfa_token = await signPurposeToken(cfg.JWT_SECRET, "mfa", { sub: String(user.id) }, "10m");
      return { mfa_required: true, mfa_token, method: user.mfa_method };
    }
    logActivity(db, user.id, "login", "Signed in");
    return finishLogin(req, user);
  }

  async function mfaUserId(token: string): Promise<number> {
    try { return Number((await verifyPurposeToken(cfg.JWT_SECRET, token, "mfa")).sub); }
    catch { throw new HttpError(401, "Sign-in expired, please log in again"); }
  }

  function useRecoveryCode(userId: number, code: string): boolean {
    const row = db.prepare("SELECT id FROM recovery_codes WHERE user_id = ? AND code_hash = ? AND used_at IS NULL")
      .get(userId, sha256(code.replace(/\s/g, "").toLowerCase())) as { id: number } | undefined;
    if (!row) return false;
    db.prepare("UPDATE recovery_codes SET used_at = CURRENT_TIMESTAMP WHERE id = ?").run(row.id);
    return true;
  }

  r.post("/register", async (req, res) => {
    const body = z.object({ email, password, name: z.string().trim().max(100).optional() }).parse(req.body);
    if (db.prepare("SELECT 1 FROM users WHERE email = ?").get(body.email)) throw new HttpError(409, "Email already registered");
    const { lastInsertRowid } = db.prepare("INSERT INTO users (email, password_hash, name) VALUES (?, ?, ?)")
      .run(body.email, await hashPassword(body.password), body.name ?? null);
    const user = getUser(db, Number(lastInsertRowid))!;
    db.prepare("INSERT INTO subscriptions (user_id) VALUES (?)").run(user.id);
    await sendVerificationEmail(ctx, user);
    logActivity(db, user.id, "account", "Account created");
    notify(ctx, user.id, "Welcome to Rivet", "Verify your email and finish onboarding to create your first project.");
    res.status(201).json(await finishLogin(req, user));
  });

  r.post("/login", async (req, res) => {
    const body = z.object({ email, password: z.string().max(200) }).parse(req.body);
    if (!loginFails.hit(body.email)) throw new HttpError(429, "Too many failed attempts, try again later");
    const user = db.prepare("SELECT * FROM users WHERE email = ?").get(body.email) as UserRow | undefined;
    if (!user || !(await verifyPassword(body.password, user.password_hash))) throw new HttpError(401, "Invalid credentials");
    loginFails.reset(body.email);
    if (user.status === "deactivated") throw new HttpError(403, "This account is deactivated. Reactivate it to continue.", "deactivated");
    res.json(await afterPrimaryAuth(req, user));
  });

  r.post("/reactivate", async (req, res) => {
    const body = z.object({ email, password: z.string().max(200) }).parse(req.body);
    if (!loginFails.hit(body.email)) throw new HttpError(429, "Too many failed attempts, try again later");
    const user = db.prepare("SELECT * FROM users WHERE email = ?").get(body.email) as UserRow | undefined;
    if (!user || !(await verifyPassword(body.password, user.password_hash))) throw new HttpError(401, "Invalid credentials");
    loginFails.reset(body.email);
    if (user.status === "deactivated") {
      db.prepare("UPDATE users SET status = 'active', deactivated_at = NULL WHERE id = ?").run(user.id);
      logActivity(db, user.id, "account", "Account reactivated");
    }
    res.json(await afterPrimaryAuth(req, getUser(db, user.id)!));
  });

  r.post("/mfa/verify", async (req, res) => {
    const body = z.object({ mfa_token: z.string(), code: z.string().trim().min(6).max(20) }).parse(req.body);
    const userId = await mfaUserId(body.mfa_token);
    if (!mfaFails.hit(String(userId))) throw new HttpError(429, "Too many failed attempts, try again later");
    const user = getUser(db, userId);
    if (!user || user.status !== "active") throw new HttpError(401, "Sign-in expired, please log in again");
    const ok = user.mfa_method === "totp" ? verifyTotp(user.totp_secret ?? "", body.code) || useRecoveryCode(userId, body.code)
      : user.mfa_method === "email" ? checkEmailOtp(db, userId, body.code) || useRecoveryCode(userId, body.code) : false;
    if (!ok) throw new HttpError(401, "Invalid code");
    mfaFails.reset(String(userId));
    logActivity(db, userId, "login", "Signed in with two-factor verification");
    res.json(await finishLogin(req, user));
  });

  r.post("/mfa/email/resend", async (req, res) => {
    const { mfa_token } = z.object({ mfa_token: z.string() }).parse(req.body);
    const user = getUser(db, await mfaUserId(mfa_token));
    if (user?.mfa_method === "email") await sendEmailOtp(ctx, user, "signing in");
    res.json({ ok: true });
  });

  r.post("/verify-email", (req, res) => {
    const { token } = z.object({ token: z.string().min(10).max(200) }).parse(req.body);
    const userId = consumeEmailToken(db, "verify_email", token);
    db.prepare("UPDATE users SET email_verified_at = COALESCE(email_verified_at, CURRENT_TIMESTAMP) WHERE id = ?").run(userId);
    logActivity(db, userId, "account", "Email verified");
    res.json({ ok: true });
  });

  r.post("/resend-verification", requireAuth(ctx), async (req, res) => {
    const user = getUser(db, req.userId!)!;
    if (user.email_verified_at) return void res.json({ ok: true, already_verified: true });
    await sendVerificationEmail(ctx, user);
    res.json({ ok: true });
  });

  r.post("/forgot-password", async (req, res) => {
    const { email: addr } = z.object({ email }).parse(req.body);
    const user = db.prepare("SELECT * FROM users WHERE email = ? AND status = 'active'").get(addr) as UserRow | undefined;
    if (user) {
      const token = createEmailToken(db, user.id, "reset_password", 60 * 60_000);
      await ctx.mailer.send({ to: user.email, subject: "Reset your Rivet password", text: `Choose a new password:\n${cfg.APP_URL}/app/#/reset?token=${token}\n\nThis link expires in 1 hour. If you didn't ask for this, ignore this email.` });
    }
    // Same response either way so the endpoint can't be used to enumerate accounts.
    res.json({ ok: true });
  });

  r.post("/reset-password", async (req, res) => {
    const body = z.object({ token: z.string().min(10).max(200), password }).parse(req.body);
    const userId = consumeEmailToken(db, "reset_password", body.token);
    db.prepare("UPDATE users SET password_hash = ?, email_verified_at = COALESCE(email_verified_at, CURRENT_TIMESTAMP) WHERE id = ?")
      .run(await hashPassword(body.password), userId);
    revokeSessions(db, userId);
    logActivity(db, userId, "security", "Password reset");
    notify(ctx, userId, "Password changed", "Your password was reset and all sessions were signed out.");
    res.json({ ok: true });
  });

  r.post("/logout", requireAuth(ctx), (req, res) => {
    db.prepare("UPDATE sessions SET revoked_at = CURRENT_TIMESTAMP WHERE id = ?").run(req.sessionId!);
    res.status(204).end();
  });

  r.get("/me", requireAuth(ctx), (req, res) => {
    const user = getUser(db, req.userId!);
    if (!user) throw new HttpError(404, "User not found");
    res.json({ user: publicUser(user) });
  });

  r.use("/oauth", oauthRouter(ctx, afterPrimaryAuth));
  return r;
}
