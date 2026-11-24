import { defineConfig } from "vitest/config";

// Separate from vite.config.ts so the React Router / Shopify dev-server
// plugins don't run during unit tests.
export default defineConfig({
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
    restoreMocks: true,
    unstubEnvs: true,
  },
});
