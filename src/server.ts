import { createApp } from "./app.js";
import { loadConfig } from "./config.js";
import { openDb } from "./db.js";

const cfg = loadConfig();
const db = openDb(cfg.DATABASE_PATH);
const server = createApp(db, cfg).listen(cfg.PORT, () => console.log(`Listening on :${cfg.PORT}`));

for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, () => server.close(() => { db.close(); process.exit(0); }));
}
