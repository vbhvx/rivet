export type PlanId = "free" | "pro" | "team";
export const PLAN_RANK: Record<PlanId, number> = { free: 0, pro: 1, team: 2 };

export interface Plan {
  id: PlanId; name: string; price_cents: number; interval: "month";
  tagline: string; features: string[];
  limits: { workspaces: number; projects: number; api_keys: number; storage_mb: number };
}

export const PLANS: Plan[] = [
  { id: "free", name: "Starter", price_cents: 0, interval: "month", tagline: "For side projects and evaluation",
    features: ["1 workspace, 2 projects", "All core modules", "2 API keys", "100 MB file storage", "Community support"],
    limits: { workspaces: 1, projects: 2, api_keys: 2, storage_mb: 100 } },
  { id: "pro", name: "Pro", price_cents: 2900, interval: "month", tagline: "For shipping products",
    features: ["3 workspaces, 20 projects", "All modules and add-ons", "10 API keys", "5 GB file storage", "Email support"],
    limits: { workspaces: 3, projects: 20, api_keys: 10, storage_mb: 5120 } },
  { id: "team", name: "Team", price_cents: 9900, interval: "month", tagline: "For teams running several products",
    features: ["10 workspaces, 100 projects", "Everything in Pro", "50 API keys", "50 GB file storage", "Priority support"],
    limits: { workspaces: 10, projects: 100, api_keys: 50, storage_mb: 51200 } },
];
export const getPlan = (id: string): Plan => PLANS.find((p) => p.id === id) ?? PLANS[0]!;

export interface CatalogModule {
  slug: string; name: string; description: string; category: string;
  kind: "module" | "addon"; min_plan: PlanId;
}

export const MODULES: CatalogModule[] = [
  { slug: "auth", name: "Email/password auth", description: "Registration, login, email verification, password reset, revocable sessions.", category: "Authentication", kind: "module", min_plan: "free" },
  { slug: "oauth", name: "OAuth sign-in", description: "Google and GitHub single sign-on with verified-email account linking.", category: "Authentication", kind: "module", min_plan: "free" },
  { slug: "mfa", name: "OTP & 2FA", description: "Authenticator-app (TOTP) and email one-time passcodes with recovery codes.", category: "Authentication", kind: "module", min_plan: "free" },
  { slug: "rest-api", name: "REST API scaffold", description: "Express + zod validation, typed errors, health checks.", category: "API", kind: "module", min_plan: "free" },
  { slug: "api-keys", name: "API keys & metering", description: "Hashed keys, per-key rate limits and usage analytics for a public API.", category: "API", kind: "module", min_plan: "free" },
  { slug: "file-uploads", name: "File uploads", description: "Per-user uploads with size limits and ownership checks.", category: "Storage", kind: "module", min_plan: "free" },
  { slug: "testing", name: "Automated tests", description: "Vitest + supertest suites covering auth, API and uploads.", category: "Quality", kind: "module", min_plan: "free" },
  { slug: "ci-cd", name: "CI pipeline", description: "GitHub Actions: typecheck, test, build and Docker build.", category: "Deployment", kind: "module", min_plan: "free" },
  { slug: "docker", name: "Docker deployment", description: "Multi-stage Dockerfile and compose file with a persistent data volume.", category: "Deployment", kind: "module", min_plan: "free" },
  { slug: "notifications", name: "Realtime notifications", description: "In-app notification feed with live server-sent events.", category: "Engagement", kind: "module", min_plan: "free" },
  { slug: "billing", name: "Billing & subscriptions", description: "Plans, payment methods, invoices and plan-limit enforcement behind a provider interface.", category: "Monetization", kind: "module", min_plan: "free" },
  { slug: "postgres", name: "Postgres adapter", description: "Swap SQLite for Postgres when you scale beyond one instance.", category: "Data", kind: "addon", min_plan: "pro" },
  { slug: "s3-storage", name: "S3 storage adapter", description: "Store uploads in S3-compatible object storage.", category: "Storage", kind: "addon", min_plan: "pro" },
  { slug: "stripe", name: "Stripe billing adapter", description: "Replace the simulated billing provider with Stripe Checkout and webhooks.", category: "Monetization", kind: "addon", min_plan: "pro" },
  { slug: "observability", name: "Observability pack", description: "Structured logging, request IDs and error reporting hooks.", category: "Operations", kind: "addon", min_plan: "pro" },
  { slug: "teams", name: "Team & roles", description: "Organizations, member invites and role-based access control.", category: "Collaboration", kind: "addon", min_plan: "team" },
];

export interface Template { slug: string; name: string; description: string; tags: string[]; modules: string[] }
export const TEMPLATES: Template[] = [
  { slug: "saas-core", name: "SaaS Core", description: "Auth, REST API, uploads, tests and Docker — the minimal production base.",
    tags: ["auth", "api", "uploads"], modules: ["auth", "rest-api", "file-uploads", "testing", "ci-cd", "docker"] },
  { slug: "api-platform", name: "API Platform", description: "Sell or expose an API: keys, rate limits, metering and a usage dashboard.",
    tags: ["api", "metering"], modules: ["auth", "rest-api", "api-keys", "testing", "ci-cd", "docker"] },
  { slug: "b2b-dashboard", name: "B2B Dashboard", description: "Everything for a subscription product: SSO, 2FA, billing, notifications.",
    tags: ["billing", "sso", "2fa"], modules: ["auth", "oauth", "mfa", "rest-api", "file-uploads", "notifications", "billing", "testing", "ci-cd", "docker"] },
  { slug: "internal-tool", name: "Internal Tool", description: "Lean authenticated admin app with uploads and a CI pipeline.",
    tags: ["internal", "admin"], modules: ["auth", "rest-api", "file-uploads", "testing", "ci-cd"] },
];

export const STACKS = ["Node.js / Express", "Next.js", "React", "Vue", "Python / FastAPI", "Go", "Postgres", "SQLite", "Docker", "Kubernetes"];

export interface Article { slug: string; title: string; category: string; body: string }
export const ARTICLES: Article[] = [
  { slug: "getting-started", title: "Getting started with Rivet", category: "Basics", body: "Create a workspace, add a project from a template, then use Generate to download the project scaffold. Follow the README inside the zip to install and run it." },
  { slug: "verify-email", title: "Verifying your email address", category: "Account", body: "After signing up we email a verification link that expires in 24 hours. Use Resend verification from the banner or Security settings if it didn't arrive. Email verification is required to create API keys." },
  { slug: "enable-2fa", title: "Enabling two-factor authentication", category: "Security", body: "Open Security settings and choose Authenticator app or Email code. For authenticator apps scan the setup key and enter a code to confirm. Save the recovery codes shown once — each works a single time." },
  { slug: "api-keys", title: "Creating and using API keys", category: "API", body: "Create a key in Security > API keys. Send it as the x-api-key header to /v1 endpoints. The full key is shown once. Each key is rate limited and every call is metered in Analytics." },
  { slug: "reset-password", title: "Resetting a forgotten password", category: "Account", body: "Choose Forgot password on the login page. We email a one-hour reset link. Resetting signs out every active session." },
  { slug: "change-plan", title: "Changing or cancelling your plan", category: "Billing", body: "Add a payment method in Billing, then pick a plan. Upgrades apply immediately. Downgrades apply immediately if your usage fits the lower plan's limits. Cancelling keeps your paid plan until the period ends." },
  { slug: "deactivate-vs-delete", title: "Deactivate vs delete your account", category: "Account", body: "Deactivation suspends sign-in and API keys but keeps all data; log in again to reactivate. Deletion permanently removes your account, projects, files and keys and cannot be undone." },
  { slug: "deploy-docker", title: "Deploying with Docker", category: "Deployment", body: "Set JWT_SECRET and APP_URL, run docker compose up -d --build and mount a persistent volume at /data. Report deployments to Rivet with POST /api/projects/:id/deployments from CI to see deployment analytics." },
];
