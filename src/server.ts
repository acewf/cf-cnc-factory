// The Worker: it routes and checks limits; everything else is the agent's.

import { routeAgentRequest } from "agents";
import {
  accessRequired,
  accessToken,
  checkPasscode,
  cookieHeader,
  hasAccess,
} from "./access";
import { failOpenLimit } from "./guards";
import { classifyRequest } from "./routes";

export { FactoryAgent } from "./agent";
export { DemoBudget } from "./budget";
export { ShiftReportWorkflow } from "./workflow";

const MAX_BODY_CHARS = 512;

function clientKey(request: Request): string {
  return request.headers.get("CF-Connecting-IP") ?? "unknown";
}

async function handleAccess(request: Request, env: Env): Promise<Response> {
  if (request.method !== "POST") {
    return new Response("Method not allowed", {
      status: 405,
      headers: { Allow: "POST" },
    });
  }
  const key = `access:${clientKey(request)}`;
  if (!(await failOpenLimit("CONNECT_RATE", env.CONNECT_RATE, key))) {
    return new Response("Too many requests", { status: 429 });
  }
  if (!accessRequired(env)) return new Response(null, { status: 204 });
  let passcode = "";
  try {
    const body = await request.text();
    if (body.length <= MAX_BODY_CHARS) {
      const parsed = JSON.parse(body) as { passcode?: unknown };
      if (typeof parsed.passcode === "string") passcode = parsed.passcode;
    }
  } catch {
    return new Response("Bad request", { status: 400 });
  }
  if (!(await checkPasscode(passcode, env))) {
    return new Response("Wrong passcode", { status: 401 });
  }
  const token = await accessToken(env.DEMO_PASSCODE!);
  return new Response(null, {
    status: 204,
    headers: { "Set-Cookie": cookieHeader(token) },
  });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const route = classifyRequest(request.url);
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
      case "agent": {
        if (!(await hasAccess(request.headers.get("Cookie"), env))) {
          return new Response("Unauthorized", { status: 401 });
        }
        const allowed = await failOpenLimit(
          "CONNECT_RATE",
          env.CONNECT_RATE,
          clientKey(request),
        );
        if (!allowed) return new Response("Too many requests", { status: 429 });
        return (
          (await routeAgentRequest(request, env)) ??
          new Response("Not found", { status: 404 })
        );
      }
      default:
        return new Response("Not found", { status: 404 });
    }
  },
} satisfies ExportedHandler<Env>;
