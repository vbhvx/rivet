import request from "supertest";
import { describe, expect, it } from "vitest";
import { totpAt } from "../src/lib/totp.js";
import { bearer, lastMail, linkToken, makeApp, signup } from "./helpers.js";

describe("verification, reset, sessions", () => {
  const t = makeApp();
  const app = t.app;

  it("verifies email with a one-time token", async () => {
    const u = await signup(t, "v@example.com", false);
    expect((await request(app).get("/api/auth/me").set(bearer(u.token))).body.user.email_verified).toBe(false);
    const token = linkToken(lastMail(t, "v@example.com").text);
    expect((await request(app).post("/api/auth/verify-email").send({ token })).status).toBe(200);
    expect((await request(app).post("/api/auth/verify-email").send({ token })).status).toBe(400); // single use
    expect((await request(app).get("/api/auth/me").set(bearer(u.token))).body.user.email_verified).toBe(true);
  });

  it("resets a password, revoking existing sessions, without leaking which emails exist", async () => {
    const u = await signup(t, "r@example.com");
    const unknown = await request(app).post("/api/auth/forgot-password").send({ email: "nobody@example.com" });
    expect(unknown.status).toBe(200);
    expect(t.mailer.outbox.some((m) => m.to === "nobody@example.com")).toBe(false);

    await request(app).post("/api/auth/forgot-password").send({ email: "r@example.com" });
    const token = linkToken(lastMail(t, "r@example.com").text);
    expect((await request(app).post("/api/auth/reset-password").send({ token, password: "short" })).status).toBe(400);
    expect((await request(app).post("/api/auth/reset-password").send({ token, password: "brandnewpass1" })).status).toBe(200);
    expect((await request(app).post("/api/auth/reset-password").send({ token, password: "brandnewpass2" })).status).toBe(400);

    expect((await request(app).get("/api/auth/me").set(bearer(u.token))).status).toBe(401); // old session dead
    expect((await request(app).post("/api/auth/login").send({ email: "r@example.com", password: u.password })).status).toBe(401);
    expect((await request(app).post("/api/auth/login").send({ email: "r@example.com", password: "brandnewpass1" })).status).toBe(200);
  });

  it("logout revokes the session; sessions can be listed and revoked", async () => {
    const u = await signup(t, "s@example.com");
    const second = (await request(app).post("/api/auth/login").send({ email: u.email, password: u.password })).body.token;
    const sec = await request(app).get("/api/security").set(bearer(u.token));
    expect(sec.body.sessions).toHaveLength(2);
    const other = sec.body.sessions.find((s: { current: boolean }) => !s.current);
    expect((await request(app).delete(`/api/security/sessions/${other.id}`).set(bearer(u.token))).status).toBe(204);
    expect((await request(app).get("/api/auth/me").set(bearer(second))).status).toBe(401);
    expect((await request(app).post("/api/auth/logout").set(bearer(u.token))).status).toBe(204);
    expect((await request(app).get("/api/auth/me").set(bearer(u.token))).status).toBe(401);
  });

  it("changing password signs out other sessions but not this one", async () => {
    const u = await signup(t, "p@example.com");
    const other = (await request(app).post("/api/auth/login").send({ email: u.email, password: u.password })).body.token;
    const bad = await request(app).post("/api/security/password").set(bearer(u.token)).send({ current_password: "wrong-wrong", new_password: "anotherpass1" });
    expect(bad.status).toBe(403);
    expect((await request(app).post("/api/security/password").set(bearer(u.token)).send({ current_password: u.password, new_password: "anotherpass1" })).status).toBe(200);
    expect((await request(app).get("/api/auth/me").set(bearer(u.token))).status).toBe(200);
    expect((await request(app).get("/api/auth/me").set(bearer(other))).status).toBe(401);
  });

  it("locks out after repeated failed logins", async () => {
    const u = await signup(t, "lock@example.com");
    let last = 0;
    for (let i = 0; i < 11; i++) last = (await request(app).post("/api/auth/login").send({ email: u.email, password: "wrongwrong1" })).status;
    expect(last).toBe(429);
  });
});

describe("two-factor", () => {
  const t = makeApp();
  const app = t.app;

  it("TOTP: setup, enable, challenge at login, recovery code single-use", async () => {
    const u = await signup(t, "totp@example.com");
    const setup = await request(app).post("/api/security/totp/setup").set(bearer(u.token));
    expect(setup.body.otpauth_uri).toContain("otpauth://totp/");
    expect((await request(app).post("/api/security/totp/enable").set(bearer(u.token)).send({ code: "000000" })).status).toBe(400);
    const enable = await request(app).post("/api/security/totp/enable").set(bearer(u.token)).send({ code: totpAt(setup.body.secret, Date.now()) });
    expect(enable.status).toBe(200);
    expect(enable.body.recovery_codes).toHaveLength(8);

    const login = await request(app).post("/api/auth/login").send({ email: u.email, password: u.password });
    expect(login.body.mfa_required).toBe(true);
    expect(login.body.token).toBeUndefined();
    // the pending-MFA token must not work as a session
    expect((await request(app).get("/api/auth/me").set(bearer(login.body.mfa_token))).status).toBe(401);

    expect((await request(app).post("/api/auth/mfa/verify").send({ mfa_token: login.body.mfa_token, code: "123456" })).status).toBe(401);
    const ok = await request(app).post("/api/auth/mfa/verify").send({ mfa_token: login.body.mfa_token, code: totpAt(setup.body.secret, Date.now()) });
    expect(ok.status).toBe(200);
    expect((await request(app).get("/api/auth/me").set(bearer(ok.body.token))).status).toBe(200);

    const rc = enable.body.recovery_codes[0];
    const l2 = await request(app).post("/api/auth/login").send({ email: u.email, password: u.password });
    expect((await request(app).post("/api/auth/mfa/verify").send({ mfa_token: l2.body.mfa_token, code: rc })).status).toBe(200);
    const l3 = await request(app).post("/api/auth/login").send({ email: u.email, password: u.password });
    expect((await request(app).post("/api/auth/mfa/verify").send({ mfa_token: l3.body.mfa_token, code: rc })).status).toBe(401);

    expect((await request(app).post("/api/security/mfa/disable").set(bearer(u.token)).send({ password: "wrongwrong1" })).status).toBe(403);
    expect((await request(app).post("/api/security/mfa/disable").set(bearer(u.token)).send({ password: u.password })).status).toBe(200);
    expect((await request(app).post("/api/auth/login").send({ email: u.email, password: u.password })).body.token).toBeTruthy();
  });

  it("email OTP: enable, challenge, lock after 5 wrong codes", async () => {
    const u = await signup(t, "otp@example.com");
    await request(app).post("/api/security/email-otp/enable").set(bearer(u.token));
    const code = /\b(\d{6})\b/.exec(lastMail(t, u.email).text)![1]!;
    expect((await request(app).post("/api/security/email-otp/confirm").set(bearer(u.token)).send({ code })).status).toBe(200);

    const login = await request(app).post("/api/auth/login").send({ email: u.email, password: u.password });
    expect(login.body.method).toBe("email");
    const real = /\b(\d{6})\b/.exec(lastMail(t, u.email).text)![1]!;
    const wrong = real === "000000" ? "111111" : "000000";
    for (let i = 0; i < 5; i++) await request(app).post("/api/auth/mfa/verify").send({ mfa_token: login.body.mfa_token, code: wrong });
    expect((await request(app).post("/api/auth/mfa/verify").send({ mfa_token: login.body.mfa_token, code: real })).status).toBe(401); // burned
    await request(app).post("/api/auth/mfa/email/resend").send({ mfa_token: login.body.mfa_token });
    const fresh = /\b(\d{6})\b/.exec(lastMail(t, u.email).text)![1]!;
    expect((await request(app).post("/api/auth/mfa/verify").send({ mfa_token: login.body.mfa_token, code: fresh })).status).toBe(200);
  });
});

describe("OAuth", () => {
  const calls: string[] = [];
  const fakeFetch = (async (url: string | URL | Request) => {
    const u = String(url);
    calls.push(u);
    const json = (b: unknown) => new Response(JSON.stringify(b), { headers: { "content-type": "application/json" } });
    if (u.includes("oauth2.googleapis.com/token")) return json({ access_token: "tok" });
    if (u.includes("openidconnect.googleapis.com")) return json({ sub: "g-1", email: "Sso@Example.com", email_verified: true, name: "Sso User" });
    return json({});
  }) as typeof fetch;
  const t = makeApp({ GOOGLE_CLIENT_ID: "cid", GOOGLE_CLIENT_SECRET: "sec" }, fakeFetch);
  const app = t.app;

  it("lists providers and only enables configured ones", async () => {
    const { providers } = (await request(app).get("/api/auth/oauth/providers")).body;
    expect(providers.find((p: { id: string }) => p.id === "google").enabled).toBe(true);
    expect(providers.find((p: { id: string }) => p.id === "github").enabled).toBe(false);
    expect((await request(app).get("/api/auth/oauth/github/start")).status).toBe(404);
  });

  it("completes the flow, requires the state cookie, creates + links the account", async () => {
    const start = await request(app).get("/api/auth/oauth/google/start");
    expect(start.status).toBe(302);
    const loc = new URL(start.headers.location!);
    expect(loc.hostname).toBe("accounts.google.com");
    const state = loc.searchParams.get("state")!;
    const cookie = start.headers["set-cookie"]![0]!.split(";")[0]!;

    const noCookie = await request(app).get(`/api/auth/oauth/google/callback?code=x&state=${state}`);
    expect(noCookie.headers.location).toContain("error=");

    const cb = await request(app).get(`/api/auth/oauth/google/callback?code=x&state=${state}`).set("Cookie", cookie);
    expect(cb.status).toBe(302);
    const token = new URLSearchParams(new URL(cb.headers.location!).hash.split("?")[1]).get("token")!;
    const me = await request(app).get("/api/auth/me").set(bearer(token));
    expect(me.body.user).toMatchObject({ email: "sso@example.com", email_verified: true, has_password: false });
    expect((await request(app).get("/api/account").set(bearer(token))).body.connected_accounts[0].provider).toBe("google");
    // a password login can never succeed for an OAuth-only account
    expect((await request(app).post("/api/auth/login").send({ email: "sso@example.com", password: "!" })).status).toBe(401);
  });
});
