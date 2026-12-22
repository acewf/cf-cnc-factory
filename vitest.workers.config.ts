// Runs the real Worker (src/server.ts) in the Workers runtime under
// Miniflare: the real Agents SDK, Durable Objects and Workflows, no Cloudflare
// login. wrangler.test.jsonc has no `ai` binding, so the report's narrative
// step fails and the template is used.
import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";
import agents from "agents/vite";

export default defineConfig({
  plugins: [
    agents(),
    cloudflareTest({
      main: "./src/server.ts",
      wrangler: { configPath: "./wrangler.test.jsonc" },
      // A short delay so the follow-up can be fired inside the test.
      miniflare: {
        bindings: { FOLLOW_UP_DELAY_S: "1", SESSION_SECRET: "workers-secret" },
      },
    }),
  ],
  test: {
    include: ["test/workers/**/*.test.ts"],
    testTimeout: 60_000,
  },
});
