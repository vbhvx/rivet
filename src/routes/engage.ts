import { Router } from "express";
import { z } from "zod";
import type { Ctx } from "../ctx.js";
import { HttpError } from "../lib/errors.js";
import { ARTICLES } from "../lib/catalog.js";
import { logActivity, num } from "../lib/services.js";
import { requireAuth } from "../middleware/auth.js";

/** Notifications (with live SSE), inbox/support threads and the help centre. */
export function engageRouter(ctx: Ctx) {
  const { db } = ctx;
  const r = Router();
  r.use(requireAuth(ctx));

  // ---- Notifications ---------------------------------------------------------------
  r.get("/notifications", (req, res) => {
    const rows = db.prepare("SELECT id, title, body, read_at, created_at FROM notifications WHERE user_id = ? ORDER BY id DESC LIMIT 100").all(req.userId!);
    const unread = num((db.prepare("SELECT COUNT(*) c FROM notifications WHERE user_id = ? AND read_at IS NULL").get(req.userId!) as { c: number }).c);
    res.json({ notifications: rows, unread });
  });

  r.post("/notifications/read", (req, res) => {
    const { ids } = z.object({ ids: z.array(z.number().int()).max(200).optional() }).parse(req.body ?? {});
    if (ids?.length) {
      const q = db.prepare("UPDATE notifications SET read_at = CURRENT_TIMESTAMP WHERE user_id = ? AND id = ? AND read_at IS NULL");
      for (const id of ids) q.run(req.userId!, id);
    } else db.prepare("UPDATE notifications SET read_at = CURRENT_TIMESTAMP WHERE user_id = ? AND read_at IS NULL").run(req.userId!);
    res.json({ ok: true });
  });

  r.get("/notifications/stream", (req, res) => {
    res.set({ "Content-Type": "text/event-stream", "Cache-Control": "no-cache, no-transform", Connection: "keep-alive", "X-Accel-Buffering": "no" });
    res.flushHeaders();
    res.write("retry: 5000\n\n");
    const topic = `user:${req.userId}`;
    const onEvent = (n: unknown) => res.write(`event: notification\ndata: ${JSON.stringify(n)}\n\n`);
    ctx.bus.on(topic, onEvent);
    const beat = setInterval(() => res.write(": keep-alive\n\n"), 25_000);
    req.on("close", () => { clearInterval(beat); ctx.bus.off(topic, onEvent); });
  });

  // ---- Inbox / support threads -------------------------------------------------------
  const ownedThread = (id: unknown, userId: number) => {
    const t = db.prepare("SELECT * FROM threads WHERE id = ? AND user_id = ?").get(Number(id), userId) as
      { id: number; subject: string; kind: string; status: string; created_at: string; updated_at: string } | undefined;
    if (!t) throw new HttpError(404, "Conversation not found");
    return t;
  };

  r.get("/inbox/threads", (req, res) => {
    res.json({ threads: db.prepare(`SELECT t.id, t.subject, t.kind, t.status, t.updated_at,
      (SELECT body FROM messages m WHERE m.thread_id = t.id ORDER BY m.id DESC LIMIT 1) AS last_message,
      (SELECT COUNT(*) FROM messages m WHERE m.thread_id = t.id) AS messages
      FROM threads t WHERE t.user_id = ? ORDER BY t.updated_at DESC, t.id DESC`).all(req.userId!) });
  });

  r.post("/inbox/threads", (req, res) => {
    const b = z.object({ subject: z.string().trim().min(1).max(150), body: z.string().trim().min(1).max(5000), kind: z.enum(["support", "chat"]).default("support") }).parse(req.body);
    const { lastInsertRowid } = db.prepare("INSERT INTO threads (user_id, subject, kind) VALUES (?, ?, ?)").run(req.userId!, b.subject, b.kind);
    const id = Number(lastInsertRowid);
    const add = db.prepare("INSERT INTO messages (thread_id, sender, body) VALUES (?, ?, ?)");
    add.run(id, "user", b.body);
    // No human agents are wired in by default: be honest about it. Replace with your helpdesk integration.
    add.run(id, "system", b.kind === "chat"
      ? "No support agents are online right now. Your message is saved and we'll reply here and by email."
      : "Thanks — we've received your ticket and will reply in this thread.");
    logActivity(db, req.userId!, "support", `Opened ${b.kind === "chat" ? "chat" : "ticket"} "${b.subject}"`);
    res.status(201).json({ id });
  });

  r.get("/inbox/threads/:id/messages", (req, res) => {
    const t = ownedThread(req.params.id, req.userId!);
    res.json({ thread: t, messages: db.prepare("SELECT id, sender, body, created_at FROM messages WHERE thread_id = ? ORDER BY id").all(t.id) });
  });

  r.post("/inbox/threads/:id/messages", (req, res) => {
    const { body } = z.object({ body: z.string().trim().min(1).max(5000) }).parse(req.body);
    const t = ownedThread(req.params.id, req.userId!);
    if (t.status === "closed") throw new HttpError(409, "This conversation is closed. Start a new one.");
    db.prepare("INSERT INTO messages (thread_id, sender, body) VALUES (?, 'user', ?)").run(t.id, body);
    db.prepare("UPDATE threads SET updated_at = CURRENT_TIMESTAMP WHERE id = ?").run(t.id);
    res.status(201).json({ ok: true });
  });

  r.patch("/inbox/threads/:id", (req, res) => {
    const { status } = z.object({ status: z.enum(["open", "closed"]) }).parse(req.body);
    const t = ownedThread(req.params.id, req.userId!);
    db.prepare("UPDATE threads SET status = ? WHERE id = ?").run(status, t.id);
    res.json({ ok: true });
  });

  // ---- Help centre ----------------------------------------------------------------------
  r.get("/support/articles", (req, res) => {
    const q = String(req.query.q ?? "").toLowerCase().trim();
    const list = ARTICLES.filter((a) => !q || `${a.slug} ${a.title} ${a.body} ${a.category}`.toLowerCase().includes(q));
    res.json({ articles: list });
  });

  return r;
}
