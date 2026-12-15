import { expect, test } from "@playwright/test";

test.use({ hasTouch: true });

test("keeps chips, headers and touch targets usable in a dashboard column", async ({ page }) => {
  await page.route("**/*", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/")
      return route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><body style="margin:0"><script type="module" src="/route_timeline/route-timeline-card.js"></script></body>`,
      });
    if (path.startsWith("/route_timeline/"))
      return route.fulfill({ path: path.replace("/route_timeline/", "dist/"), contentType: "text/javascript" });
    return route.abort();
  });
  await page.goto("https://example.test/");
  await page.evaluate(async () => {
    await customElements.whenDefined("route-timeline-card");
    const names = ["Alexandra", "Christopher", "Dominique", "Maximilian", "Samantha"];
    const states = Object.fromEntries(
      names.map((name) => [`person.${name.toLowerCase()}`, { attributes: { friendly_name: name } }]),
    );
    const stays = Array.from({ length: 40 }, (_, index) => ({
      start: 1740819600 + index * 600,
      end: 1740819600 + index * 600 + 600,
      center: [2, 1 + index / 100],
      zone: `Stop ${String(index)}`,
      place: null,
    }));
    const card = document.createElement("route-timeline-card") as HTMLElement & {
      setConfig(config: unknown): void;
      hass: unknown;
    };
    card.setConfig({});
    card.hass = {
      connected: true,
      states,
      config: { time_zone: "UTC", unit_system: { length: "km" }, components: ["route_timeline"] },
      connection: { subscribeMessage: () => Promise.resolve(() => Promise.resolve()) },
      callWS: ({ type }: { type: string }) =>
        type === "map_tiles/access_token"
          ? Promise.resolve({ token: "synthetic" })
          : Promise.resolve(Object.fromEntries(Object.keys(states).map((entity) => [entity, stays]))),
    };
    document.body.append(card);
  });
  await expect(page.getByText("Stop 39").first()).toBeAttached();
  const nav = page.locator("route-timeline-card nav");
  const chips = await nav.locator("button").evaluateAll((buttons) =>
    buttons.map((button) => {
      const { left, right, height } = button.getBoundingClientRect();
      return { left, right, height, fits: button.scrollWidth <= button.clientWidth };
    }),
  );
  expect(chips.slice(1).every((chip, index) => chip.left >= chips[index].right)).toBe(true);
  expect(chips.every(({ fits }) => fits)).toBe(true);
  expect(await nav.evaluate((element) => element.scrollHeight <= element.clientHeight)).toBe(true);
  const sizes = await page
    .locator("route-timeline-card header button, route-timeline-card .fit")
    .evaluateAll((buttons) => buttons.map((button) => button.getBoundingClientRect()));
  expect(Math.min(...sizes.flatMap(({ width, height }) => [width, height]), ...chips.map(({ height }) => height))).toBe(
    44,
  );
  const [zoom, fit] = await Promise.all(
    [".maplibregl-ctrl-group", ".fit"].map((selector) =>
      page.locator(`route-timeline-card ${selector}`).evaluate((element) => {
        const { top, right, bottom, left } = element.getBoundingClientRect();
        return { top, right, bottom, left };
      }),
    ),
  );
  expect(
    [fit.right <= zoom.left, fit.left >= zoom.right, fit.bottom <= zoom.top, fit.top >= zoom.bottom].some(Boolean),
  ).toBe(true);
});
