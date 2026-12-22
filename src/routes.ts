// Which requests the Worker handles itself and which it rejects. Pure.

export type RouteKind =
  "health" | "access-status" | "access" | "agent" | "reject";

const UUID_V4 =
  "[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}";
const AGENT_PATH = new RegExp(`^/agents/factory-agent/${UUID_V4}(?:/.*)?$`);

export function classifyRequest(url: string | URL): { kind: RouteKind } {
  const { pathname } = typeof url === "string" ? new URL(url) : url;
  if (pathname === "/api/health") return { kind: "health" };
  if (pathname === "/api/access-status") return { kind: "access-status" };
  if (pathname === "/api/access") return { kind: "access" };
  // A /sub/<class>/<name> tail would address a sub-agent facet: never offered.
  if (AGENT_PATH.test(pathname) && !/\/sub(\/|$)/.test(pathname)) {
    return { kind: "agent" };
  }
  return { kind: "reject" };
}
