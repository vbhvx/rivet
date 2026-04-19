import { z } from "zod";

const schema = z.object({
  NODE_ENV: z.string().default("development"),
  PORT: z.coerce.number().default(3000),
  JWT_SECRET: z.string().min(32, "JWT_SECRET must be at least 32 characters"),
  DATABASE_PATH: z.string().default("./data/app.db"),
  UPLOAD_DIR: z.string().default("./uploads"),
  API_RATE_LIMIT_PER_MIN: z.coerce.number().default(60),
  MAX_UPLOAD_MB: z.coerce.number().default(10),
  APP_URL: z.string().url().default("http://localhost:3000"),
  MAIL_FROM: z.string().default("Rivet <no-reply@localhost>"),
  /** Max POSTs per IP per 15 min on /api/auth/*. */
  AUTH_RATE_LIMIT: z.coerce.number().default(100),
  /** Set to 1 when behind a reverse proxy so req.ip is the real client IP. */
  TRUST_PROXY: z.coerce.number().default(0),
  GOOGLE_CLIENT_ID: z.string().optional(),
  GOOGLE_CLIENT_SECRET: z.string().optional(),
  GITHUB_CLIENT_ID: z.string().optional(),
  GITHUB_CLIENT_SECRET: z.string().optional(),
});

export type Config = z.infer<typeof schema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const e = { ...env };
  for (const k of Object.keys(e)) if (e[k] === "") delete e[k];
  if (!e.JWT_SECRET && e.NODE_ENV !== "production") {
    e.JWT_SECRET = "dev-only-secret-dev-only-secret-dev-only";
  }
  return schema.parse(e);
}
