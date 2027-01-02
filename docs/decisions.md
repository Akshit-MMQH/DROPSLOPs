# Decisions

Why some things are the way they are. Newest topic first. To change a decision, add a new one and mark the old one as replaced.
Older decisions, such as how builds are isolated, are explained in [README.md](../README.md) and [SECURITY.md](../SECURITY.md).

## The connection between the browser and a workspace

**Status: accepted on 2 January 2027, and built.**

An agent runs in each workspace and does files and terminals. A gateway on the host connects browsers to it:

browser → gateway (host, port 4004) → relay (in the container of the workspace proxy, port 4005) → agent → shell

What is marked as measured was tried on 2 January 2027 with Docker 29.0.1 on Docker Desktop for Windows, and Chrome. Nothing was
tried on a Linux server yet.

### 1. A relay, instead of open ports or `docker exec`

The gateway runs on the host, and a workspace is on a network without a way in. There were three ways to connect them:

| | Why, or why not |
| --- | --- |
| Publish a port for each workspace | Gives up "no open ports", and every program on the machine could connect to it |
| `docker exec` from the gateway | The app that talks to browsers would control Docker, which equals root on the machine |
| **A relay in the container of the workspace proxy** | That container is already on the network of each workspace. Its only secret is the token for the relay itself. |

Measured: the host reaches the relay's port, and a workspace cannot, at any of its addresses. The relay needs a token
(`WORKSPACE_RELAY_TOKEN`), because other programs on the machine can reach it too. It removes the token and the visitor's cookies
before it connects to a workspace, and only connects to addresses on its own networks.

### 2. The gateway knows nothing and asks the API

It has no access to the database or to Docker. For every connection it calls `GET /workspaces/:id` with the session of the
visitor, so the rules about who owns what stay in one place. All checks happen before the connection is accepted:

- the address of the workspace, and the `Host` header
- the `Origin` header, which has to be exactly the dashboard. Browsers let any page open a WebSocket to any address and send the
  cookies along, so this header is the only thing that tells another page apart.
- the login and the owner. Someone else's workspace looks as if it did not exist.

A connection can stay open for hours, so the same question is asked again every 30 seconds. After signing out in another window,
an open terminal therefore works for up to 30 seconds more. If the API does not answer, connections stay until the third attempt
in a row has failed, so a restart of the API interrupts nobody.

### 3. The agent is not trusted

It runs as the same user as the code in the workspace. That code can stop it, replace it or pretend to be it. Giving the agent a
user of its own would need more rights in the container, and would protect nothing: whoever has a terminal can do all that the
agent can do. So instead:

- It is given no secrets. There is nothing to find.
- The gateway checks each message in both directions against the schemas in `packages/shared`, and passes on what the check
  returned and not what it received. Anything else ends the connection.
- Each connection leads to one workspace, whose owner is the only one who sees what it says. A hostile agent can only lie to the
  person who started it.

A loop starts the agent again when it ends. Its terminals are lost in that case, but the workspace and its files are not.

### 4. One WebSocket with JSON, and bytes as base64

Messages have a `channel`: `files`, `terminal` or `events`. Base64 makes files and output a third larger, and in return there is
one format and one check for all of it. Measured: checking the largest file, 2 MB, takes about 3 ms. Two formats, or a connection
for each channel, would also have to be checked, limited and connected again separately.

### 5. Terminals belong to the agent, not to the connection

A terminal goes on when the browser leaves, and ends only when it is closed, its program ends or the workspace sleeps. The agent
keeps the last 512 KB of its output and counts every byte. A page that was loaded again gets all of that. One that only lost its
connection says how far it got, and gets the rest.

Measured in Chrome: the page was loaded again during `npm install`, and about half a second later showed the same shell with the
installation still running.

What is kept is output, not a picture of the screen. Full-screen programs therefore may look wrong after a reload until they
draw again. Keeping a picture would need a complete terminal emulator in the agent.

If several pages show the same terminal, it has the size that was set last.

### 6. Slow browsers slow down the program, for a while

Every place where output could pile up has a limit:

| Where | Limit |
| --- | --- |
| Agent, for each terminal | 512 KB of recent output, 8 terminals |
| Agent to browser | 128 KB that the page has not confirmed. It confirms what it has shown, not what it has received. |
| Gateway, each direction | At 1 MB it stops reading from the other side |
| Gateway, each side of a connection | 16 MB a second, so that one workspace cannot keep it busy for everyone |

If even the fastest browser is more than 256 KB behind, the program has to wait, as it would in a normal terminal. This way nothing
is missing. But a page in a background tab, or a laptop that was closed, would stop an installation for good. So after 5
seconds without progress the program goes on, and the browser misses the part that is no longer kept. Without a browser, a program
never waits.

Measured: a program printed a million lines. Chrome showed the end after 1.5 seconds, and the page used 29 MB of memory.

### 7. Files: open first, then check

Checking a path and then opening it leaves a moment in which code in the workspace can turn a folder into a link that leads out.
So the agent opens the file or folder first, asks Linux where what it has opened really is, and continues only if that is in the
repository. It then works with what it has opened, and not with the path. Links that stay in the repository work.

This does not protect the rest of the container from the owner, who has a terminal. It makes sure that the file channel does what
it says, also for a repository that was made to trick it.

Files are written to a temporary file first and then renamed, so an interrupted connection never leaves half a file. Renaming
refuses to replace something. Files of more than 2 MB, folders with more than 5000 entries, and everything that is not a normal
file are refused or cut off.

### 8. The agent is part of the builder's image

Workspaces and builds use the same image, so there is only one to keep up to date. It is now `dropslop-builder:3` and 15 MB
larger. node-pty has to be compiled for Linux, which happens in a step of its own, so that the compilers are not in the result.
A build does not start the agent.

After a change to `apps/workspace-agent` or `packages/shared` the image needs a new number. A test compares the image with the
code, and fails if they differ.

### Not in this version

A file browser or editor: the channel for files is complete and tested, but the page only shows terminals. Creating, waking and
deleting workspaces in the dashboard, opening a development server from outside, and sleeping when nobody is connected.

## Development workspaces

**Status: accepted on 1 January 2027, and built.**

A workspace is a container with a copy of a repository, for working on it. Unlike a build, it stays, keeps its files, and runs
next to other workspaces. Most of the decisions below follow from these three differences.

What is marked as measured was tried on 1 and 2 January 2027 with Docker 29.0.1 on Docker Desktop for Windows. Nothing was tried
on a Linux server yet.

### 1. One function makes every change of state

| From | To |
| --- | --- |
| `creating` | `running`, `failed`, `deleted` |
| `running` | `sleeping`, `failed`, `deleted` |
| `sleeping` | `waking`, `deleted` |
| `waking` | `running`, `failed`, `deleted` |
| `failed` | `waking`, `deleted` |
| `deleted` | nothing |

This table is in the code once, in `packages/services/src/workspaces.ts`. The function updates the row only if its current state
allows the change, in a single query. If two requests arrive at the same moment, one of them wins and the other is told so.

`failed` can be woken, because the files are usually fine and only the container is not. There is no state for "stopping" or
"deleting": the state changes at once, and the container follows within seconds.

### 2. The database comes first, and Docker follows

The API changes the state and tells the manager through Redis which workspace to look at. The message holds only the id. If it
is lost, nothing breaks: the manager also compares everything every 30 seconds.

The manager does the same comparison at startup, before it does anything else:

| State in the database | What Docker has | What happens |
| --- | --- | --- |
| `creating`, `waking` | anything | Remove the container and start again from the volume |
| `running` | a running container | Leave it alone. A restart of the manager does not interrupt anyone. |
| `running` | no container, or a stopped one | At startup `sleeping`, because the machine was probably restarted. Later `sleeping` if its time was up (see 7), otherwise `failed` with the reason. |
| `sleeping`, `failed` | a container | Remove the container, keep the volume |
| `deleted` | anything | Remove the container, the network and the volume |
| unknown | a container | Remove the container and its network, keep the volume |

**Once at startup is not enough.** Measured: when a test program was killed 20 ms after it had started `docker run`, there was
no container right afterwards, but there was one 4 seconds later. A single check in between would miss it for good.

Measured: a manager was killed at six moments, from 20 ms to 1.2 seconds after requests to create, stop, wake and delete a
workspace. Each time something was left unfinished, and each time the next manager put it right.

If Docker or the database does not answer, the manager changes nothing. Otherwise a restart of Docker would look as if every
container were gone.

Only one manager may run for each database. As with the worker, its port makes sure of that on one machine.

### 3. The container is thrown away, the volume stays

Stopping a workspace removes its container. Waking it creates a new one with the same volume at `/workspace`, which holds the
repository and the home directory. So there is no stopped container to keep track of, and new limits or a new image apply the
next time a workspace wakes. Running programs and everything in `/tmp` are lost, and so is anything else outside `/workspace`,
which is read-only anyway.

The repository is cloned into a temporary folder, which is renamed when it is complete. A clone that was interrupted is
therefore never mistaken for a finished one. The branch must be on GitHub's own list, and is passed to git as a single argument.

Once the clone has succeeded, it never runs again. If the volume is missing later, the workspace fails and says so, instead of
quietly starting over without the user's changes.

The image needs a `/workspace` that belongs to user 1000. Measured: otherwise a new volume belongs to root, and the workspace
cannot write to it. The image therefore has a number now, so that existing installations build it again.

### 4. The same isolation as builds, from the same code

The options that lock down a container are in `packages/containers`, which the worker and the manager use. A copy would sooner
or later differ. Only these two apps talk to Docker.

Workspaces also use the builder's image and `BUILD_RUNTIME`. The manager gets the addresses of Postgres and Redis and nothing
else: no storage keys and no `ENCRYPTION_KEY`.

### 5. Each workspace has its own network

Builds share one network, which is safe because only one runs at a time. Workspaces run at the same time. Measured: on a shared
network, one container could open a connection to the other. On networks of their own it could not, and both still reached
GitHub through a proxy that is on both networks.

Workspaces get their own proxy, `workspace-proxy`, with the same program and rules as the one for builds. It allows 128
connections for each workspace and 256 in total. With a single proxy, one workspace could use up all of them and stop every
build.

The network exists only while the workspace is awake. When the proxy is replaced, it loses these networks, so the comparison
every 30 seconds also connects it again.

### 6. The disk limit is checked, not guaranteed

This is weaker than for builds. A build keeps its files in memory, where the limit is exact, but memory does not survive a
restart. Measured: Docker refuses a size limit for volumes here ("no quota support"), and a container filled one at 1.3 GB a
second.

So there are three measures instead:

- Writing is limited to 50 MB a second. Measured: this works for volumes.
- Every 30 seconds, the manager measures the volume in a short-lived container of its own. Code in the workspace could stop a
  measurement that runs next to it. This container is root, with no other right than to read every folder, because otherwise files
  could be hidden from it. It runs nothing from the volume and has no network.
- A workspace over its limit is put to sleep. It can be woken to delete files, and is stopped again only if it grows.

There are two more limits for the same reason: a million files, and 5 GB that have to stay free on the disk. Below that, every
workspace is put to sleep, because the database is on the same disk.

A workspace can still exceed its limit by about 2 GB for a moment. An exact limit would need a Linux machine with a file system
that has quotas, such as XFS, which Docker Desktop does not offer.

### 7. A workspace sleeps after 12 hours

Builds have a time limit. Without one, workspaces would hold their memory until someone remembers them. The container ends
itself after that time, as build containers do, even if the manager is gone. Files are kept. Sleeping when nobody is using it
would be better. When this was decided, there was no terminal, so nothing told whether someone was. The gateway could tell now, but
a program may be running on purpose while nobody is connected, so that is a decision of its own.

At most 2 workspaces are awake at once for the whole installation, with 2 GB of memory each. Together with a build of 3 GB that
is 7 GB, which is about all that a machine with 8 GB can give.

### 8. No saved variables and no passwords in a workspace

A project's environment variables are not passed on. They are never returned to the browser, and a terminal in a workspace would
do exactly that. There is no access to GitHub either, so only public repositories can be cloned, and pushing needs a decision of
its own.

### 9. Files are only deleted when someone asks for it

Only `deleted` removes a volume. If the manager is started with an empty or older database, all volumes look unknown. Removing
them would destroy everyone's work, so they are kept and named in the log. For the same reason a project cannot be deleted while
it has workspaces.

Volumes are not part of the backups yet. `docker volume prune --all` deletes the files of every sleeping workspace.

### Not in the first version

An editor in the browser, opening a development server from outside, pushing to GitHub, private repositories, backups of
workspaces, and sleeping when idle. Terminals in the browser were added later, see
[the connection between the browser and a workspace](#the-connection-between-the-browser-and-a-workspace).
