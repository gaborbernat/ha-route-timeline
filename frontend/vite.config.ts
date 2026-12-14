import { defineConfig } from "vitest/config";
export default defineConfig({
  base: "./",
  build: { lib: { entry: "src/card.ts", formats: ["es"], fileName: () => "route-timeline-card.js" } },
  test: { include: ["src/**/*.test.ts"] },
});
