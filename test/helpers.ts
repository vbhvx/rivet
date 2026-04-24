import request from "supertest";
import { createApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { openDb } from "../src/db.js";
import { createMailer } from "../src/lib/mailer.js";

export function makeApp(env: Record<string, string> = {}, fetchImpl?: typeof fetch) {
  const cfg = loadConfig({ NODE_ENV: "test", UPLOAD_DIR: "./uploads-test", AUTH_RATE_LIMIT: "1000", ...env });
  const mailer = createMailer(cfg);
  const db = openDb(":memory:");
  const app = createApp(db, cfg, { mailer, fetch: fetchImpl });
  return { app, db, mailer, cfg };
}
export type TestApp = ReturnType<typeof makeApp>;

export const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });
export const lastMail = (t: TestApp, to: string) => [...t.mailer.outbox].reverse().find((m) => m.to === to)!;
export const linkToken = (text: string) => /token=([a-f0-9]+)/.exec(text)![1]!;

/** Registers a user and (optionally) verifies their email. */
export async function signup(t: TestApp, email: string, verify = true, password = "supersecret1") {
  const res = await request(t.app).post("/api/auth/register").send({ email, password, name: "Test User" });
  if (verify) await request(t.app).post("/api/auth/verify-email").send({ token: linkToken(lastMail(t, email).text) });
  return { token: res.body.token as string, id: res.body.user.id as number, email, password };
}
