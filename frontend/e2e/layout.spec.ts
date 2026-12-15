import { expect, type Page, test } from "@playwright/test";

interface Box {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

async function open(page: Page, config: object, panel: boolean) {
  await page.route("**/*", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/")
      return route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><body style="margin:0;height:100vh"><script type="module" src="/route_timeline/route-timeline-card.js"></script></body>`,
      });
    if (path.startsWith("/route_timeline/"))
      return route.fulfill({ path: path.replace("/route_timeline/", "dist/"), contentType: "text/javascript" });
    return route.abort();
  });
  await page.goto("https://example.test/");
  await page.evaluate(
    async ([config, panel]) => {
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
        layout: string;
        setConfig(config: unknown): void;
        hass: unknown;
      };
      if (panel) card.layout = "panel";
      card.setConfig(config);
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
    },
    [config, panel] as const,
  );
  await expect(page.getByText("Stop 39").first()).toBeAttached();
}

function boxes(page: Page, selectors: string[]) {
  return Promise.all(
    selectors.map((selector) =>
      page.locator(`route-timeline-card ${selector}`).evaluate((element): Box => {
        const { top, right, bottom, left } = element.getBoundingClientRect();
        return { top, right, bottom, left };
      }),
    ),
  );
}

function apart(first: Box, second: Box) {
  return [
    first.right <= second.left,
    first.left >= second.right,
    first.bottom <= second.top,
    first.top >= second.bottom,
  ].some(Boolean);
}

test.describe("on a touch screen", () => {
  test.use({ hasTouch: true });

  test("keeps chips, headers and touch targets usable in a dashboard column", async ({ page }) => {
    await open(page, {}, false);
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
    expect(
      Math.min(...sizes.flatMap(({ width, height }) => [width, height]), ...chips.map(({ height }) => height)),
    ).toBe(44);
    const [zoom, fit] = await boxes(page, [".maplibregl-ctrl-group", ".fit"]);
    expect(apart(fit, zoom)).toBe(true);
  });
});

for (const { touch, width, height } of [
  { touch: true, width: 320, height: 568 },
  { touch: false, width: 1280, height: 600 },
]) {
  test.describe(`at ${String(width)}x${String(height)}`, () => {
    test.use({ hasTouch: touch, viewport: { width, height } });

    test("keeps the scale ruler clear of the map buttons in a short panel", async ({ page }) => {
      await open(page, { layout: "vertical", scale_ruler: true }, true);
      const [scale, zoom, fit] = await boxes(page, [".maplibregl-ctrl-scale", ".maplibregl-ctrl-group", ".fit"]);
      expect([apart(scale, zoom), apart(scale, fit)]).toEqual([true, true]);
    });
  });
}

for (const { width, height, layout } of [
  { width: 844, height: 334, layout: "vertical" },
  { width: 640, height: 304, layout: "auto" },
  { width: 640, height: 304, layout: "horizontal" },
]) {
  test.describe(`on a ${String(width)}x${String(height)} landscape phone`, () => {
    test.use({ hasTouch: true, viewport: { width, height } });

    test(`scrolls a stacked ${layout} panel rather than clipping the timeline header and chips`, async ({ page }) => {
      await open(page, { layout, scale_ruler: true }, true);
      const sizes = await page.locator("route-timeline-card").evaluate((card) => {
        const height = (selector: string) =>
          card.shadowRoot?.querySelector(selector)?.getBoundingClientRect().height ?? 0;
        return {
          aside: height("aside"),
          header: height("header"),
          nav: height("nav"),
          map: height("route-timeline-map"),
        };
      });
      expect([sizes.aside >= sizes.header + sizes.nav, sizes.map]).toEqual([true, 190]);
    });
  });
}

test("keeps a short card's map height and drops the scale ruler", async ({ page }) => {
  await open(page, { map_height_px: 150, scale_ruler: true }, false);
  const map = page.locator("route-timeline-card route-timeline-map");
  expect([
    await map.evaluate((element) => element.getBoundingClientRect().height),
    await page.locator("route-timeline-card .maplibregl-ctrl-scale").isVisible(),
  ]).toEqual([150, false]);
});
