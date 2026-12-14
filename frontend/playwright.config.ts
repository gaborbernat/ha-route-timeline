import { defineConfig } from "@playwright/test";
export default defineConfig({
  testDir: "e2e",
  use: { launchOptions: { args: ["--enable-unsafe-swiftshader"] } },
  projects: [
    { name: "wide", use: { viewport: { width: 1120, height: 740 } } },
    { name: "grouped", use: { colorScheme: "dark", viewport: { width: 1344, height: 850 } } },
    { name: "phone", use: { viewport: { width: 390, height: 800 } } },
  ],
  expect: { toHaveScreenshot: { maxDiffPixelRatio: 0.015 } },
});
