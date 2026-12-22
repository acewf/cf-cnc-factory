import { defineConfig } from "vitest/config";
import agents from "agents/vite";

export default defineConfig({
  // Transforms the agent's @callable() decorators, as vite.config.ts does.
  plugins: [agents()],
  test: {
    environment: "node",
    include: ["test/**/*.test.ts"],
    exclude: ["test/workers/**", "node_modules/**"],
  },
});
