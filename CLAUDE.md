Project: Launchpad, a mini Vercel. Users paste a GitHub URL, watch the build live, and get a working URL. They can also open a repo in a cloud development workspace.

Stack: TypeScript (strict), pnpm monorepo, Next.js + Tailwind dashboard, Fastify API, BullMQ + Redis, Postgres + Drizzle, Docker for builds, S3-compatible storage (MinIO locally, Cloudflare R2 online).

Structure: apps/web, apps/api, apps/worker, apps/workspace-manager, apps/workspace-gateway, apps/workspace-agent, apps/proxy, packages/db, packages/shared, packages/containers

Rules:
- Deployments are immutable. Never overwrite one. A project points to its active deployment.
- Deployment states: queued, building, uploading, ready, failed, cancelled. Enforce valid transitions in one place.
- Treat every repo as hostile. Never run repo code outside a build or workspace container.
- Never build shell commands from user input. Pass arguments as arrays.
- Never give build or workspace containers the Docker socket or platform secrets.
- Only build what the current prompt asks for. Explain your plan before coding.
- Write tests for important logic, run them, and show me the results.
- Record major decisions and trade-offs in docs/decisions.md.

Workspaces (reasons are in docs/decisions.md):
- One container per workspace. Workspace states: creating, running, sleeping, waking, failed, deleted. One function checks and makes every change of state.
- The database is changed first. The manager then makes Docker match, at startup and every 30 seconds.
- Killing the manager at any point must be safe. Every step can be repeated, and nothing relies on a clean shutdown.
- Builds and workspaces get their isolation from the same function in packages/containers: non-root, no capabilities, no new privileges, read-only system, limits for CPU, memory, processes, disk and time.
- No private network access. Each workspace has its own internal network, and its only way out is a proxy to public addresses on port 443. Two containers with repo code never share a network at the same time.
- Containers, networks and volumes are named and labelled after the workspace id. The manager only touches those with its own label.
- A container can be thrown away at any time. What has to survive is in the volume.
- Only deleting a workspace deletes its volume. Report and keep volumes that the database does not know.
- If Docker or the database does not answer, change nothing. No answer does not mean that there are no containers.
- Never put saved environment variables into a workspace or return them to the browser.