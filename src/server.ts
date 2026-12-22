// The Worker: it routes and checks limits; everything else is the agent's.

import { routeAgentRequest } from "agents";
import {
  accessRequired,
  accessToken,
  checkPasscode,
  cookieHeader,
  hasAccess,
} from "./access";
import { clientKey, coarseKey } from "./client-key";
import { failOpenLimit } from "./guards";
import { originAllowed } from "./origin";
import { classifyRequest, withoutInternalHeaders } from "./routes";
import { withSecurityHeaders } from "./security-headers";
import { clientHash, mintSession, verifySession } from "./session-token";

export { FactoryAgent } from "./agent";
export { DemoBudget } from "./budget";
export { ShiftReportWorkflow } from "./workflow";

const MAX_BODY_CHARS = 512;

const refuse = (status: number, text: string, headers?: HeadersInit) =>
  new Response(text, { status, headers });

async function readJson(request: Request): Promise<Record<string, unknown>> {
  const body = await request.text();
  if (body.length > MAX_BODY_CHARS) throw new Error("body too long");
  if (!body.trim()) return {};
  const parsed: unknown = JSON.parse(body);
  if (!parsed || typeof parsed !== "object") throw new Error("not an object");
  return parsed as Record<string, unknown>;
}

async function handleAccess(request: Request, env: Env): Promise<Response> {
  if (request.method !== "POST") {
    return refuse(405, "Method not allowed", { Allow: "POST" });
  }
  if (!originAllowed(request.headers.get("Origin"), env.ALLOWED_ORIGINS)) {
    return refuse(403, "Forbidden");
  }
  if (!accessRequired(env)) return new Response(null, { status: 204 });
  let passcode = "";
  try {
    const body = await readJson(request);
    if (typeof body.passcode === "string") passcode = body.passcode;
  } catch {
    return refuse(400, "Bad request");
  }
  if (!(await checkPasscode(passcode, env))) {
    return refuse(401, "Wrong passcode");
  }
  const token = await accessToken(env);
  if (!token) return refuse(503, "Unavailable");
  return new Response(null, {
    status: 204,
    headers: { "Set-Cookie": cookieHeader(token) },
  });
}

/** POST /api/session {session?}: a stored session name that still verifies
 *  is returned as it is; otherwise a new one is issued, within the client
 *  network's daily allowance. */
async function handleSession(
  request: Request,
  env: Env,
  network: string,
): Promise<Response> {
  if (request.method !== "POST") {
    return refuse(405, "Method not allowed", { Allow: "POST" });
  }
  if (!originAllowed(request.headers.get("Origin"), env.ALLOWED_ORIGINS)) {
    return refuse(403, "Forbidden");
  }
  const secret = env.SESSION_SECRET;
  if (!secret) return refuse(503, "Unavailable");
  if (!(await hasAccess(request.headers.get("Cookie"), env))) {
    return refuse(401, "Unauthorized");
  }
  let stored = "";
  try {
    const body = await readJson(request);
    if (typeof body.session === "string") stored = body.session;
  } catch {
    return refuse(400, "Bad request");
  }
  const headers = { "Cache-Control": "no-store" };
  if (stored && (await verifySession(secret, stored))) {
    return Response.json({ session: stored }, { headers });
  }
  const client = await clientHash(secret, network);
  const coarse = await clientHash(secret, coarseKey(network));
  const { ok, reason } = await env.DemoBudget.getByName("global").newSession(
    client,
    coarse,
  );
  if (!ok) {
    // The client words these differently: its own network is at its limit,
    // or the demo has issued all it will today.
    return Response.json(
      { error: reason === "global" ? "daily_limit" : "network_limit" },
      { status: 429, headers },
    );
  }
  return Response.json(
    { session: await mintSession(secret, client, coarse) },
    { headers },
  );
}

async function handle(request: Request, env: Env): Promise<Response> {
  const route = classifyRequest(request.url);
  if (route.kind === "reject") return refuse(404, "Not found");

  // Every route is metered, on the client's network (IPv6 as its /64).
  const network = clientKey(request.headers.get("CF-Connecting-IP"));
  const key = route.kind === "access" ? `access:${network}` : network;
  if (!(await failOpenLimit("CONNECT_RATE", env.CONNECT_RATE, key))) {
    return refuse(429, "Too many requests");
  }

  switch (route.kind) {
    case "health":
      return Response.json({ ok: true });
    case "access-status":
      return Response.json({
        required: accessRequired(env),
        granted: await hasAccess(request.headers.get("Cookie"), env),
      });
    case "access":
      return handleAccess(request, env);
    case "session":
      return handleSession(request, env, network);
    case "agent": {
      const upgrade = request.headers.get("Upgrade")?.toLowerCase();
      if (
        upgrade === "websocket" &&
        !originAllowed(request.headers.get("Origin"), env.ALLOWED_ORIGINS)
      ) {
        return refuse(403, "Forbidden");
      }
      // Only names this Worker issued reach a Durable Object: an unknown
      // name would create (and keep) a new one.
      if (
        !env.SESSION_SECRET ||
        !(await verifySession(env.SESSION_SECRET, route.name!))
      ) {
        return refuse(404, "Not found");
      }
      if (!(await hasAccess(request.headers.get("Cookie"), env))) {
        return refuse(401, "Unauthorized");
      }
      const res = await routeAgentRequest(withoutInternalHeaders(request), env);
      if (!res) return refuse(404, "Not found");
      // partyserver answers a failed fetch with the error's stack trace.
      return res.status === 500 ? refuse(500, "Internal error") : res;
    }
    default:
      return refuse(404, "Not found");
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const res = await handle(request, env);
    // WebSocket upgrades (101) carry a socket and no headers of ours.
    return new URL(request.url).pathname.startsWith("/api/")
      ? withSecurityHeaders(res)
      : res;
  },
} satisfies ExportedHandler<Env>;
