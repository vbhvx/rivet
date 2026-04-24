import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { openDb } from "../src/db.js";

let dir: string;
let app: ReturnType<typeof createApp>;
const creds = { email: "Test@Example.com", password: "supersecret1" };

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), "starter-"));
  const cfg = loadConfig({ NODE_ENV: "test", UPLOAD_DIR: dir, MAX_UPLOAD_MB: "1" });
  app = createApp(openDb(":memory:"), cfg);
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("auth", () => {
  it("registers, rejects duplicates, logs in, returns /me", async () => {
    const reg = await request(app).post("/api/auth/register").send(creds);
    expect(reg.status).toBe(201);
    expect(reg.body.user.email).toBe("test@example.com");
    expect((await request(app).post("/api/auth/register").send(creds)).status).toBe(409);

    const login = await request(app).post("/api/auth/login").send(creds);
    expect(login.status).toBe(200);
    const me = await request(app).get("/api/auth/me").set("Authorization", `Bearer ${login.body.token}`);
    expect(me.body.user.email).toBe("test@example.com");
  });

  it("rejects bad password, short password and missing token", async () => {
    expect((await request(app).post("/api/auth/login").send({ ...creds, password: "wrongpass1" })).status).toBe(401);
    expect((await request(app).post("/api/auth/register").send({ email: "a@b.co", password: "short" })).status).toBe(400);
    expect((await request(app).get("/api/auth/me")).status).toBe(401);
  });
});

describe("files", () => {
  const token = async (email: string) =>
    (await request(app).post("/api/auth/register").send({ email, password: "supersecret1" })).body.token as string;

  it("uploads, lists, downloads and deletes; isolates users", async () => {
    const a = await token("a@example.com");
    const b = await token("b@example.com");
    const up = await request(app).post("/api/files").set("Authorization", `Bearer ${a}`)
      .attach("file", Buffer.from("hello"), "hi.txt");
    expect(up.status).toBe(201);
    const id = up.body.file.id;

    const list = await request(app).get("/api/files").set("Authorization", `Bearer ${a}`);
    expect(list.body.files).toHaveLength(1);
    const dl = await request(app).get(`/api/files/${id}/download`).set("Authorization", `Bearer ${a}`);
    expect(dl.text).toBe("hello");

    expect((await request(app).get(`/api/files/${id}/download`).set("Authorization", `Bearer ${b}`)).status).toBe(404);
    expect((await request(app).delete(`/api/files/${id}`).set("Authorization", `Bearer ${a}`)).status).toBe(204);
  });

  it("requires auth and enforces size limit", async () => {
    expect((await request(app).get("/api/files")).status).toBe(401);
    const t = await token("c@example.com");
    const big = await request(app).post("/api/files").set("Authorization", `Bearer ${t}`)
      .attach("file", Buffer.alloc(2 * 1024 * 1024), "big.bin");
    expect(big.status).toBe(413);
  });
});

it("health check", async () => {
  expect((await request(app).get("/health")).body).toEqual({ ok: true });
});
