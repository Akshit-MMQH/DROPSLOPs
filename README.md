# DROPSLOP

Needs Node 22.18+, pnpm 11 and Docker.

```sh
pnpm dev
```

This installs dependencies if needed, creates `.env` from `.env.example`, starts the containers,
applies migrations, creates the storage bucket, starts every app and waits for all health checks.
Ctrl+C stops the apps. The containers keep running until `pnpm services:stop`; data is kept.

| Part | Address | |
| --- | --- | --- |
| `apps/web` | http://127.0.0.1:3000 | Next.js dashboard |
| `apps/api` | http://127.0.0.1:4000 | Fastify API |
| `apps/worker` | http://127.0.0.1:4001 | Builds deployments, one at a time |
| Postgres / Redis | 127.0.0.1:5432 / 6379 | |
| MinIO / console | 127.0.0.1:9000 / 9001 | |

Every app serves `GET /health`, which returns 503 if something it depends on is down.

- `pnpm health`: check all running apps
- `pnpm db:generate`: create a migration after editing `packages/db/src/schema.ts`
- `pnpm typecheck`
- `pnpm test`: needs the containers to be running, and uses its own database and bucket

## Deploying a site

```sh
curl http://127.0.0.1:4000/deployments -H "content-type: application/json" \
  -d '{"repoUrl": "https://github.com/owner/repo"}'
```

`branch` and `commitSha` (all 40 characters) are optional. Follow the build with
`GET /deployments/:id`, or open http://127.0.0.1:3000/deployments/:id to watch the log live. You can
also start a deployment from the home page.

The worker clones, installs and builds inside a new container for each deployment, then uploads the
result to `deployments/{id}/` in storage. npm, pnpm and yarn are supported, and so are plain HTML
repositories without a build script. The limits are at the end of `.env.example`.

Build code is untrusted. Its container has no privileges and can only reach public HTTPS addresses,
through `docker/builder/proxy.mjs`. After changing anything in `docker/builder`, run
`docker compose build build-proxy`.

### Build logs

The worker numbers the lines of each build 1, 2, 3 and so on, removes secrets, publishes each line to
a Redis stream and saves it to Postgres in batches. The number is also the SSE event id.

- `GET /deployments/:id/logs/stream`: Server-Sent Events. Continues after `Last-Event-ID` (or
  `?after=`), first from Postgres and then live from Redis. Events: `line`, `ping`, `end`.
- `GET /deployments/:id/logs?after=<seq>`: saved lines as JSON, 1000 at a time

A log holds at most 50,000 lines or 2 million characters, and a line at most 4,000 characters.

Run one worker per database: at startup, it marks every unfinished build as failed.

Shared code: `packages/config` (validated environment variables), `packages/db` (schema and
migrations), `packages/services` (Postgres, Redis and storage connections, health checks).
