# Security

DROPSLOP runs code from strangers' repositories, so the main question is what that code, a visitor or another user
could do. This is the result of attacking it before launch, on 30 and 31 December 2026. The attacks ran against a local
installation. It was a self-review with the help of an AI, not an audit by an independent expert.

[Development workspaces](#development-workspaces) were added on 2 January 2027. Their isolation has tests, but they have not been attacked
in the same way yet.

## Reporting a problem

Please use "Report a vulnerability" under the Security tab of the GitHub repository, not a public issue.

## Findings

Ranked by what an attacker would gain once DROPSLOP is on the internet. All are fixed. "Proven" means that the attack
worked before the fix. The last column names the test that covers it.

| # | Severity | Finding | How it was found | Fix | Test |
| --- | --- | --- | --- | --- | --- |
| 1 | Critical | **No sign-in and no ownership.** Whoever reached the dashboard could see, deploy and change every project. | Proven | GitHub sign-in with a list of allowed accounts. The API limits every query to the owner and checks the list on each request. A public setup without sign-in does not start. | `access.test.ts` tries every route as nobody and as another user |
| 2 | High | **Build code could reach programs on a Linux host.** Docker's internal networks still give the host an address, so a build could talk to anything listening on all interfaces, such as a database. | Proven | The network has an isolated gateway (Docker 28). The worker refuses to build on any other. | `pipeline.test.ts`, "isolates build code" |
| 3 | High | **One visitor could take all sites offline for good.** Requests that were abandoned kept their storage connection. 80 connections were enough, only a restart helped, and new deployments failed too. | Proven | Connections are given back when a visitor leaves or stops reading. Limits for each visitor. | `site-server.test.ts` |
| 4 | High | **Any web page could control a local installation.** With DNS rebinding, a page you visit could deploy code or replace variables, because the host name was never checked. | Proven that a foreign host was accepted | Dashboard and API only answer to their own address, and changes need the right origin. | `guard.test.ts`, `access.test.ts` |
| 5 | High | **No limits for builds, projects or storage.** One user could fill the queue and the disk. | Found by reading | Quotas for each user, which also hold for requests at the same moment. Rate limits. Hourly cleanup. | `quotas.test.ts`, `pipeline.test.ts` |
| 6 | High | **Variables could stop all builds for half an hour.** Masking searched every log line for every value: with the most a project could have, 32 minutes during which nothing else ran, not even the time limit. | Proven | Values are found by their first characters. 64 KB of variables for each project. At most about 5 seconds of masking for each build. | `redact.test.ts`, `variables.test.ts`, `log-events.test.ts` |
| 7 | Medium | **Known passwords, and secrets where they are not needed.** Everyone had the same default passwords, and every app got all of `.env`, including the dashboard. | Found by reading | Random passwords in a new `.env`. A public setup refuses weak ones. Each app only reads the settings it uses. | `config.test.ts`, `scripts.test.ts` |
| 8 | Medium | **The build proxy had no limits.** A build could hold any number of connections and use up the memory of the machine. It also allowed Azure's internal address and a few reserved ranges. | Proven for connections | 256 connections, a time limit for idle ones, and memory and process limits. More blocked ranges. | `proxy.test.ts`, "isolates build code" |
| 9 | Medium | **Log streams were unlimited**, and each has its own Redis connection. | Found by reading | 10 for each user, 200 in total. | `log-events.test.ts` |
| 10 | Medium | **An endless answer could fill the memory of the API.** The list of branches was read whole: 400 MB took over 1 GB. | Proven | Read line by line, with a limit. | `github.test.ts` |
| 11 | Low | **An endless output archive** kept the worker busy until the time limit: folders were not counted. | Proven | Limits for entries and for the archive itself. | `units.test.ts` |
| 12 | Low | **Other sites could frame the dashboard** to trick people into clicking. | Proven that the headers were missing | Content Security Policy, no framing, HSTS and other headers. | `guard.test.ts` |

## What did not work

- **Container escape:** builds run as an ordinary user without capabilities, cannot gain any, cannot write to the system
  and do not see the Docker socket. No kernel exploits were tried.
- **Cloud metadata and private networks through the proxy:** `169.254.169.254`, `127.0.0.1` in several spellings, IPv6, the
  host and other ports are refused. The proxy connects to the address it checked, so a second DNS answer changes nothing.
- **Command injection:** repository addresses have to match one strict pattern, and commands are lists of
  arguments that no shell on the host interprets. Builds only use commit hashes. Workspaces pass a branch name to git, as one
  argument and only if GitHub lists that branch.
- **Path traversal:** `..`, encoded dots, absolute paths, symlinks and hard links are refused, both when files are uploaded
  and when they are requested.
- **Reading variables back:** there is no route for it. They are encrypted, bound to project and name, reach the build
  through its input instead of the command line, and are masked in logs.
- **A deployed site attacking the dashboard:** requests are blocked by the browser and refused by the server, the page
  cannot be framed, and the session cookie never leaves the dashboard's own host.

## Development workspaces

They run code from strangers' repositories like builds do, but for hours, next to each other, and with files that stay.

| What could go wrong | What is done about it | Test |
| --- | --- | --- |
| Getting out of the container, or to private networks | The same options as for builds, from the same function | `manager.test.ts`, "isolates workspaces like builds" runs the program that checks builds |
| Reaching other workspaces or a running build | A network for each workspace | "keeps workspaces apart from each other and from builds" |
| Reading secrets | Workspaces get neither secrets of the platform nor a project's variables. The manager does not have `ENCRYPTION_KEY`. | "isolates workspaces like builds" checks the list of variables |
| Filling the disk | Slower writing, a check every 30 seconds from outside, and 5 GB that stay free | "puts a workspace to sleep that takes up too much space" |
| Using up the connections to the internet | A proxy apart from the one for builds, with a limit for each workspace | `proxy.test.ts` |
| Containers that nobody knows about | The manager compares Docker with the database at startup and every 30 seconds | `kill.test.ts` |
| Using someone else's workspace | The API limits every query to the owner. The gateway asks it before it accepts a connection, and every 30 seconds after that. | `access.test.ts`, `gateway.test.ts`, `end-to-end.test.ts` |
| Another website that opens a terminal in the visitor's browser | The gateway only accepts the exact `Origin` and `Host` of the dashboard | "refuses everyone else before there is a connection" |
| A workspace that attacks the browser or the gateway | Every message is checked and written again, with limits for size and speed. The agent is given no secrets. | "ends a connection as soon as one side sends something that is not valid", "a hostile agent does not slow down the others", `relay.test.ts` |
| Paths and links that lead out of the repository | The agent opens first, and then checks what it has opened | `files.test.ts`, "while a link constantly changes between inside and outside" |
| Endless output that fills the memory | Limits in the agent and the gateway. The program waits, or the browser misses a part. | "stops reading from the agent, so that memory stays the same" |

## Remaining risks

- **Builds and workspaces share the machine's kernel.** This is the largest one. A kernel flaw could turn their code into full
  access to the machine. Keep the system updated, only allow people you trust, do not run DROPSLOP next to anything valuable, and
  consider gVisor (`BUILD_RUNTIME=runsc`, not tested here).
- **The worker and the workspace manager control Docker**, which equals root on the machine. A flaw in them would be serious.
- **The disk limit of workspaces is not exact**, and nobody checks it while the manager is not running. The limit for writing does not
  work on every file system, for example not on Btrfs, and was only tested with Docker Desktop.
- **Builds and workspaces can reach the public internet** on port 443, workspaces for up to 12 hours at a time. A malicious
  dependency can send away the variables of its own project, and a user can spend that time on something else.
- **An open terminal notices up to 30 seconds late** that its owner has signed out elsewhere or is no longer on the list.
- **Masking is a safety net.** It misses values shorter than 8 characters and values that the build has changed.
- **All sites share one domain**, and can set cookies for each other. See the README.
- **Phishing:** allowed users can publish anything on your sites domain. Its reputation is yours.
- **Backups are not encrypted.** They contain user names, logs and site files. Variables in them stay encrypted.
- **Cloudflare sees all traffic**, since HTTPS ends there.
- **Rate limits are kept in memory** and start over when an app restarts. Quotas are kept in the database.
- **Images are not pinned**, apart from MinIO. A new installation gets whatever `node:22`, `postgres:17` and `redis:8` are then.
