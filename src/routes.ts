// Which requests the Worker handles itself and which it rejects. Pure.

import { SESSION_NAME_PATTERN } from "./session-token";

export type RouteKind =
  "health" | "access-status" | "access" | "session" | "agent" | "reject";

const AGENT_PATH = new RegExp(
  `^/agents/factory-agent/(${SESSION_NAME_PATTERN})(?:/.*)?$`,
);

/** `name` is the session name of an agent path (its shape, not its signature). */
export function classifyRequest(url: string | URL): {
  kind: RouteKind;
  name?: string;
} {
  const { pathname } = typeof url === "string" ? new URL(url) : url;
  if (pathname === "/api/health") return { kind: "health" };
  if (pathname === "/api/access-status") return { kind: "access-status" };
  if (pathname === "/api/access") return { kind: "access" };
  if (pathname === "/api/session") return { kind: "session" };
  // A /sub/<class>/<name> tail would address a sub-agent facet: never offered.
  const m = AGENT_PATH.exec(pathname);
  if (m && !/\/sub(\/|$)/.test(pathname)) return { kind: "agent", name: m[1] };
  return { kind: "reject" };
}

/** The request without the SDK's internal routing headers (`x-cf-agents-*`,
 *  `x-partykit-*`): those are set by the SDK between its own hops, and one a
 *  client sends would be believed (a sub-agent facet reached with the gate
 *  off, for one). The same request when it has none. */
export function withoutInternalHeaders(request: Request): Request {
  const internal = [...request.headers.keys()].filter((k) =>
    /^x-(cf-agents|partykit)-/i.test(k),
  );
  if (internal.length === 0) return request;
  const headers = new Headers(request.headers);
  for (const k of internal) headers.delete(k);
  return new Request(request, { headers });
}
