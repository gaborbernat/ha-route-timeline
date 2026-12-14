import { defineConfig } from "vitest/config";
export default defineConfig({
  base: "./",
  build: { lib: { entry: "src/card.ts", formats: ["es"], fileName: () => "route-timeline-card.js" } },
  test: {
    environment: "happy-dom",
    include: ["tests/**/*.test.ts"],
    coverage: {
      provider: "v8",
      include: ["src/**/*.ts"],
      reporter: ["text", "lcov", "html"],
      thresholds: { 100: true },
    },
  },
});
