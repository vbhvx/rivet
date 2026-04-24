import request from "supertest";
import { beforeAll, describe, expect, it } from "vitest";
import { bearer, makeApp, signup } from "./helpers.js";

const t = makeApp({ API_RATE_LIMIT_PER_MIN: "3" });
const app = t.app;
let jwt: string;
beforeAll(async () => { jwt = (await signup(t, "k@example.com")).token; });
const auth = () => bearer(jwt);

describe("api keys + reusable API", () => {
  it("creates a key, uses it, meters usage, rate limits, and revokes", async () => {
    expect((await request(app).get("/v1/whoami")).status).toBe(401);
    expect((await request(app).get("/v1/whoami").set("x-api-key", "rk_nope")).status).toBe(401);

    const created = await request(app).post("/api/keys").set(auth()).send({ name: "prod" });
    expect(created.status).toBe(201);
    const { key, id } = created.body;
    expect(key).toMatch(/^rk_/);

    const slug = await request(app).post("/v1/text/slugify").set("x-api-key", key).send({ text: "Héllo, Wörld!" });
    expect(slug.body.slug).toBe("hello-world");
    expect(slug.headers["x-ratelimit-remaining"]).toBe("2");
    expect((await request(app).post("/v1/text/stats").set("x-api-key", key).send({ text: "a b c" })).body.words).toBe(3);
    await request(app).get("/v1/whoami").set("x-api-key", key);
    expect((await request(app).get("/v1/whoami").set("x-api-key", key)).status).toBe(429);

    const list = await request(app).get("/api/keys").set(auth());
    expect(list.body.keys[0].requests).toBe(4);
    expect(JSON.stringify(list.body)).not.toContain(key);

    expect((await request(app).delete(`/api/keys/${id}`).set(auth())).status).toBe(204);
    expect((await request(app).get("/v1/whoami").set("x-api-key", key)).status).toBe(401);
  });

  it("requires login and a verified email to manage keys", async () => {
    expect((await request(app).post("/api/keys").send({ name: "x" })).status).toBe(401);
    const u = await signup(t, "unverified@example.com", false);
    const res = await request(app).post("/api/keys").set(bearer(u.token)).send({ name: "x" });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe("email_unverified");
  });

  it("enforces the plan's key limit", async () => {
    const u = await signup(t, "limit@example.com");
    for (const n of ["a", "b"]) expect((await request(app).post("/api/keys").set(bearer(u.token)).send({ name: n })).status).toBe(201);
    const third = await request(app).post("/api/keys").set(bearer(u.token)).send({ name: "c" });
    expect(third.status).toBe(402);
    expect(third.body.code).toBe("plan_limit");
  });
});
