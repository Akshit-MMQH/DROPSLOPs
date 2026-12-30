import { createHash, randomBytes } from "node:crypto";
import { type Db, sessions, users } from "@dropslop/db";
import { RateLimiter } from "@dropslop/services";
import { and, eq, gt, ne } from "drizzle-orm";
import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import type { Limits } from "./app.ts";

declare module "fastify" {
  interface FastifyRequest {
    /** Who is asking. Every query has to be limited to what belongs to this user. */
    userId: string;
  }
  interface FastifyContextConfig {
    /** Works without signing in. */
    public?: boolean;
  }
}

export interface SignIn {
  clientId: string;
  clientSecret: string;
  /** GitHub user names in lowercase, or "id:" and the number of an account. */
  allowed: string[];
  /** Only tests use another address. */
  github?: { web: string; api: string };
}

const LOCAL_USER_EMAIL = "local@dropslop.invalid";
const SESSION_DAYS = 7;
// The API only listens on this machine. A web page that gets a browser to call it through a domain
// of its own (DNS rebinding) sends that domain as the host.
const HOST = /^(127\.0\.0\.1|localhost)(:\d+)?$/;

const signInBody = z.strictObject({
  code: z.string().min(1).max(200),
  verifier: z.string().min(43).max(128),
  redirectUri: z.url().max(500),
  /** Who is signing in, as seen by the web app. Only used to limit attempts. */
  client: z.string().max(100),
});
const tokenAnswer = z.object({ access_token: z.string().min(1) });
const userAnswer = z.object({ id: z.number().int().positive(), login: z.string().min(1).max(100) });

const hash = (token: string) => createHash("sha256").update(token).digest("hex");

export function authentication(
  app: FastifyInstance,
  { db, signIn, limits }: { db: Db; signIn: SignIn | null; limits: Limits },
) {
  const rate = new RateLimiter(limits.requestsPerMinute, 60);
  const signInRate = new RateLimiter(limits.signInsPerMinute, 60);
  let localUser: Promise<string> | undefined;

  const isAllowed = (githubId: number | null, login: string | null) =>
    signIn !== null && (signIn.allowed.includes(`id:${githubId}`) || (login !== null && signIn.allowed.includes(login)));

  async function findSession(token: string) {
    const [row] = await db
      .select({ id: users.id, githubId: users.githubId, login: users.githubLogin })
      .from(sessions)
      .innerJoin(users, eq(users.id, sessions.userId))
      .where(and(eq(sessions.tokenHash, hash(token)), gt(sessions.expiresAt, new Date())));
    // Checked on every request, so taking someone off the list also ends their sessions.
    return row && isAllowed(row.githubId, row.login) ? row : null;
  }

  const readToken = (header: string | undefined) => /^Bearer ([A-Za-z0-9_-]{43})$/.exec(header ?? "")?.[1];

  app.decorateRequest("userId", "");
  app.addHook("onRequest", async (request, reply) => {
    if (!HOST.test(request.headers.host ?? "")) return reply.code(421).send({ error: "Unknown host" });
    // Only the web app calls this API, and it does not send an origin. Browsers do.
    if (request.headers.origin !== undefined) return reply.code(403).send({ error: "Browsers have to use the dashboard" });
    if (request.routeOptions.config?.public) return;

    if (signIn) {
      const token = readToken(request.headers.authorization);
      const user = token && (await findSession(token));
      if (!user) return reply.code(401).send({ error: "Sign in to continue" });
      request.userId = user.id;
    } else {
      localUser ??= findLocalUser(db);
      request.userId = await localUser.catch((error) => {
        localUser = undefined;
        throw error;
      });
    }
    const wait = rate.take(request.userId);
    if (wait > 0) return tooMany(reply, wait);
  });

  app.get("/me", async (request) => {
    const [user] = await db.select({ login: users.githubLogin }).from(users).where(eq(users.id, request.userId));
    return { login: user?.login ?? null };
  });

  if (!signIn) return;
  const github = signIn.github ?? { web: "https://github.com", api: "https://api.github.com" };

  /** Exchanges the code that GitHub gave to the browser for a session. */
  app.post("/sessions", { config: { public: true } }, async (request, reply) => {
    const body = signInBody.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ error: "failed" });
    const wait = signInRate.take(body.data.client);
    if (wait > 0) return tooMany(reply, wait);

    let account: z.infer<typeof userAnswer>;
    try {
      const answer = tokenAnswer.safeParse(
        await fetchJson(`${github.web}/login/oauth/access_token`, {
          method: "POST",
          headers: { accept: "application/json", "content-type": "application/json" },
          body: JSON.stringify({
            client_id: signIn.clientId,
            client_secret: signIn.clientSecret,
            code: body.data.code,
            code_verifier: body.data.verifier,
            redirect_uri: body.data.redirectUri,
          }),
        }),
      );
      if (!answer.success) throw new Error("GitHub did not accept the code");
      // The token is used once, for this, and then forgotten.
      account = userAnswer.parse(
        await fetchJson(`${github.api}/user`, {
          headers: { authorization: `Bearer ${answer.data.access_token}`, "user-agent": "DROPSLOP" },
        }),
      );
    } catch (error) {
      request.log.warn(`sign-in failed: ${error instanceof Error ? error.message : error}`);
      return reply.code(502).send({ error: "failed" });
    }

    const userId = await saveUser(account.id, account.login.toLowerCase());
    if (!userId) return reply.code(403).send({ error: "not-allowed" });
    const token = randomBytes(32).toString("base64url");
    const expiresAt = new Date(Date.now() + SESSION_DAYS * 24 * 60 * 60 * 1000);
    await db.insert(sessions).values({ tokenHash: hash(token), userId, expiresAt });
    return reply.code(201).send({ token, expiresAt });
  });

  app.delete("/sessions/current", async (request, reply) => {
    const token = readToken(request.headers.authorization);
    if (token) await db.delete(sessions).where(eq(sessions.tokenHash, hash(token)));
    return reply.code(204).send();
  });

  /** Returns null if this account may not sign in. */
  async function saveUser(githubId: number, login: string): Promise<string | null> {
    if (!isAllowed(githubId, login)) return null;
    // Someone who renames their account gives up the name, and anyone can then take it. A name on
    // the list therefore belongs to the first account that signed in with it.
    const [other] = await db
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.githubLogin, login), ne(users.githubId, githubId)));
    if (other && !isAllowed(githubId, null)) return null;
    const [user] = await db
      .insert(users)
      .values({ githubId, githubLogin: login })
      .onConflictDoUpdate({ target: users.githubId, set: { githubLogin: login, updatedAt: new Date() } })
      .returning({ id: users.id });
    return user?.id ?? null;
  }
}

async function findLocalUser(db: Db): Promise<string> {
  await db.insert(users).values({ email: LOCAL_USER_EMAIL }).onConflictDoNothing();
  const [user] = await db.select({ id: users.id }).from(users).where(eq(users.email, LOCAL_USER_EMAIL));
  if (!user) throw new Error("The local user is missing");
  return user.id;
}

export function tooMany(reply: FastifyReply, seconds: number) {
  return reply
    .code(429)
    .header("retry-after", String(seconds))
    .send({ error: `Too many requests. Try again in ${seconds} ${seconds === 1 ? "second" : "seconds"}.` });
}

async function fetchJson(url: string, init: RequestInit): Promise<unknown> {
  const response = await fetch(url, { ...init, redirect: "error", signal: AbortSignal.timeout(10_000) });
  if (!response.ok) throw new Error(`GitHub answered with status ${response.status}`);
  return response.json();
}
