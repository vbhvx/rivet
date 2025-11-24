import type { RequestHandler } from "express";
import { HttpError } from "./errors.js";

/** Fixed-window in-memory limiter. Single-instance only; use Redis when you scale out. */
export function createLimiter(max: number, windowMs: number) {
  const hits = new Map<string, { start: number; count: number }>();
  return {
    /** Returns true if the call is allowed (and counts it). */
    hit(key: string): boolean {
      const now = Date.now();
      if (hits.size > 10_000) for (const [k, v] of hits) if (now - v.start >= windowMs) hits.delete(k);
      let w = hits.get(key);
      if (!w || now - w.start >= windowMs) hits.set(key, (w = { start: now, count: 0 }));
      return ++w.count <= max;
    },
    reset(key: string) { hits.delete(key); },
  };
}

export const rateLimit = (max: number, windowMs: number, scope = ""): RequestHandler => {
  const l = createLimiter(max, windowMs);
  return (req, _res, next) => next(l.hit(scope + (req.ip ?? "?")) ? undefined : new HttpError(429, "Too many requests, try again later"));
};
