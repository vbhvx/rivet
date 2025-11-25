import { Router } from "express";
import { z } from "zod";
import type { Ctx } from "../ctx.js";
import { HttpError } from "../lib/errors.js";
import { MODULES, PLAN_RANK, TEMPLATES, getPlan, type PlanId } from "../lib/catalog.js";
import { generateKit } from "../lib/generate.js";
import { assertWithinLimit, logActivity, num, planFor, recordDeployment, settleSubscription, usageCounts } from "../lib/services.js";
import { makeZip } from "../lib/zip.js";
import { requireAuth } from "../middleware/auth.js";

const moduleSlugs = MODULES.filter((m) => m.kind === "module").map((m) => m.slug);
const slugify = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 50) || "project";

interface ProjectRow { id: number; workspace_id: number; owner_id: number; name: string; template_slug: string | null; modules_json: string; status: string; created_at: string }
const view = (p: ProjectRow) => ({ id: p.id, workspace_id: p.workspace_id, name: p.name, template_slug: p.template_slug, modules: JSON.parse(p.modules_json) as string[], status: p.status, created_at: p.created_at });

export function workspaceRouter(ctx: Ctx) {
  const { db } = ctx;
  const r = Router();
  r.use(requireAuth(ctx));

  // ---- Workspaces ----------------------------------------------------------------
  const wsBody = z.object({
    name: z.string().trim().min(1).max(80), region: z.enum(["us-east", "us-west", "eu-west", "ap-south"]),
    environment: z.enum(["development", "staging", "production"]),
  });

  r.get("/workspaces", (req, res) => {
    res.json({ workspaces: db.prepare(`SELECT w.id, w.name, w.region, w.environment, w.created_at,
      (SELECT COUNT(*) FROM projects p WHERE p.workspace_id = w.id) AS projects FROM workspaces w WHERE w.owner_id = ? ORDER BY w.id`).all(req.userId!) });
  });

  r.post("/workspaces", (req, res) => {
    const b = wsBody.partial({ region: true, environment: true }).parse(req.body);
    assertWithinLimit(db, req.userId!, "workspaces");
    const { lastInsertRowid } = db.prepare("INSERT INTO workspaces (owner_id, name, region, environment) VALUES (?, ?, ?, ?)")
      .run(req.userId!, b.name, b.region ?? "us-east", b.environment ?? "production");
    logActivity(db, req.userId!, "workspace", `Created workspace "${b.name}"`);
    res.status(201).json({ id: Number(lastInsertRowid) });
  });

  r.patch("/workspaces/:id", (req, res) => {
    const b = wsBody.partial().parse(req.body);
    const { changes } = db.prepare("UPDATE workspaces SET name = COALESCE(?, name), region = COALESCE(?, region), environment = COALESCE(?, environment) WHERE id = ? AND owner_id = ?")
      .run(b.name ?? null, b.region ?? null, b.environment ?? null, Number(req.params.id), req.userId!);
    if (!changes) throw new HttpError(404, "Workspace not found");
    res.json({ ok: true });
  });

  r.delete("/workspaces/:id", (req, res) => {
    const ws = db.prepare("SELECT name FROM workspaces WHERE id = ? AND owner_id = ?").get(Number(req.params.id), req.userId!) as { name: string } | undefined;
    if (!ws) throw new HttpError(404, "Workspace not found");
    db.prepare("DELETE FROM workspaces WHERE id = ?").run(Number(req.params.id)); // cascades to projects
    logActivity(db, req.userId!, "workspace", `Deleted workspace "${ws.name}"`);
    res.status(204).end();
  });

  // ---- Projects ------------------------------------------------------------------
  const owned = (id: unknown, userId: number) => {
    const p = db.prepare("SELECT * FROM projects WHERE id = ? AND owner_id = ?").get(Number(id), userId) as ProjectRow | undefined;
    if (!p) throw new HttpError(404, "Project not found");
    return p;
  };
  const modulesField = z.array(z.string()).max(30).refine((m) => m.every((x) => moduleSlugs.includes(x)), "Unknown module");

  r.get("/projects", (req, res) => {
    const rows = db.prepare(`SELECT p.*, w.name AS workspace_name,
      (SELECT COUNT(*) FROM deployments d WHERE d.project_id = p.id) AS deployments,
      (SELECT MAX(created_at) FROM deployments d WHERE d.project_id = p.id) AS last_deployed_at
      FROM projects p JOIN workspaces w ON w.id = p.workspace_id WHERE p.owner_id = ? ORDER BY p.id DESC`).all(req.userId!) as unknown as Array<ProjectRow & { workspace_name: string; deployments: number; last_deployed_at: string | null }>;
    res.json({ projects: rows.map((p) => ({ ...view(p), workspace_name: p.workspace_name, deployments: p.deployments, last_deployed_at: p.last_deployed_at })) });
  });

  r.post("/projects", (req, res) => {
    const b = z.object({ workspace_id: z.number().int(), name: z.string().trim().min(1).max(80), template_slug: z.string().optional(), modules: modulesField.optional() }).parse(req.body);
    if (!db.prepare("SELECT 1 FROM workspaces WHERE id = ? AND owner_id = ?").get(b.workspace_id, req.userId!)) throw new HttpError(404, "Workspace not found");
    const tpl = b.template_slug ? TEMPLATES.find((t) => t.slug === b.template_slug) : undefined;
    if (b.template_slug && !tpl) throw new HttpError(400, "Unknown template");
    assertWithinLimit(db, req.userId!, "projects");
    const modules = b.modules ?? tpl?.modules ?? ["auth", "rest-api"];
    const { lastInsertRowid } = db.prepare("INSERT INTO projects (workspace_id, owner_id, name, template_slug, modules_json) VALUES (?, ?, ?, ?, ?)")
      .run(b.workspace_id, req.userId!, b.name, tpl?.slug ?? null, JSON.stringify([...new Set(modules)]));
    logActivity(db, req.userId!, "project", `Created project "${b.name}"`);
    res.status(201).json({ project: view(owned(lastInsertRowid, req.userId!)) });
  });

  r.get("/projects/:id", (req, res) => res.json({ project: view(owned(req.params.id, req.userId!)) }));

  r.patch("/projects/:id", (req, res) => {
    const b = z.object({ name: z.string().trim().min(1).max(80), modules: modulesField, status: z.enum(["active", "archived"]) }).partial().parse(req.body);
    const p = owned(req.params.id, req.userId!);
    if (b.status === "active" && p.status !== "active") assertWithinLimit(db, req.userId!, "projects");
    db.prepare("UPDATE projects SET name = ?, modules_json = ?, status = ? WHERE id = ?")
      .run(b.name ?? p.name, b.modules ? JSON.stringify([...new Set(b.modules)]) : p.modules_json, b.status ?? p.status, p.id);
    logActivity(db, req.userId!, "project", `Updated project "${b.name ?? p.name}"`);
    res.json({ project: view(owned(p.id, req.userId!)) });
  });

  r.delete("/projects/:id", (req, res) => {
    const p = owned(req.params.id, req.userId!);
    db.prepare("DELETE FROM projects WHERE id = ?").run(p.id);
    logActivity(db, req.userId!, "project", `Deleted project "${p.name}"`);
    res.status(204).end();
  });

  r.get("/projects/:id/generate", (req, res) => {
    const p = owned(req.params.id, req.userId!);
    const ws = db.prepare("SELECT region, environment FROM workspaces WHERE id = ?").get(p.workspace_id) as { region: string; environment: string };
    const slug = slugify(p.name);
    const zip = makeZip(generateKit({ name: p.name, slug, template: p.template_slug, modules: JSON.parse(p.modules_json), ...ws }));
    logActivity(db, req.userId!, "generate", `Generated starter kit for "${p.name}"`);
    res.set({ "Content-Type": "application/zip", "Content-Disposition": `attachment; filename="${slug}.zip"` }).send(zip);
  });

  // Deployments are reported by your CI (or by hand) — Rivet records and analyses them, it doesn't host.
  r.get("/projects/:id/deployments", (req, res) => {
    const p = owned(req.params.id, req.userId!);
    res.json({ deployments: db.prepare("SELECT id, environment, status, duration_ms, commit_sha, created_at FROM deployments WHERE project_id = ? ORDER BY id DESC LIMIT 50").all(p.id) });
  });

  r.post("/projects/:id/deployments", (req, res) => {
    res.status(201).json({ id: recordDeployment(ctx, req.userId!, Number(req.params.id), req.body) });
  });

  // ---- Products (starter kits and add-ons you can enable) ------------------------
  r.get("/products", (req, res) => {
    const plan = planFor(db, req.userId!);
    const installed = new Set((db.prepare("SELECT slug FROM user_products WHERE user_id = ?").all(req.userId!) as Array<{ slug: string }>).map((x) => x.slug));
    res.json({
      plan: plan.id,
      products: MODULES.filter((m) => m.kind === "addon").map((m) => ({ ...m, installed: installed.has(m.slug), locked: PLAN_RANK[plan.id] < PLAN_RANK[m.min_plan] })),
      templates: TEMPLATES.map((t) => ({ ...t, projects: num((db.prepare("SELECT COUNT(*) c FROM projects WHERE owner_id = ? AND template_slug = ?").get(req.userId!, t.slug) as { c: number }).c) })),
    });
  });

  r.post("/products/:slug/install", (req, res) => {
    const m = MODULES.find((x) => x.slug === req.params.slug && x.kind === "addon");
    if (!m) throw new HttpError(404, "Add-on not found");
    const plan = planFor(db, req.userId!);
    if (PLAN_RANK[plan.id] < PLAN_RANK[m.min_plan as PlanId]) throw new HttpError(402, `${m.name} requires the ${getPlan(m.min_plan).name} plan`, "plan_required");
    db.prepare("INSERT OR IGNORE INTO user_products (user_id, slug) VALUES (?, ?)").run(req.userId!, m.slug);
    logActivity(db, req.userId!, "product", `Enabled add-on "${m.name}"`);
    res.status(201).json({ ok: true });
  });

  r.delete("/products/:slug", (req, res) => {
    const { changes } = db.prepare("DELETE FROM user_products WHERE user_id = ? AND slug = ?").run(req.userId!, String(req.params.slug));
    if (!changes) throw new HttpError(404, "Add-on not installed");
    res.status(204).end();
  });

  // ---- Dashboard & analytics -----------------------------------------------------
  const one = (sql: string, ...args: Array<number | string>) => num((db.prepare(sql).get(...args) as { c: number }).c);

  r.get("/dashboard", (req, res) => {
    const uid = req.userId!;
    const plan = planFor(db, uid);
    res.json({
      plan: { id: plan.id, name: plan.name, limits: plan.limits }, usage: usageCounts(db, uid),
      requests_7d: one("SELECT COUNT(*) c FROM usage u JOIN api_keys k ON k.id = u.key_id WHERE k.user_id = ? AND u.created_at >= datetime('now', '-7 days')", uid),
      deployments_7d: one("SELECT COUNT(*) c FROM deployments d JOIN projects p ON p.id = d.project_id WHERE p.owner_id = ? AND d.created_at >= datetime('now', '-7 days')", uid),
      unread_notifications: one("SELECT COUNT(*) c FROM notifications WHERE user_id = ? AND read_at IS NULL", uid),
      open_threads: one("SELECT COUNT(*) c FROM threads WHERE user_id = ? AND status = 'open'", uid),
      recent_activity: db.prepare("SELECT id, type, message, created_at FROM activity WHERE user_id = ? ORDER BY id DESC LIMIT 8").all(uid),
    });
  });

  r.get("/analytics", (req, res) => {
    const uid = req.userId!;
    const days = Math.min(90, Math.max(1, Number(req.query.days) || 14));
    const since = `-${days - 1} days`;
    settleSubscription(db, uid);
    const requests = db.prepare(`SELECT date(u.created_at) day, COUNT(*) requests, SUM(u.status >= 400) errors, ROUND(AVG(u.duration_ms)) avg_ms
      FROM usage u JOIN api_keys k ON k.id = u.key_id WHERE k.user_id = ? AND u.created_at >= date('now', ?) GROUP BY day ORDER BY day`).all(uid, since);
    const top = db.prepare(`SELECT u.endpoint, COUNT(*) requests, SUM(u.status >= 400) errors, ROUND(AVG(u.duration_ms)) avg_ms
      FROM usage u JOIN api_keys k ON k.id = u.key_id WHERE k.user_id = ? AND u.created_at >= date('now', ?) GROUP BY u.endpoint ORDER BY requests DESC LIMIT 8`).all(uid, since);
    const recent = db.prepare(`SELECT u.endpoint, u.status, u.duration_ms, u.created_at, k.name AS key_name FROM usage u JOIN api_keys k ON k.id = u.key_id
      WHERE k.user_id = ? ORDER BY u.id DESC LIMIT 25`).all(uid);
    const deployDaily = db.prepare(`SELECT date(d.created_at) day, COUNT(*) total, SUM(d.status = 'success') success FROM deployments d JOIN projects p ON p.id = d.project_id
      WHERE p.owner_id = ? AND d.created_at >= date('now', ?) GROUP BY day ORDER BY day`).all(uid, since);
    const dep = db.prepare(`SELECT COUNT(*) total, COALESCE(SUM(d.status = 'success'), 0) success, ROUND(AVG(d.duration_ms)) avg_ms FROM deployments d JOIN projects p ON p.id = d.project_id
      WHERE p.owner_id = ? AND d.created_at >= date('now', ?)`).get(uid, since) as { total: number; success: number; avg_ms: number | null };
    const totals = db.prepare(`SELECT COUNT(*) requests, COALESCE(SUM(u.status >= 400), 0) errors, ROUND(AVG(u.duration_ms)) avg_ms FROM usage u JOIN api_keys k ON k.id = u.key_id
      WHERE k.user_id = ? AND u.created_at >= date('now', ?)`).get(uid, since);
    res.json({ days, api: { totals, daily: requests, top_endpoints: top, recent }, deployments: { ...dep, daily: deployDaily }, storage: { bytes: usageCounts(db, uid).storage_bytes } });
  });

  return r;
}
