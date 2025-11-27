import { existsSync } from "node:fs";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import request from "supertest";
import { describe, expect, it } from "vitest";
import { bearer, makeApp, signup } from "./helpers.js";

describe("onboarding, workspaces, projects", () => {
  const t = makeApp();
  const app = t.app;

  it("walks the onboarding flow and derives tutorial progress from real data", async () => {
    const u = await signup(t, "onb@example.com");
    const a = bearer(u.token);
    const start = await request(app).get("/api/onboarding").set(a);
    expect(start.body.completed).toBe(false);
    expect((await request(app).put("/api/onboarding").set(a).send({ complete: true })).status).toBe(400); // needs a workspace

    const res = await request(app).put("/api/onboarding").set(a).send({
      profile: { name: "Ada", org: "Acme", role: "CTO" }, preferences: { stack: ["Next.js", "Postgres"], theme: "dark" },
      workspace: { name: "Acme", region: "eu-west", environment: "staging" }, complete: true,
    });
    expect(res.body).toMatchObject({ completed: true, profile: { name: "Ada", org: "Acme" }, workspace: { name: "Acme", region: "eu-west" } });
    expect(res.body.preferences.theme).toBe("dark");
    expect(res.body.steps.find((s: { id: string }) => s.id === "workspace").done).toBe(true);
    expect(res.body.steps.find((s: { id: string }) => s.id === "project").done).toBe(false);
    expect((await request(app).put("/api/onboarding").set(a).send({ preferences: { stack: ["Cobol"] } })).status).toBe(400);
  });

  it("creates projects from templates, enforces plan limits, isolates owners, generates a zip, records deployments", async () => {
    const u = await signup(t, "proj@example.com");
    const a = bearer(u.token);
    const ws = (await request(app).post("/api/workspaces").set(a).send({ name: "Main" })).body.id;
    expect((await request(app).post("/api/workspaces").set(a).send({ name: "Second" })).status).toBe(402); // Starter: 1 workspace

    const p = await request(app).post("/api/projects").set(a).send({ workspace_id: ws, name: "My API", template_slug: "api-platform" });
    expect(p.status).toBe(201);
    expect(p.body.project.modules).toContain("api-keys");
    expect((await request(app).post("/api/projects").set(a).send({ workspace_id: ws, name: "x", modules: ["nope"] })).status).toBe(400);
    expect((await request(app).post("/api/projects").set(a).send({ workspace_id: ws, name: "x", template_slug: "nope" })).status).toBe(400);
    expect((await request(app).post("/api/projects").set(a).send({ workspace_id: ws, name: "Two" })).status).toBe(201);
    const over = await request(app).post("/api/projects").set(a).send({ workspace_id: ws, name: "Three" });
    expect(over.status).toBe(402);
    expect(over.body.code).toBe("plan_limit");

    const other = await signup(t, "other@example.com");
    expect((await request(app).get(`/api/projects/${p.body.project.id}`).set(bearer(other.token))).status).toBe(404);

    const zip = await request(app).get(`/api/projects/${p.body.project.id}/generate`).set(a).buffer(true).parse((res, cb) => {
      const chunks: Buffer[] = []; res.on("data", (c: Buffer) => chunks.push(c)); res.on("end", () => cb(null, Buffer.concat(chunks)));
    });
    expect(zip.headers["content-type"]).toBe("application/zip");
    const buf = zip.body as Buffer;
    expect(buf.subarray(0, 4).toString("hex")).toBe("504b0304");
    const text = buf.toString("latin1");
    for (const f of ["my-api/rivet.config.json", "my-api/.env.example", "my-api/Dockerfile", "my-api/.github/workflows/ci.yml"]) expect(text).toContain(f);
    expect(text).toContain("API_RATE_LIMIT_PER_MIN");
    expect(text).not.toContain("GOOGLE_CLIENT_ID"); // oauth module not selected

    const id = p.body.project.id;
    expect((await request(app).post(`/api/projects/${id}/deployments`).set(a).send({ environment: "production", status: "success", duration_ms: 1200 })).status).toBe(201);
    await request(app).post(`/api/projects/${id}/deployments`).set(a).send({ status: "failed", duration_ms: 800 });
    const an = (await request(app).get("/api/analytics").set(a)).body;
    expect(an.deployments).toMatchObject({ total: 2, success: 1 });
    const onb = (await request(app).get("/api/onboarding").set(a)).body.steps;
    expect(onb.find((s: { id: string }) => s.id === "generate").done).toBe(true);
    expect(onb.find((s: { id: string }) => s.id === "deploy").done).toBe(true);

    const dash = (await request(app).get("/api/dashboard").set(a)).body;
    expect(dash.usage.projects).toBe(2);
    expect(dash.recent_activity.length).toBeGreaterThan(0);
    expect(dash.unread_notifications).toBeGreaterThan(0); // welcome + failed deploy
  });

  it("analytics include metered API calls with latency", async () => {
    const u = await signup(t, "an@example.com");
    const a = bearer(u.token);
    const key = (await request(app).post("/api/keys").set(a).send({ name: "k" })).body.key;
    await request(app).post("/v1/text/stats").set("x-api-key", key).send({ text: "one two" });
    await request(app).post("/v1/text/stats").set("x-api-key", key).send({});
    const an = (await request(app).get("/api/analytics").set(a)).body.api;
    expect(an.totals).toMatchObject({ requests: 2, errors: 1 });
    expect(an.top_endpoints[0].endpoint).toBe("POST /v1/text/stats");
    expect(an.recent).toHaveLength(2);
  });
});

describe("billing", () => {
  const t = makeApp();
  const app = t.app;
  const card = { brand: "visa", last4: "4242", exp_month: 12, exp_year: new Date().getFullYear() + 2 };

  it("requires a payment method, upgrades, invoices, unlocks add-ons, and schedules downgrade", async () => {
    const u = await signup(t, "bill@example.com");
    const a = bearer(u.token);
    expect((await request(app).post("/api/billing/subscription").set(a).send({ plan: "pro" })).body.code).toBe("payment_method_required");
    expect((await request(app).post("/api/products/postgres/install").set(a)).body.code).toBe("plan_required");

    // never accept raw card numbers
    expect((await request(app).post("/api/billing/payment-methods").set(a).send({ ...card, number: "4242424242424242" })).status).toBe(400);
    expect((await request(app).post("/api/billing/payment-methods").set(a).send(card)).status).toBe(201);
    expect((await request(app).post("/api/billing/subscription").set(a).send({ plan: "pro" })).status).toBe(200);

    const b = (await request(app).get("/api/billing").set(a)).body;
    expect(b.subscription.plan).toBe("pro");
    expect(b.payment_methods[0]).toMatchObject({ last4: "4242", is_default: 1 });
    const inv = (await request(app).get("/api/billing/invoices").set(a)).body.invoices;
    expect(inv[0]).toMatchObject({ amount_cents: 2900, number: "INV-000001" });
    expect((await request(app).post("/api/products/postgres/install").set(a)).status).toBe(201);
    expect((await request(app).post("/api/billing/subscription").set(a).send({ plan: "pro" })).status).toBe(409);
    expect((await request(app).delete(`/api/billing/payment-methods/${b.payment_methods[0].id}`).set(a)).status).toBe(409);

    await request(app).post("/api/billing/subscription/cancel").set(a);
    expect((await request(app).get("/api/billing").set(a)).body.subscription).toMatchObject({ plan: "pro", cancel_at_period_end: true });
    await request(app).post("/api/billing/subscription/resume").set(a);
    expect((await request(app).get("/api/billing").set(a)).body.subscription.cancel_at_period_end).toBe(false);
  });

  it("refuses a downgrade while over the lower plan's limits, and lapses at period end", async () => {
    const u = await signup(t, "down@example.com");
    const a = bearer(u.token);
    await request(app).post("/api/billing/payment-methods").set(a).send(card);
    await request(app).post("/api/billing/subscription").set(a).send({ plan: "pro" });
    const ws = (await request(app).post("/api/workspaces").set(a).send({ name: "A" })).body.id;
    for (const n of ["1", "2", "3"]) await request(app).post("/api/projects").set(a).send({ workspace_id: ws, name: n });
    const down = await request(app).post("/api/billing/subscription").set(a).send({ plan: "free" });
    expect(down.status).toBe(409);
    expect(down.body.code).toBe("over_limit");

    await request(app).post("/api/billing/subscription/cancel").set(a);
    t.db.prepare("UPDATE subscriptions SET current_period_end = datetime('now', '-1 day') WHERE user_id = ?").run(u.id);
    expect((await request(app).get("/api/billing").set(a)).body.subscription.plan).toBe("free");
  });

  it("renews a due subscription and issues an invoice", async () => {
    const u = await signup(t, "renew@example.com");
    const a = bearer(u.token);
    await request(app).post("/api/billing/payment-methods").set(a).send(card);
    await request(app).post("/api/billing/subscription").set(a).send({ plan: "team" });
    t.db.prepare("UPDATE subscriptions SET current_period_end = datetime('now', '-1 day') WHERE user_id = ?").run(u.id);
    const b = (await request(app).get("/api/billing").set(a)).body;
    expect(b.subscription.plan).toBe("team");
    expect(new Date(b.subscription.current_period_end.replace(" ", "T") + "Z").getTime()).toBeGreaterThan(Date.now());
    expect((await request(app).get("/api/billing/invoices").set(a)).body.invoices).toHaveLength(2);
  });
});

describe("notifications, inbox, support, public", () => {
  const t = makeApp();
  const app = t.app;

  it("lists and marks notifications read", async () => {
    const u = await signup(t, "n@example.com");
    const a = bearer(u.token);
    const first = (await request(app).get("/api/notifications").set(a)).body;
    expect(first.unread).toBeGreaterThan(0);
    await request(app).post("/api/notifications/read").set(a).send({});
    expect((await request(app).get("/api/notifications").set(a)).body.unread).toBe(0);
  });

  it("streams new notifications over SSE", async () => {
    const u = await signup(t, "sse@example.com");
    const server = app.listen(0);
    await once(server, "listening");
    try {
      const port = (server.address() as AddressInfo).port;
      const ctl = new AbortController();
      const res = await fetch(`http://127.0.0.1:${port}/api/notifications/stream`, { headers: bearer(u.token), signal: ctl.signal });
      expect(res.headers.get("content-type")).toContain("text/event-stream");
      const reader = res.body!.getReader();
      await reader.read(); // retry preamble
      await request(app).post(`/api/projects/0/deployments`).set(bearer(u.token)).send({}); // 404, no event
      const ws = (await request(app).post("/api/workspaces").set(bearer(u.token)).send({ name: "W" })).body.id;
      const pid = (await request(app).post("/api/projects").set(bearer(u.token)).send({ workspace_id: ws, name: "P" })).body.project.id;
      await request(app).post(`/api/projects/${pid}/deployments`).set(bearer(u.token)).send({ status: "failed" });
      const chunk = new TextDecoder().decode((await reader.read()).value);
      expect(chunk).toContain("event: notification");
      expect(chunk).toContain("Deployment failed");
      ctl.abort();
    } finally { server.closeAllConnections(); server.close(); }
  });

  it("inbox threads: create, reply, close, isolate", async () => {
    const u = await signup(t, "inbox@example.com");
    const a = bearer(u.token);
    const id = (await request(app).post("/api/inbox/threads").set(a).send({ subject: "Help", body: "It broke" })).body.id;
    const msgs = (await request(app).get(`/api/inbox/threads/${id}/messages`).set(a)).body.messages;
    expect(msgs.map((m: { sender: string }) => m.sender)).toEqual(["user", "system"]);
    expect((await request(app).post(`/api/inbox/threads/${id}/messages`).set(a).send({ body: "more" })).status).toBe(201);
    expect((await request(app).get("/api/inbox/threads").set(a)).body.threads[0]).toMatchObject({ subject: "Help", messages: 3 });
    expect((await request(app).get(`/api/inbox/threads/${id}/messages`).set(bearer((await signup(t, "o2@example.com")).token))).status).toBe(404);
    await request(app).patch(`/api/inbox/threads/${id}`).set(a).send({ status: "closed" });
    expect((await request(app).post(`/api/inbox/threads/${id}/messages`).set(a).send({ body: "x" })).status).toBe(409);
    expect((await request(app).get("/api/support/articles?q=2fa").set(a)).body.articles.length).toBeGreaterThan(0);
  });

  it("serves catalog/plans, accepts contact messages (rate limited), demo endpoints", async () => {
    expect((await request(app).get("/api/catalog")).body.templates.length).toBeGreaterThan(2);
    expect((await request(app).get("/api/plans")).body.plans.map((p: { id: string }) => p.id)).toEqual(["free", "pro", "team"]);
    const msg = { name: "A", email: "a@b.co", message: "Hello, I have a question." };
    expect((await request(app).post("/api/contact").send({ ...msg, email: "nope" })).status).toBe(400);
    for (let i = 0; i < 4; i++) expect((await request(app).post("/api/contact").send(msg)).status).toBe(201); // the invalid attempt above counted too
    expect((await request(app).post("/api/contact").send(msg)).status).toBe(429);
    expect((await request(app).post("/api/demo/slugify").send({ text: "Héllo Wörld" })).body.slug).toBe("hello-world");
    expect((await request(app).get("/api/dev/outbox")).status).toBe(200);
  });

  it("hides the dev outbox in production", async () => {
    const prod = makeApp({ NODE_ENV: "production", JWT_SECRET: "x".repeat(40) });
    const u = await signup(prod, "prod@example.com", false);
    expect((await request(prod.app).get("/api/dev/outbox").set(bearer(u.token))).status).toBe(404);
    expect((await request(prod.app).get("/api/dev/outbox")).status).not.toBe(200);
  });
});

describe("account lifecycle", () => {
  const t = makeApp({ UPLOAD_DIR: "./uploads-test-lifecycle" });
  const app = t.app;

  it("updates settings and validates them", async () => {
    const u = await signup(t, "set@example.com");
    const a = bearer(u.token);
    const ok = await request(app).patch("/api/account").set(a).send({ name: "New Name", locale: "fr-FR", timezone: "Europe/Paris" });
    expect(ok.body.user).toMatchObject({ name: "New Name", locale: "fr-FR", timezone: "Europe/Paris" });
    expect((await request(app).patch("/api/account").set(a).send({ timezone: "Mars/Base" })).status).toBe(400);
    const act = (await request(app).get("/api/account/activity").set(a)).body.activity;
    expect(act.some((x: { message: string }) => x.message.includes("account settings"))).toBe(true);
  });

  it("deactivation keeps data, blocks login/API keys/sessions, and reactivation restores access", async () => {
    const u = await signup(t, "deact@example.com");
    const a = bearer(u.token);
    const key = (await request(app).post("/api/keys").set(a).send({ name: "k" })).body.key;
    expect((await request(app).post("/api/account/deactivate").set(a).send({ password: "wrongwrong1" })).status).toBe(403);
    expect((await request(app).post("/api/account/deactivate").set(a).send({ password: u.password })).status).toBe(200);

    expect((await request(app).get("/api/auth/me").set(a)).status).toBe(401);
    expect((await request(app).get("/v1/whoami").set("x-api-key", key)).status).toBe(401);
    const login = await request(app).post("/api/auth/login").send({ email: u.email, password: u.password });
    expect(login.status).toBe(403);
    expect(login.body.code).toBe("deactivated");

    const re = await request(app).post("/api/auth/reactivate").send({ email: u.email, password: u.password });
    expect(re.status).toBe(200);
    expect((await request(app).get("/api/keys").set(bearer(re.body.token))).body.keys).toHaveLength(1); // data retained
    expect((await request(app).get("/v1/whoami").set("x-api-key", key)).status).toBe(200);
  });

  it("deletion requires the password, removes everything including files on disk", async () => {
    const u = await signup(t, "del@example.com");
    const a = bearer(u.token);
    const ws = (await request(app).post("/api/workspaces").set(a).send({ name: "W" })).body.id;
    await request(app).post("/api/projects").set(a).send({ workspace_id: ws, name: "P" });
    await request(app).post("/api/keys").set(a).send({ name: "k" });
    await request(app).post("/api/files").set(a).attach("file", Buffer.from("bye"), "bye.txt");
    const stored = t.db.prepare("SELECT stored_name FROM files WHERE user_id = ?").get(u.id) as { stored_name: string };
    const path = `./uploads-test-lifecycle/${stored.stored_name}`;
    expect(existsSync(path)).toBe(true);

    expect((await request(app).delete("/api/account").set(a).send({ password: "nope-nope-1" })).status).toBe(403);
    expect((await request(app).delete("/api/account").set(a).send({ password: u.password })).status).toBe(204);
    expect(existsSync(path)).toBe(false);
    for (const tbl of ["users", "workspaces", "projects", "api_keys", "files", "sessions", "subscriptions", "activity", "notifications"]) {
      expect((t.db.prepare(`SELECT COUNT(*) c FROM ${tbl} WHERE ${tbl === "users" ? "id" : tbl === "workspaces" ? "owner_id" : tbl === "projects" ? "owner_id" : "user_id"} = ?`).get(u.id) as { c: number }).c, tbl).toBe(0);
    }
    expect((await request(app).post("/api/auth/login").send({ email: u.email, password: u.password })).status).toBe(401);
  });

  it("enforces storage limits per plan", async () => {
    const u = await signup(t, "store@example.com");
    t.db.prepare("INSERT INTO files (user_id, original_name, stored_name, mime_type, size) VALUES (?, 'x', 'x', 'x', ?)").run(u.id, 100 * 1024 * 1024);
    const res = await request(app).post("/api/files").set(bearer(u.token)).attach("file", Buffer.from("more"), "a.txt");
    expect(res.status).toBe(402);
  });
});

describe("legacy database migration", () => {
  it("upgrades a v1 database in place and grandfathers existing users", async () => {
    const { DatabaseSync } = await import("node:sqlite");
    const { mkdtempSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { openDb } = await import("../src/db.js");
    const path = join(mkdtempSync(join(tmpdir(), "mig-")), "old.db");
    const old = new DatabaseSync(path);
    old.exec(`CREATE TABLE users (id INTEGER PRIMARY KEY AUTOINCREMENT, email TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
      CREATE TABLE api_keys (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER, name TEXT, prefix TEXT, key_hash TEXT, created_at TEXT, last_used_at TEXT, revoked_at TEXT);
      CREATE TABLE usage (id INTEGER PRIMARY KEY AUTOINCREMENT, key_id INTEGER, endpoint TEXT, status INTEGER, created_at TEXT);
      INSERT INTO users (email, password_hash) VALUES ('old@example.com', 'x:y');`);
    old.close();
    const db = openDb(path);
    const row = db.prepare("SELECT email_verified_at, onboarded_at, status FROM users").get() as Record<string, string | null>;
    expect(row.email_verified_at).toBeTruthy();
    expect(row.status).toBe("active");
    expect(db.prepare("SELECT plan FROM subscriptions").get()).toEqual({ plan: "free" });
    db.close();
    openDb(path).close(); // idempotent
  });
});

describe("CI deployment reporting via API key", () => {
  it("records a deployment with x-api-key and scopes it to the key owner's projects", async () => {
    const t = makeApp();
    const a = await signup(t, "ci@example.com"), b = await signup(t, "ci2@example.com");
    const ws = (await request(t.app).post("/api/workspaces").set(bearer(a.token)).send({ name: "W" })).body.id;
    const pid = (await request(t.app).post("/api/projects").set(bearer(a.token)).send({ workspace_id: ws, name: "P" })).body.project.id;
    const key = (await request(t.app).post("/api/keys").set(bearer(a.token)).send({ name: "ci" })).body.key;
    const keyB = (await request(t.app).post("/api/keys").set(bearer(b.token)).send({ name: "ci" })).body.key;
    expect((await request(t.app).post(`/v1/projects/${pid}/deployments`).set("x-api-key", key).send({ status: "success", commit: "abc123" })).status).toBe(201);
    expect((await request(t.app).post(`/v1/projects/${pid}/deployments`).set("x-api-key", keyB).send({})).status).toBe(404);
    expect((await request(t.app).get(`/api/projects/${pid}/deployments`).set(bearer(a.token))).body.deployments[0].commit_sha).toBe("abc123");
  });
});
