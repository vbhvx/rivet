import { Router, type Request } from "express";
import { randomBytes } from "node:crypto";
import type { Ctx } from "../ctx.js";
import { HttpError } from "../lib/errors.js";
import { getUser, logActivity, notify, type UserRow } from "../lib/services.js";
import { signPurposeToken, verifyPurposeToken } from "../lib/token.js";

interface Provider {
  id: "google" | "github"; name: string; authorize: string; token: string; userinfo: string; scope: string;
  creds: (c: Ctx["cfg"]) => { id?: string; secret?: string };
}
const PROVIDERS: Provider[] = [
  { id: "google", name: "Google", authorize: "https://accounts.google.com/o/oauth2/v2/auth", token: "https://oauth2.googleapis.com/token",
    userinfo: "https://openidconnect.googleapis.com/v1/userinfo", scope: "openid email profile",
    creds: (c) => ({ id: c.GOOGLE_CLIENT_ID, secret: c.GOOGLE_CLIENT_SECRET }) },
  { id: "github", name: "GitHub", authorize: "https://github.com/login/oauth/authorize", token: "https://github.com/login/oauth/access_token",
    userinfo: "https://api.github.com/user", scope: "read:user user:email",
    creds: (c) => ({ id: c.GITHUB_CLIENT_ID, secret: c.GITHUB_CLIENT_SECRET }) },
];

const cookie = (req: Request, name: string) =>
  req.headers.cookie?.split(/;\s*/).map((c) => c.split("=")).find(([k]) => k === name)?.[1];

type AfterAuth = (req: Request, user: UserRow) => Promise<Record<string, unknown>>;

export function oauthRouter(ctx: Ctx, afterPrimaryAuth: AfterAuth) {
  const { db, cfg } = ctx;
  const r = Router();
  const secure = cfg.APP_URL.startsWith("https://");
  const redirectUri = (p: Provider) => `${cfg.APP_URL}/api/auth/oauth/${p.id}/callback`;
  const back = (res: import("express").Response, params: Record<string, string>) =>
    res.redirect(`${cfg.APP_URL}/app/#/oauth?${new URLSearchParams(params)}`);

  r.get("/providers", (_req, res) => {
    res.json({ providers: PROVIDERS.map((p) => ({ id: p.id, name: p.name, enabled: !!(p.creds(cfg).id && p.creds(cfg).secret) })) });
  });

  r.get("/:provider/start", async (req, res) => {
    const p = PROVIDERS.find((x) => x.id === req.params.provider);
    const c = p?.creds(cfg);
    if (!p || !c?.id || !c.secret) throw new HttpError(404, "This sign-in provider is not configured");
    const nonce = randomBytes(16).toString("hex");
    const state = await signPurposeToken(cfg.JWT_SECRET, "oauth", { provider: p.id, nonce }, "10m");
    // The nonce cookie binds the flow to this browser (prevents login CSRF).
    res.cookie("oauth_nonce", nonce, { httpOnly: true, sameSite: "lax", secure, maxAge: 600_000, path: "/api/auth/oauth" });
    res.redirect(`${p.authorize}?${new URLSearchParams({
      client_id: c.id, redirect_uri: redirectUri(p), response_type: "code", scope: p.scope, state,
    })}`);
  });

  r.get("/:provider/callback", async (req, res) => {
    const p = PROVIDERS.find((x) => x.id === req.params.provider);
    const c = p?.creds(cfg);
    if (!p || !c?.id || !c.secret) throw new HttpError(404, "This sign-in provider is not configured");
    res.clearCookie("oauth_nonce", { path: "/api/auth/oauth" });
    try {
      if (req.query.error) throw new Error("Sign-in was cancelled");
      const claims = await verifyPurposeToken(cfg.JWT_SECRET, String(req.query.state ?? ""), "oauth");
      if (claims.provider !== p.id || claims.nonce !== cookie(req, "oauth_nonce")) throw new Error("Invalid sign-in state");
      const profile = await fetchProfile(p, c as { id: string; secret: string }, String(req.query.code ?? ""));
      const user = findOrCreateUser(p.id, profile);
      if (user.status === "deactivated") throw new Error("This account is deactivated. Log in with your password to reactivate it.");
      const result = await afterPrimaryAuth(req, user);
      // Fragment (not query) so the token never reaches server logs or Referer headers.
      back(res, result.mfa_required ? { mfa_token: String(result.mfa_token), method: String(result.method) } : { token: String(result.token) });
    } catch (e) {
      back(res, { error: e instanceof Error && !(e instanceof HttpError) && e.message.length < 120 ? e.message : "Sign-in failed" });
    }
  });

  async function fetchProfile(p: Provider, c: { id: string; secret: string }, code: string) {
    if (!code) throw new Error("Missing authorization code");
    const tokRes = await ctx.fetch(p.token, {
      method: "POST", headers: { accept: "application/json", "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: c.id, client_secret: c.secret, code, redirect_uri: redirectUri(p), grant_type: "authorization_code" }),
    });
    const tok = (await tokRes.json()) as { access_token?: string };
    if (!tok.access_token) throw new Error("Could not complete sign-in with " + p.name);
    const h = { authorization: `Bearer ${tok.access_token}`, accept: "application/json", "user-agent": "rivet" };
    const info = (await (await ctx.fetch(p.userinfo, { headers: h })).json()) as Record<string, unknown>;
    if (p.id === "google") {
      return { id: String(info.sub), email: String(info.email ?? "").toLowerCase(), verified: info.email_verified === true, name: info.name ? String(info.name) : null };
    }
    const emails = (await (await ctx.fetch("https://api.github.com/user/emails", { headers: h })).json()) as Array<{ email: string; primary: boolean; verified: boolean }>;
    const best = Array.isArray(emails) ? emails.find((e) => e.primary && e.verified) ?? emails.find((e) => e.verified) : undefined;
    return { id: String(info.id), email: (best?.email ?? "").toLowerCase(), verified: !!best, name: info.name ? String(info.name) : info.login ? String(info.login) : null };
  }

  function findOrCreateUser(provider: string, prof: { id: string; email: string; verified: boolean; name: string | null }): UserRow {
    const linked = db.prepare("SELECT user_id FROM oauth_accounts WHERE provider = ? AND provider_user_id = ?").get(provider, prof.id) as { user_id: number } | undefined;
    if (linked) return getUser(db, linked.user_id)!;
    // Only trust the provider's email if it is verified; otherwise anyone could claim someone else's account.
    if (!prof.email || !prof.verified) throw new Error("Your provider account has no verified email address");
    let user = db.prepare("SELECT * FROM users WHERE email = ?").get(prof.email) as UserRow | undefined;
    if (!user) {
      const hash = "!"; // no password set: verifyPassword() can never match this
      const { lastInsertRowid } = db.prepare("INSERT INTO users (email, password_hash, name, email_verified_at) VALUES (?, ?, ?, CURRENT_TIMESTAMP)").run(prof.email, hash, prof.name);
      user = getUser(db, Number(lastInsertRowid))!;
      db.prepare("INSERT INTO subscriptions (user_id) VALUES (?)").run(user.id);
      logActivity(db, user.id, "account", `Account created with ${provider}`);
      notify(ctx, user.id, "Welcome to Rivet", "Finish onboarding to create your first project.");
    } else if (!user.email_verified_at) {
      db.prepare("UPDATE users SET email_verified_at = CURRENT_TIMESTAMP WHERE id = ?").run(user.id);
    }
    db.prepare("INSERT INTO oauth_accounts (provider, provider_user_id, user_id, email) VALUES (?, ?, ?, ?)").run(provider, prof.id, user.id, prof.email);
    logActivity(db, user.id, "security", `Connected ${provider} account`);
    return getUser(db, user.id)!;
  }

  return r;
}
