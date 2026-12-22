// Secrets are set with `wrangler secret put`, so `wrangler types` does not see
// them. DEMO_PASSCODE is optional: unset means the access gate is off.
interface Env {
  DEMO_PASSCODE?: string;
}
