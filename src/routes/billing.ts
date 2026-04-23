import { Router } from "express";
import { z } from "zod";
import type { Ctx } from "../ctx.js";
import { HttpError } from "../lib/errors.js";
import { PLANS, PLAN_RANK, getPlan, type PlanId } from "../lib/catalog.js";
import { DAY, createInvoice, logActivity, notify, settleSubscription, sqlTime, usageCounts } from "../lib/services.js";
import { requireAuth } from "../middleware/auth.js";

/**
 * Billing against a *simulated* provider: no money moves. Cards are tokenised client-side
 * (the server only ever receives brand/last4/expiry — never a card number or CVC), which is
 * the same shape you'd get from Stripe Elements. Swap the marked spots for real Stripe calls.
 */
export function billingRouter(ctx: Ctx) {
  const { db } = ctx;
  const r = Router();
  r.use(requireAuth(ctx));

  r.get("/", (req, res) => {
    const sub = settleSubscription(db, req.userId!);
    const plan = getPlan(sub.plan);
    res.json({
      subscription: { plan: plan.id, status: sub.status, current_period_end: sub.current_period_end, cancel_at_period_end: !!sub.cancel_at_period_end },
      plan, plans: PLANS, usage: usageCounts(db, req.userId!),
      payment_methods: db.prepare("SELECT id, brand, last4, exp_month, exp_year, is_default FROM payment_methods WHERE user_id = ? ORDER BY is_default DESC, id").all(req.userId!),
      provider: "simulated",
    });
  });

  r.post("/payment-methods", (req, res) => {
    const b = z.object({
      brand: z.enum(["visa", "mastercard", "amex", "discover", "other"]), last4: z.string().regex(/^\d{4}$/),
      exp_month: z.number().int().min(1).max(12), exp_year: z.number().int().min(new Date().getFullYear()).max(new Date().getFullYear() + 25),
    }).strict().parse(req.body); // .strict(): reject stray fields such as a full card number
    const count = (db.prepare("SELECT COUNT(*) c FROM payment_methods WHERE user_id = ?").get(req.userId!) as { c: number }).c;
    if (count >= 5) throw new HttpError(400, "Payment method limit reached (5)");
    const { lastInsertRowid } = db.prepare("INSERT INTO payment_methods (user_id, brand, last4, exp_month, exp_year, is_default) VALUES (?, ?, ?, ?, ?, ?)")
      .run(req.userId!, b.brand, b.last4, b.exp_month, b.exp_year, count === 0 ? 1 : 0);
    logActivity(db, req.userId!, "billing", `Added ${b.brand} •••• ${b.last4}`);
    res.status(201).json({ id: Number(lastInsertRowid) });
  });

  r.post("/payment-methods/:id/default", (req, res) => {
    const id = Number(req.params.id);
    if (!db.prepare("SELECT 1 FROM payment_methods WHERE id = ? AND user_id = ?").get(id, req.userId!)) throw new HttpError(404, "Payment method not found");
    db.prepare("UPDATE payment_methods SET is_default = (id = ?) WHERE user_id = ?").run(id, req.userId!);
    res.json({ ok: true });
  });

  r.delete("/payment-methods/:id", (req, res) => {
    const id = Number(req.params.id);
    const sub = settleSubscription(db, req.userId!);
    const count = (db.prepare("SELECT COUNT(*) c FROM payment_methods WHERE user_id = ?").get(req.userId!) as { c: number }).c;
    if (sub.plan !== "free" && !sub.cancel_at_period_end && count <= 1) throw new HttpError(409, "Cancel your subscription before removing your only payment method");
    const { changes } = db.prepare("DELETE FROM payment_methods WHERE id = ? AND user_id = ?").run(id, req.userId!);
    if (!changes) throw new HttpError(404, "Payment method not found");
    db.prepare("UPDATE payment_methods SET is_default = 1 WHERE user_id = ? AND id = (SELECT MIN(id) FROM payment_methods WHERE user_id = ?) AND NOT EXISTS (SELECT 1 FROM payment_methods WHERE user_id = ? AND is_default = 1)")
      .run(req.userId!, req.userId!, req.userId!);
    res.status(204).end();
  });

  r.get("/invoices", (req, res) => {
    const rows = db.prepare("SELECT id, description, amount_cents, status, created_at FROM invoices WHERE user_id = ? ORDER BY id DESC").all(req.userId!) as Array<{ id: number }>;
    res.json({ invoices: rows.map((i) => ({ ...i, number: `INV-${String(i.id).padStart(6, "0")}` })) });
  });

  r.post("/subscription", (req, res) => {
    const { plan: target } = z.object({ plan: z.enum(["free", "pro", "team"]) }).parse(req.body);
    const uid = req.userId!;
    const sub = settleSubscription(db, uid);
    const next = getPlan(target), cur = getPlan(sub.plan);
    if (next.id === cur.id && !sub.cancel_at_period_end) throw new HttpError(409, `You are already on the ${cur.name} plan`);

    const up = usageCounts(db, uid);
    if (PLAN_RANK[next.id as PlanId] < PLAN_RANK[cur.id as PlanId]) {
      const over: string[] = (["workspaces", "projects", "api_keys"] as const).filter((k) => up[k] > next.limits[k]);
      if (up.storage_bytes > next.limits.storage_mb * 1024 * 1024) over.push("storage");
      if (over.length) throw new HttpError(409, `Reduce your usage first — you exceed the ${next.name} limits for: ${over.join(", ")}`, "over_limit");
    }

    if (next.id === "free") {
      // Downgrade to Starter: keep the paid plan until the period ends (no refunds in this simulation).
      db.prepare("UPDATE subscriptions SET cancel_at_period_end = 1 WHERE user_id = ?").run(uid);
      logActivity(db, uid, "billing", `Scheduled downgrade to ${next.name}`);
    } else {
      if (!db.prepare("SELECT 1 FROM payment_methods WHERE user_id = ?").get(uid)) throw new HttpError(402, "Add a payment method first", "payment_method_required");
      // >>> Replace with stripe.subscriptions.update / checkout session in production <<<
      db.prepare("UPDATE subscriptions SET plan = ?, status = 'active', cancel_at_period_end = 0, current_period_end = ? WHERE user_id = ?")
        .run(next.id, sqlTime(new Date(Date.now() + 30 * DAY)), uid);
      createInvoice(db, uid, `${next.name} plan`, next.price_cents);
      logActivity(db, uid, "billing", `Changed plan to ${next.name}`);
      notify(ctx, uid, `You're on ${next.name}`, `Your plan was updated. Next renewal in 30 days.`);
    }
    res.json({ ok: true });
  });

  r.post("/subscription/cancel", (req, res) => {
    const sub = settleSubscription(db, req.userId!);
    if (sub.plan === "free") throw new HttpError(409, "You are on the free plan");
    db.prepare("UPDATE subscriptions SET cancel_at_period_end = 1 WHERE user_id = ?").run(req.userId!);
    logActivity(db, req.userId!, "billing", "Cancelled subscription (active until period end)");
    res.json({ ok: true });
  });

  r.post("/subscription/resume", (req, res) => {
    const sub = settleSubscription(db, req.userId!);
    if (!sub.cancel_at_period_end) throw new HttpError(409, "Subscription is not scheduled to cancel");
    db.prepare("UPDATE subscriptions SET cancel_at_period_end = 0 WHERE user_id = ?").run(req.userId!);
    logActivity(db, req.userId!, "billing", "Resumed subscription");
    res.json({ ok: true });
  });

  return r;
}
