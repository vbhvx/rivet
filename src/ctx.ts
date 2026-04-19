import type { EventEmitter } from "node:events";
import type { Config } from "./config.js";
import type { DB } from "./db.js";
import type { Mailer } from "./lib/mailer.js";

/** Everything a router needs. Injected so tests can stub mail, the clock-free pieces and outbound fetch. */
export interface Ctx {
  db: DB;
  cfg: Config;
  mailer: Mailer;
  bus: EventEmitter;
  fetch: typeof fetch;
}
