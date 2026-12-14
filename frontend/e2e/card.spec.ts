import { expect, test } from "@playwright/test";

test("loads the packaged module", async ({ page }) => {
  await page.route("https://example.test/**", (route) =>
    route.request().url().endsWith(".js")
      ? route.fulfill({ path: "dist/route-timeline-card.js", contentType: "text/javascript" })
      : route.fulfill({
          contentType: "text/html",
          body: '<script type="module" src="/card.js"></script><route-timeline-card></route-timeline-card>',
        }),
  );
  await page.goto("https://example.test/");
  await expect(page.getByText("Route Timeline is under development.")).toBeVisible();
});
