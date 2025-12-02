<!-- senior-loop -->
# Rivet
Reusable backend foundation: email/password auth (JWT), REST API, per-user file uploads, tests, and Docker deployment + CI.

## Stack
Express, TypeScript, Zod, Vitest

## Run locally
```bash
npm install
cp -n .env.example .env   # then fill it in
npm run dev
```

## Check your work
```bash
npm test
npm run typecheck
```

## Layout
- `src/`: lib, middleware, routes
- `test/`

## Rules
- Before writing code, explain your plan in plain English and wait for my OK.
- Make small changes: one slice a user can do end to end, readable in about two minutes.
- Never delete or rewrite files I did not mention.
- No new libraries, and no changes to stored data shapes, without asking.
- If the same bug survives two fixes, stop and tell me what you learned so I can restart clean.
- In your summary, point me to every changed line that touches money, deletes or reshapes data, controls access, or sends data outside the app.

## Done means
Tests pass, and I have run it and seen the output myself.
