import { defineConfig } from "@playwright/test";
export default defineConfig({
  testDir: "e2e",
  use: { launchOptions: { args: ["--enable-unsafe-swiftshader"] } },
  projects: [
    { name: "wide", viewport: { width: 1120, height: 740 } },
    { name: "grouped", viewport: { width: 1344, height: 850 } },
    { name: "phone", viewport: { width: 360, height: 800 } },
  ].flatMap(({ name, viewport }) =>
    (["light", "dark"] as const).map((colorScheme) => ({
      name: `${name}-${colorScheme}`,
      use: { colorScheme, viewport },
    })),
  ),
  expect: { toHaveScreenshot: { maxDiffPixelRatio: 0.015 } },
});
