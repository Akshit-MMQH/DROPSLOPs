Project: Launchpad, a mini Vercel. Users paste a GitHub URL, watch the build live, and get a working URL.

Stack: TypeScript (strict), pnpm monorepo, Next.js + Tailwind dashboard, Fastify API, BullMQ + Redis, Postgres + Drizzle, Docker for builds, S3-compatible storage (MinIO locally, Cloudflare R2 online).

Structure: apps/web, apps/api, apps/worker, apps/sites, packages/config, packages/db, packages/services

Rules:
- Deployments are immutable. Never overwrite one. A project points to its active deployment.
- Deployment states: queued, building, uploading, ready, failed, cancelled. Enforce valid transitions in one place.
- Treat every repo as hostile. Never run repo code outside a build container.
- Never build shell commands from user input. Pass arguments as arrays.
- Never give build containers the Docker socket or platform secrets.
- Only build what the current prompt asks for. Explain your plan before coding.
- Write tests for important logic, run them, and show me the results.
- Record major decisions and trade-offs in docs/decisions.md.
- Never return saved environment variables to the browser.
