# DROPSLOP

A small, self-hosted deployment platform for static sites. Paste the address of a public GitHub
repository, watch it build, and get a live site. Every build runs in its own locked-down container. So does every
[development workspace](#development-workspaces), a copy of a repository that keeps your changes.

- [Run it](#run-it) on your computer in a few minutes
- [Going public](#going-public) with GitHub sign-in and a Cloudflare Tunnel
- [Architecture](#architecture), [benchmarks](#benchmarks), [known limitations](#known-limitations)
- [SECURITY.md](SECURITY.md): what was attacked, what was fixed, and which risks remain

## Run it

You need:

| | Version | |
| --- | --- | --- |
| [Node.js](https://nodejs.org) | 22.18 or newer | |
| [pnpm](https://pnpm.io/installation) | 11 | `npm install --global pnpm@11` |
| [Docker](https://docs.docker.com/get-started/get-docker/) | 28 or newer, with Compose | Docker Desktop on Windows and macOS. Must be running. |
| [Git](https://git-scm.com) | any | |

On Linux, your user must be able to run `docker` without `sudo`
([how](https://docs.docker.com/engine/install/linux-postinstall/)). Plan for 8 GB of memory and 10 GB of disk.

```sh
git clone https://github.com/Akshit-MMQH/DROPSLOPs.git
cd DROPSLOPs
pnpm install
pnpm dev
```

The first start takes a few minutes, because it downloads and builds container images. It creates `.env`
with random passwords, starts the containers, sets up the database and storage, starts every app and waits
until all of them are healthy. A line that says `pull access denied for dropslop-builder` is harmless: that image is
built on your machine. When it prints `Everything is running`:

1. Open <http://127.0.0.1:3000/new>.
2. Enter a repository, for example `https://github.com/safdarjamal/vite-template-react`, and press Deploy.
3. Follow the build. When it is done, the site is shown next to the log, at `http://<name>.localhost:4002`.
   The first build downloads all packages, which can take a few minutes on a slow connection. Later ones use the cache.

Ctrl+C stops the apps. The containers keep running until `pnpm services:stop`. Data is kept. Development workspaces that are
awake also keep running, for up to 12 hours, so stop them first if you want their memory back.

Nobody has to sign in, because everything only listens on this computer.

### If something is in the way

- **A port is taken.** The apps use 3000 and 4000 to 4004, the containers 4005, 5432, 6379, 9000 and 9001.
  Change the port in `.env`. The addresses further down in that file (`API_URL`, `DATABASE_URL`, `REDIS_URL`,
  `S3_ENDPOINT`) contain the ports too.
- **`<name>.localhost` does not open.** Chrome, Edge and Firefox resolve it by themselves. Other programs may not.
- **Something else.** `pnpm health` shows which part is down, and `docker compose logs` what the containers say.

## Architecture

```mermaid
flowchart LR
  visitor([Visitor]) -->|"*.your-sites.example"| cf
  user([You]) -->|dash.example.com| cf
  cf[Cloudflare<br/>HTTPS, DDoS protection] <-->|"tunnel, no open ports"| cloudflared

  subgraph machine [Your machine: everything listens on 127.0.0.1 only]
    cloudflared --> web["web :3000<br/>dashboard, session cookie"]
    cloudflared --> sites["sites :4002<br/>serves deployed files"]
    cloudflared --> gateway["workspace gateway :4004<br/>connects browsers to terminals"]
    gateway -->|session token| api
    web -->|session token| api["api :4000<br/>sign-in, ownership, quotas"]
    api -->|new builds| redis[(Redis<br/>queue, live logs)]
    api --> pg[(Postgres<br/>projects, logs,<br/>encrypted variables)]
    redis --> manager["workspace manager :4003<br/>starts and stops workspaces"]
    manager --> pg
    redis --> worker["worker :4001<br/>one build at a time"]
    worker --> pg
    worker -->|checked files, cache| s3[(MinIO<br/>site files, caches)]
    sites --> s3
    sites --> pg

    subgraph isolated [Docker network without a way out]
      build["build container<br/>untrusted code"]
      proxy[build proxy]
    end
    worker -->|docker exec| build
    build --> proxy

    subgraph own [One Docker network for each workspace]
      workspace["workspace with its agent<br/>untrusted code, own volume"]
      workspaceproxy["workspace proxy<br/>and relay :4005"]
    end
    manager -->|docker| workspace
    gateway -->|token| workspaceproxy
    workspaceproxy <--> workspace
  end

  api -->|branches, sign-in| github[(GitHub)]
  proxy -->|"public addresses, port 443 only"| internet[(GitHub, npm)]
  workspaceproxy --> internet
```

A deployment goes through five stages. If any of them fails, the current site stays online.

1. **Clone** the exact commit inside a new container: no root, no capabilities, read-only system, and limits for
   CPU, memory, processes, disk and time.
2. **Install** with npm, pnpm or yarn. Downloaded packages come from the project's own cache if there is one.
3. **Build** with the `build` script. Repositories without one are published as they are.
4. **Upload.** The worker reads the output as an untrusted archive and refuses symlinks, paths that leave
   the folder and anything over the size limits.
5. **Live.** The worker loads the new site like a visitor would, and only then switches the project's address to it.

| Folder | |
| --- | --- |
| `apps/web` | Next.js dashboard. Holds no secrets apart from its visitors' session cookies. |
| `apps/api` | Fastify API. Decides who may see and do what. It can encrypt variables, but nothing returns them. |
| `apps/worker` | Builds deployments, and cleans up storage every hour |
| `apps/sites` | Serves deployed sites |
| `apps/workspace-manager` | Starts, stops and deletes the containers of development workspaces |
| `apps/workspace-gateway` | Connects browsers to workspaces, after asking the API who may. No access to the database or to Docker. |
| `apps/workspace-agent` | Runs inside each workspace, and does its files and terminals. Not trusted. |
| `packages/config` | Settings, and the checks that a public setup has to pass |
| `packages/db`, `packages/services` | Database schema, and what the apps share |
| `packages/shared` | The messages between browser and workspace, and their checks |
| `packages/containers` | How containers with untrusted code are locked down. Used for builds and workspaces. |
| `docker/builder` | Image for builds, workspaces, their proxies and the relay |
| `docs/decisions.md` | Why some things are the way they are |
| `scripts` | Start, backup, restore, tunnel |

## Development workspaces

A workspace is a container with a clone of one of your projects, for working on it in the browser. The dashboard has no button to
create one yet, so ask the API:

```sh
curl http://127.0.0.1:4000/workspaces -H "content-type: application/json" -d '{"project": "<slug>"}'
```

Then open `http://127.0.0.1:3000/workspaces/<id>` with the `id` from the answer. The page shows up to 8 terminals. They belong to
the workspace and not to the page: reload it, close it or lose the connection during an installation, and the installation goes on.
When you come back, you see the same terminal with its latest 512 KB of output. Ctrl+F6 moves the keyboard out of the terminal.

There is no file browser or editor yet, only the connection for one: list, read, write, rename, delete and watch, in
[packages/shared](packages/shared/src/messages.ts).

| State | |
| --- | --- |
| `creating` | The repository is being cloned |
| `running` | |
| `sleeping` | There is no container. The files are kept. |
| `waking` | It gets a new container with the same files |
| `failed` | With a reason. Can be woken to try again. |
| `deleted` | The files are gone too |

Everything in `/workspace` survives: the repository in `repo`, with changes you have not committed, and the home directory in
`home`. Running programs and `/tmp` do not. Workspaces are locked down like builds, and cannot reach each other. They do not get
the project's environment variables, and cannot push to GitHub.

## Benchmarks

Whole deployments of two public repositories without and with the dependency cache, 10 runs each, taking
turns. Measured on 30 December 2026 on a laptop (Windows 11, Docker Desktop, 12 threads) over Wi-Fi, with
2 CPUs and 3 GB of memory for each build.

| Repository | | Cold | Cached | Less time |
| --- | --- | --- | --- | --- |
| [vite-react-flow-template](https://github.com/xyflow/vite-react-flow-template) (pnpm) | median | 27.9s | 11.9s | 58% |
| | p95 | 70.2s | 17.9s | 75% |
| [vite-template-react](https://github.com/safdarjamal/vite-template-react) (npm) | median | 13.2s | 7.0s | 47% |
| | p95 | 26.7s | 7.9s | 70% |

With 10 runs, the p95 mostly depends on the slowest one or two. Those were slow downloads, which the cache
avoids, so expect other numbers on another connection. Every measurement is in [benchmarks/](benchmarks).
Repeat it with `pnpm benchmark`, or for another repository with `pnpm benchmark --repo <address> --runs 5`.

## Going public

This lets people on your list sign in with GitHub, and puts deployed sites on the internet. No port is opened:
`cloudflared` connects from your machine to Cloudflare.

You need a machine that stays on, a Cloudflare account, and **two domains** in that account. The dashboard and
the sites may not share a domain, because deployed code could then interfere with the dashboard's cookies.
DROPSLOP refuses to start if they do. This guide uses `dash.example.com` and `*.example.net`.

**1. Create a GitHub OAuth app** at <https://github.com/settings/developers>, with the homepage
`https://dash.example.com` and the callback URL `https://dash.example.com/login/callback`. Generate a client secret.

**2. Create the tunnel.** [Install cloudflared](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/), then:

```sh
cloudflared tunnel login             # choose example.com, the domain of the dashboard
cloudflared tunnel create dropslop   # prints the ID of the tunnel
cloudflared tunnel route dns dropslop dash.example.com
```

`route dns` only works for the domain you chose. For the sites, add a DNS record by hand: in the Cloudflare
dashboard, open `example.net`, then DNS, and create

| Type | Name | Target | Proxy status |
| --- | --- | --- | --- |
| CNAME | `*` | `<tunnel ID>.cfargotunnel.com` | Proxied |

Cloudflare's free certificate covers one level of names. `SITES_URL=https://example.net` therefore works, and
`https://sites.example.net` would need a paid certificate for `*.sites.example.net`.

**3. Fill in `.env`.** If you do not have one yet, `pnpm dev` creates it.

```sh
DASHBOARD_URL=https://dash.example.com
SITES_URL=https://example.net
GITHUB_CLIENT_ID=...
GITHUB_CLIENT_SECRET=...
ALLOWED_GITHUB_USERS=your-name, a-friend
TUNNEL_ID=...
```

**4. Start both**, each in its own terminal:

```sh
pnpm start
pnpm tunnel
```

`pnpm start` builds the dashboard, starts every app, restarts any that stops, and makes a backup every day. It
refuses to start if something would be unsafe, and says what. `pnpm tunnel` writes `cloudflared.yml` and connects.

People who are not on the list can sign in to GitHub but not to DROPSLOP. Removing a name and restarting ends that
person's sessions. A name on the list belongs to the first account that uses it. `id:` and the number from
`https://api.github.com/users/<name>` allows an account whatever its name is.

**Projects from before** belong to the local user, and nobody who signs in sees them. Sign in once, then move them:

```sh
docker compose exec postgres psql -U dropslop -c "update projects set owner_id = (select id from users where github_login = 'your-name') where owner_id = (select id from users where email = 'local@dropslop.invalid')"
```

### Keep it running on Linux

Save this as `/etc/systemd/system/dropslop.service`, with your own user and folder. `which node` shows the path of Node.

```ini
[Unit]
After=docker.service network-online.target
Requires=docker.service

[Service]
User=dropslop
WorkingDirectory=/home/dropslop/DROPSLOPs
ExecStart=/usr/bin/node scripts/start.ts
Restart=on-failure
KillMode=mixed
TimeoutStopSec=60

[Install]
WantedBy=multi-user.target
```

Make a second one for `scripts/tunnel.ts` with `After=dropslop.service`. Then run
`sudo systemctl enable --now dropslop dropslop-tunnel`.

## Limits

All of them are settings in `.env`, which [.env.example](.env.example) explains. Restart after a change.

| | Default |
| --- | --- |
| Each build | 10 minutes, 2 CPUs, 3 GB memory, 1.5 GB disk, 100 MB output |
| Each workspace | 2 CPUs, 2 GB memory, 5 GB disk. Falls asleep after 12 hours. |
| All workspaces | 2 awake at once |
| Each user, at once | 3 builds waiting or running, 20 projects, 2 GB storage, 3 workspaces |
| Each user, in 24 hours | 50 builds, 120 build minutes |
| Kept for each project | The live site, the newest 10 successful deployments, 3 dependency caches |
| Logs and unused caches | Deleted after 30 days, except the log of the live site |

There are also fixed limits. Each user: 10 deployments and 600 requests a minute, 10 open logs. Each visitor: 300
requests a minute to the dashboard, 1200 to sites, 50 at once, and 60 attempts to connect to a workspace. Each workspace: 8
terminals, 10 open pages.

## Backups

`pnpm start` makes one a day and keeps the newest 7. `pnpm backup` makes one now. Each is a folder in `backups/` with
the database and the files of all sites, but not the dependency caches, which fill themselves again.

**The files of development workspaces are not in the backups.** They are in Docker volumes named `dropslop-workspace-<id>`, which
`docker volume prune --all` deletes while a workspace is asleep.

**Also copy `.env` somewhere safe.** Backups do not contain `ENCRYPTION_KEY`, and without it saved environment
variables cannot be read. And set `BACKUP_DIR` to another disk, or copy the folder elsewhere: a backup on the same
disk does not survive the disk.

To restore one, stop DROPSLOP, then:

```sh
pnpm restore backups/2026-12-30T180000Z
```

On a new machine, first follow [Run it](#run-it) up to `pnpm install` and put your old `.env` in the folder. A restore checks
the backup first, and keeps the database from before under another name, which it prints. The files of sites that were
deployed after the backup are deleted soon after the next start, so make a new backup first if you may want them back.

### Changing passwords

A new `.env` gets random passwords. One from an earlier version may still have the old defaults, which a public setup
refuses. For Postgres, set the new password in the running database, then in `.env` in both `POSTGRES_PASSWORD` and
`DATABASE_URL`:

```sh
docker compose exec postgres psql -U dropslop -c "alter user dropslop password 'a-long-random-password'"
```

For Redis (`REDIS_PASSWORD`, `REDIS_URL`) and storage (`S3_SECRET_KEY`), changing `.env` is enough. Do not change
`ENCRYPTION_KEY`, unless you want to enter all variables again.

## Known limitations

- **Static sites only.** No server code, functions or databases. Only public GitHub repositories, npm, pnpm and yarn.
- **No automatic deployments.** Press "Deploy latest commit" after a push. There are no webhooks yet.
- **One build at a time**, for everyone together. Others wait in the queue. This also keeps builds apart from each other.
- **One machine.** If it is off, the dashboard and all sites are too.
- **The disk limit of workspaces is not exact.** It is checked every 30 seconds, so one can exceed it by about 2 GB for a moment.
- **Builds and workspaces share the kernel of your machine.** A flaw in the Linux kernel could let their code out of its container.
  Only allow people you trust, or set `BUILD_RUNTIME=runsc` after installing [gVisor](https://gvisor.dev/docs/user_guide/install/),
  which was not tested here.
- **Deployed sites are public**, including older deployments, for anyone who knows the address. So is anything the build
  writes to its output, such as every `VITE_` variable that the code uses.
- **Deployed sites share one domain** and can set cookies that other sites on it receive. If people who do not trust each
  other use it, add your sites domain to the [Public Suffix List](https://publicsuffix.org).
- **No custom domains** for single projects.
- **Slow downloads slow down builds.** If the connection stalls, a first install can take minutes. The proxy ends dead
  connections after a minute, and the package manager then tries again.

More about security is in [SECURITY.md](SECURITY.md#remaining-risks).

## Development

| | |
| --- | --- |
| `pnpm dev` | Start everything, and reload on changes |
| `pnpm test` | All tests. Needs the containers, and uses databases and buckets of its own. |
| `pnpm typecheck` | |
| `pnpm health` | Check all running apps |
| `pnpm db:generate` | Create a migration after editing `packages/db/src/schema.ts` |

After changing `docker/builder`, `apps/workspace-agent` or `packages/shared`, raise the number of the image in
`docker-compose.yml` and `packages/containers`, so that every installation builds it again. Run only one worker and one
workspace manager for each database: at startup, they clean up after the one before.

The API can be used directly from the same machine. When sign-in is on, it needs a session token:

```sh
curl http://127.0.0.1:4000/deployments -H "content-type: application/json" \
  -d '{"repoUrl": "https://github.com/owner/repo"}'
```

| | |
| --- | --- |
| `POST /deployments` | `repoUrl`, and optionally `branch` and `commitSha` (all 40 characters) |
| `GET /projects`, `GET /projects/:slug`, `DELETE /projects/:slug` | |
| `GET /deployments/:id` | |
| `GET /deployments/:id/logs?after=<number>` | Saved lines as JSON, 1000 at a time |
| `GET /deployments/:id/logs/stream` | Server-Sent Events: `line`, `status`, `ping`, `end`. Continues after `Last-Event-ID`. |
| `PUT`, `DELETE /projects/:slug/variables/:name` | There is no way to read a value. |
| `GET /usage` | What you have used of your limits |
| `GET /workspaces`, `GET /workspaces/:id` | Yours, without deleted ones |
| `POST /workspaces` | `project` (its slug), and optionally `branch` |
| `POST /workspaces/:id/stop`, `POST /workspaces/:id/wake` | |
| `DELETE /workspaces/:id` | Deletes its files too |

**Logs.** The worker numbers the lines of each build, removes secrets, publishes them to Redis and saves them to Postgres in
batches. The number is also the event id, so a reader that reconnects continues exactly where it stopped. A log holds at
most 50,000 lines or 2 million characters.

**Dependency cache.** It holds the downloaded packages, not `node_modules`, so every install still checks packages against
the lockfile. The key is the lockfile, the Node version and the package manager. It is saved before the build runs, and
each project has its own. Without a lockfile, nothing is cached.

**Environment variables** are encrypted with AES-256-GCM, bound to their project and name. The worker masks values of 8
characters or more in logs, and warns when it finds one in a published file.
