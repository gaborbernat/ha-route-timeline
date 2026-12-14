import { expect, test } from "@playwright/test";

test("browse synthetic history", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const tile = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 256;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Missing canvas");
    context.fillStyle = "#e9eeec";
    context.fillRect(0, 0, 256, 256);
    context.fillStyle = "#cce4d6";
    context.fillRect(130, 67, 60, 58);
    context.fillRect(2, 195, 59, 60);
    context.strokeStyle = "white";
    context.lineWidth = 4;
    context.beginPath();
    for (let index = 0; index <= 256; index += 64) {
      context.moveTo(index, 0);
      context.lineTo(index, 256);
      context.moveTo(0, index);
      context.lineTo(256, index);
    }
    context.stroke();
    context.lineWidth = 7;
    context.beginPath();
    context.moveTo(0, 224);
    context.lineTo(256, 96);
    context.stroke();
    return canvas.toDataURL().split(",")[1];
  });
  const calls: string[] = [];
  const tiles: string[] = [];
  await page.route("**/*", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === "/noto.woff2")
      return route.fulfill({
        path: "node_modules/@fontsource-variable/noto-sans/files/noto-sans-latin-wght-normal.woff2",
        contentType: "font/woff2",
      });
    if (path === "/")
      return route.fulfill({
        contentType: "text/html",
        body: `<!doctype html>
          <style>
            @font-face { font-family: Noto; src: url(/noto.woff2); font-weight: 100 900 }
            body { --ha-font-family-body: Noto; background: #e4ebee }
          </style>
          <body><script type="module" src="/route_timeline/route-timeline-card.js"></script></body>`,
      });
    if (path.startsWith("/route_timeline/"))
      return route.fulfill({ path: path.replace("/route_timeline/", "dist/"), contentType: "text/javascript" });
    if (path.startsWith("/api/map_tiles/") || path.startsWith("/imagery/")) {
      tiles.push(path);
      if ((request.headers()["x-map-tiles-token"] === "synthetic") !== path.startsWith("/api/"))
        errors.push("Unexpected tile headers");
      return route.fulfill({ contentType: "image/png", body: Buffer.from(tile, "base64") });
    }
    errors.push(path);
    return route.abort();
  });
  await page.exposeFunction("record", (message: string) => calls.push(message));
  await page.clock.setFixedTime(new Date("2025-03-01T12:00:00Z"));
  await page.goto("https://example.test/");
  await page.evaluate(async () => {
    await customElements.whenDefined("route-timeline-card");
    const record = (window as Window & typeof globalThis & { record: (value: string) => void }).record;
    const card = document.createElement("route-timeline-card") as HTMLElement & {
      setConfig(config: unknown): void;
      hass: unknown;
    };
    card.setConfig({
      days: 2,
      show_zones: true,
      reverse_timeline_order: true,
      satellite_tile_url: "https://example.test/imagery/{z}/{x}/{y}.png",
      satellite_attribution: "Synthetic tiles",
    });
    const hass = {
      connected: true,
      states: {
        "zone.gallery": { attributes: { latitude: 1.01, longitude: 2.02, radius: 120 } },
        "person.demo": { attributes: { friendly_name: "Sam" } },
        "device_tracker.demo_van": { attributes: { friendly_name: "Van" } },
      },
      config: { time_zone: "UTC", unit_system: { length: "km" } },
      connection: {
        subscribeMessage: (callback: (date: string) => void) => {
          window.addEventListener("refresh", () => {
            callback("2025-03-01");
          });
          return Promise.resolve(() => {
            record("disconnect");
            return Promise.resolve();
          });
        },
      },
      callWS: ({ date, type }: { date: string; type: string }) => {
        if (type === "map_tiles/access_token") return Promise.resolve({ token: "synthetic" });
        record(date);
        const start = Date.parse(date + "T09:00Z") / 1000;
        return {
          "person.demo": [
            {
              start,
              end: start + 600,
              activity: "Bike",
              distance_m: 2400,
              path: [
                [2, 1],
                [2.01, 1.001],
                [2.012, 1.009],
                [2.02, 1.01],
              ],
            },
            { start: start + 600, end: start + 3000, center: [2.02, 1.01], zone: "Museum", place: null },
          ],
          "device_tracker.demo_van": [
            {
              start: start + 4800,
              end: start + 5400,
              activity: null,
              distance_m: 3600,
              path: [
                [2.001, 1.005],
                [2.01, 1.007],
                [2.015, 1.015],
              ],
            },
          ],
        };
      },
    };
    card.hass = hass;
    document.body.append(card);
    window.addEventListener("arabic", () => {
      document.documentElement.dir = "rtl";
      document.documentElement.lang = "ar";
      card.hass = { ...hass, language: "ar" };
    });
  });
  await expect(page.getByText("Museum")).toHaveCount(2);
  await expect(page.locator("canvas")).toBeVisible();
  await expect.poll(() => tiles.some((path) => path.startsWith("/api/map_tiles/raster/1"))).toBeTruthy();
  expect(calls).toEqual(["2025-03-01", "2025-02-28"]);
  await expect(page).toHaveScreenshot("timeline.png");
  await page.getByRole("button", { name: "Sam", exact: true }).click();
  await expect(page.getByText("Trip", { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "All", exact: true }).click();
  await expect(page.getByText("Trip", { exact: true })).toHaveCount(2);
  await page.getByText("Satellite").click();
  await expect.poll(() => tiles.some((path) => path.startsWith("/imagery/"))).toBeTruthy();
  await page.evaluate(() => window.dispatchEvent(new Event("refresh")));
  await expect.poll(() => calls.length).toBe(3);
  await page.getByLabel("Previous day").click();
  await expect(page.getByText("2025-02-27")).toBeVisible();
  expect(calls).toEqual(["2025-03-01", "2025-02-28", "2025-03-01", "2025-02-27"]);
  await page.evaluate(() => window.dispatchEvent(new Event("arabic")));
  await expect(page.getByRole("heading", { name: "سجل المسارات" })).toBeVisible();
  await expect(page.getByRole("button", { name: "تكبير", exact: true })).toBeVisible();
  await expect(page.getByLabel("اليوم السابق")).toHaveCSS("direction", "rtl");
  await expect(page.getByText("2025-02-27")).toBeVisible();
  await page.locator("route-timeline-card").evaluate((card) => {
    card.remove();
  });
  await expect.poll(() => calls.at(-1)).toBe("disconnect");
  expect(errors).toEqual([]);
});
