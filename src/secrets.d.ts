// Secrets are set with `wrangler secret put`, so `wrangler types` does not see
// them. DEMO_PASSCODE is optional: unset means the access gate is off.
// SESSION_SECRET signs session names and the passcode cookie; unset, agent
// routes and /api/session refuse (fail closed).
interface Env {
  DEMO_PASSCODE?: string;
  SESSION_SECRET?: string;
}
