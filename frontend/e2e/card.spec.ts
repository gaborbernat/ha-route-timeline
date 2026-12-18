import { readFileSync } from "node:fs";

import { expect, type Locator, type Page, test as base } from "@playwright/test";

// Each test starts on Sat, Mar 1, 2025 with the card loaded, and checks that it unsubscribed and logged no errors.
const test = base.extend<{ history: { calls: string[]; tiles: string[] } }>({
  history: [
    async ({ page }, use) => {
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      page.on("console", (message) => {
        if (message.type() === "error") errors.push(message.text());
      });
      const renderer = await page.context().newPage();
      await renderer.evaluate(
        async (svg) => {
          const district = new Image();
          district.src = "data:image/svg+xml;base64," + svg;
          await district.decode();
          document.body.append(district);
        },
        readFileSync("e2e/district.svg", "base64"),
      );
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
              body { --ha-font-family-body: Noto; background: #e4ebee; margin:0;height:100vh }
              @media (prefers-color-scheme: dark) {
                body {
                  --primary-text-color: #ebeff5;
                  --secondary-text-color: #b8c0cb;
                  --divider-color: #353b45;
                  --primary-color: #51d5cb;
                  --card-background-color: #1c2026;
                }
              }
            </style>
            <body><script type="module" src="/route_timeline/route-timeline-card.js"></script></body>`,
          });
        if (path.startsWith("/route_timeline/"))
          return route.fulfill({ path: path.replace("/route_timeline/", "dist/"), contentType: "text/javascript" });
        if (path.startsWith("/immich/")) {
          const photo = await renderer.evaluate(
            (hue) => {
              const canvas = document.createElement("canvas");
              canvas.width = canvas.height = 112;
              const context = canvas.getContext("2d");
              if (!context) throw new Error("Missing canvas");
              context.fillStyle = `hsl(${String(hue)} 45% 62%)`;
              context.fillRect(0, 0, 112, 112);
              context.fillStyle = `hsl(${String(hue)} 40% 38%)`;
              context.beginPath();
              context.arc(56, 70, 34, 0, Math.PI * 2);
              context.fill();
              return canvas.toDataURL().split(",")[1];
            },
            Number(path.split("/")[3].slice(1)) * 47,
          );
          return route.fulfill({ contentType: "image/png", body: Buffer.from(photo, "base64") });
        }
        if (path.startsWith("/api/map_tiles/") || path.startsWith("/imagery/")) {
          tiles.push(path);
          if ((request.headers()["x-map-tiles-token"] === "synthetic") !== path.startsWith("/api/"))
            errors.push("Unexpected tile headers");
          const tile = await renderer.evaluate(([zoom, column, row]) => {
            const canvas = document.createElement("canvas");
            canvas.width = canvas.height = 512;
            const context = canvas.getContext("2d");
            if (!context) throw new Error("Missing canvas");
            context.fillStyle = "#eeece7";
            context.fillRect(0, 0, 512, 512);
            const scale = 2 ** (15 - zoom);
            context.drawImage(
              document.images[0],
              (column * scale - 16566 + 4) * 512,
              (row * scale - 16290 + 2) * 512,
              512 * scale,
              512 * scale,
              0,
              0,
              512,
              512,
            );
            return canvas.toDataURL().split(",")[1];
          }, path.replace(".png", "").split("/").slice(-3).map(Number));
          return route.fulfill({ contentType: "image/png", body: Buffer.from(tile, "base64") });
        }
        errors.push(path);
        return route.abort();
      });
      await page.exposeFunction("record", (message: string) => calls.push(message));
      await page.clock.setFixedTime(new Date("2025-03-01T12:00:00Z"));
      await page.goto("https://example.test/");
      await page.evaluate(async (grouped) => {
        await customElements.whenDefined("route-timeline-card");
        const record = (window as Window & typeof globalThis & { record: (value: string) => void }).record;
        const card = document.createElement("route-timeline-card") as HTMLElement & {
          layout: string;
          setConfig(config: unknown): void;
          hass: unknown;
        };
        card.layout = "panel";
        card.setConfig({
          group_by_tracker: grouped,
          show_zones: true,
          reverse_timeline_order: true,
          satellite_tile_url: "https://example.test/imagery/{z}/{x}/{y}.png",
          satellite_attribution: "Synthetic tiles",
        });
        function position([east, south]: number[]) {
          return [
            ((16566 + east / 256) / 32768) * 360 - 180,
            (Math.atan(Math.sinh(Math.PI * (1 - (2 * (16290 + south / 256)) / 32768))) * 180) / Math.PI,
          ];
        }
        // Recorded once a minute with 10 m accuracy.
        function recorded(points: number[][]) {
          return {
            path: points.map(position),
            times: points.map((_, index) => (index ? 60 : 0)),
            accuracy: points.map(() => 10),
          };
        }
        const museum = [520, 164];
        const station = [132, 342];
        const arcade = [220, 84];
        const garden = [510, 52];
        const [longitude, latitude] = position(museum);
        const [gardenLon, gardenLat] = position(garden);
        const [arcadeLon, arcadeLat] = position(arcade);
        const hass = {
          connected: true,
          themes: { darkMode: matchMedia("(prefers-color-scheme: dark)").matches },
          states: {
            "zone.gallery": { attributes: { latitude, longitude, radius: 150 } },
            "person.demo": { attributes: { friendly_name: "Sam", longitude: gardenLon, latitude: gardenLat } },
            "device_tracker.demo_van": {
              attributes: { friendly_name: "River", longitude: arcadeLon, latitude: arcadeLat },
            },
          },
          config: { time_zone: "UTC", unit_system: { length: "km" }, components: ["route_timeline", "immich"] },
          connection: {
            subscribeMessage: (callback: (date: string) => void) => {
              window.addEventListener("refresh", () => {
                callback("*");
              });
              return Promise.resolve(() => {
                record("disconnect");
                return Promise.resolve();
              });
            },
          },
          callWS: ({ date, type, start, end }: { date: string; type: string; start: string; end: string }) => {
            if (type === "map_tiles/access_token") return Promise.resolve({ token: "synthetic" });
            if (type === "route_timeline/photos") {
              const taken = Date.parse("2025-03-01T09:20Z") / 1000;
              return Promise.resolve({
                photos: Array.from({ length: 5 }, (_, index) => ({
                  id: "p" + String(index),
                  taken: taken + index * 300,
                  video: index === 2,
                  link: "https://photos.example.test/photos/p" + String(index),
                  thumbnail: "/immich/owner/p" + String(index) + "/thumbnail/image/jpeg",
                })),
              });
            }
            if (type === "route_timeline/bounds") return Promise.resolve({ earliest: "2025-02-01" });
            if (type === "route_timeline/summary")
              return Promise.resolve({
                "2025-02-28": { "device_tracker.demo_van": { distance_m: 3200, trips: 1, stays: 1 } },
                "2025-03-01": { "person.demo": { distance_m: 2990, trips: 2, stays: 2 } },
              });
            if (type === "route_timeline/days") {
              const days: string[] = [];
              for (let day = new Date(end); day >= new Date(start); day.setUTCDate(day.getUTCDate() - 1))
                days.push(day.toISOString().slice(0, 10));
              return Object.fromEntries(days.map((day) => [day, tracks(day)]));
            }
            return tracks(date);
          },
        };
        function tracks(date: string) {
          record(date);
          const start = Date.parse(date + "T09:00Z") / 1000;
          if (date !== "2025-03-01")
            return {
              "device_tracker.demo_van": [
                {
                  start,
                  end: start + 1800,
                  activity: null,
                  distance_m: 3200,
                  ...recorded([garden, [541, 111], [520, 164], [490, 241], [450, 338], [555, 378]]),
                },
                {
                  start: start + 1800,
                  end: start + 7200,
                  center: position([555, 378]),
                  zone: "City Library",
                  place: null,
                },
              ],
            };
          return {
            "person.demo": [
              {
                start,
                end: start + 840,
                activity: "Bike",
                distance_m: 2350,
                ...recorded([station, [111, 244], [167, 234], [227, 227], [330, 164], museum]),
              },
              { start: start + 840, end: start + 3240, center: position(museum), zone: "Museum", place: null },
              {
                start: start + 3240,
                end: start + 3840,
                activity: "Walking",
                distance_m: 640,
                ...recorded([museum, [541, 111], garden]),
              },
              {
                start: start + 3840,
                end: start + 8100,
                center: position(garden),
                zone: "Botanic Gardens",
                place: null,
              },
            ],
            "device_tracker.demo_van": [
              {
                start: start - 3600,
                end: start - 2700,
                center: position([55, 374]),
                place: "Station Café",
                zone: null,
                charging_s: 840,
                charged_kwh: 7.4,
                battery: [52, 63],
              },
              {
                start: start - 2700,
                end: start - 2100,
                activity: "Driving",
                distance_m: 2810,
                energy_kwh: 0.5,
                battery: [63, 62],
                odometer_m: 2896,
                ...recorded([
                  [55, 374],
                  [132, 342],
                  [171, 328],
                  [288, 303],
                  [359, 303],
                  [378, 243],
                  [403, 191],
                  [422, 164],
                  [441, 111],
                  [358, 111],
                  arcade,
                ]),
              },
              { start: start - 2100, end: start + 300, center: position(arcade), zone: "The Arcade", place: null },
            ],
          };
        }
        card.hass = hass;
        document.body.append(card);
        window.addEventListener("arabic", () => {
          document.documentElement.dir = "rtl";
          document.documentElement.lang = "ar";
          card.hass = { ...hass, language: "ar" };
        });
      }, test.info().project.name.startsWith("grouped-"));
      await expect(page.getByText("Museum")).toHaveCount(1);
      await expect(page.locator("canvas")).toBeVisible();
      await expect.poll(() => tiles.some((path) => path.startsWith("/api/map_tiles/raster/1"))).toBeTruthy();
      expect(calls).toEqual(["2025-03-01"]);
      await page.evaluate(() => document.fonts.ready);
      await use({ calls, tiles });
      await page.locator("route-timeline-card").evaluate((card) => {
        card.remove();
      });
      await expect.poll(() => calls.at(-1)).toBe("disconnect");
      await page.unrouteAll({ behavior: "wait" });
      expect(errors).toEqual([]);
    },
    { auto: true },
  ],
});

async function twoDays(page: Page) {
  await page.getByRole("button", { name: /^Date, / }).click();
  await page
    .getByRole("dialog", { name: "Date" })
    .getByRole("group", { name: "Range" })
    .getByRole("button", { name: "Custom range" })
    .click();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: /^Date, / })).toContainText("Feb 28 – Mar 1, 2025");
}

test("browse synthetic history", async ({ page }) => {
  await expect(page.getByLabel("Next day")).toBeDisabled();
  await page.getByRole("button", { name: /^Date, / }).click();
  const month = page.getByRole("dialog", { name: "Date" });
  await expect(month.getByRole("button", { name: "Fri, Feb 28, 2025, 3.2 km" })).toBeVisible();
  await expect(month.getByRole("button", { name: "Sun, Mar 2, 2025" })).toHaveCount(0);
  if (test.info().project.name.startsWith("phone-"))
    await expect(page.locator("route-timeline-card")).toHaveScreenshot("month.png");
  await expect(month.getByRole("link", { name: "Import older history…" })).toHaveCount(0);
  await month.getByRole("button", { name: "Previous month" }).click();
  await expect(month.getByRole("link", { name: "Import older history…" })).toBeVisible();
  await expect(month.getByRole("button", { name: "Previous month" })).toBeDisabled();
  await page.keyboard.press("Escape");
  const phone = test.info().project.name.startsWith("phone-");
  // The tools come first, then the dates, and the map after the timeline.
  await page.getByRole("button", { name: "More options" }).focus();
  for (const name of ["Map", "Route timeline", "Previous day"]) {
    await page.keyboard.press("Tab");
    await expect(page.getByRole("button", { name, exact: true })).toBeFocused();
  }
  // A narrow card has room for the day's farthest distance alone; a grouped list shows it per group instead.
  if (!test.info().project.name.startsWith("grouped-")) {
    await expect(page.locator(".distances .largest")).toBeVisible({ visible: phone });
    await expect(page.locator(".distances .tracker").first()).toBeVisible({ visible: !phone });
  }
  const card = page.locator("route-timeline-card");
  if (phone) await expect(card).toHaveScreenshot("timeline.png");
  for (const [name, row] of [
    ["photos", page.getByRole("button", { name: /Museum/ })],
    ["charge", page.getByRole("button", { name: /Station Café/ })],
    ["drive", page.getByRole("button", { name: /Driving/ })],
  ] as const) {
    await row.click();
    await expect(page.locator(".details")).toBeVisible();
    await expect(page.locator(".details")).toHaveScreenshot(name + ".png");
    await row.click();
  }
  await expect(page.locator(".details")).toHaveCount(0);
});

test("picks a custom range with day headers that stay in view", async ({ page, history: { calls } }) => {
  const month = page.getByRole("dialog", { name: "Date" });
  const phone = test.info().project.name.startsWith("phone-");
  const card = page.locator("route-timeline-card");
  // The calendar's footer picks a range; Custom grows one day by the day before and shows the fields.
  const dates = page.getByRole("button", { name: /^Date, / });
  const presets = month.getByRole("group", { name: "Range" });
  await dates.click();
  await presets.getByRole("button", { name: "Custom range" }).click();
  await expect(presets.getByRole("button", { name: "Custom range" })).toHaveAttribute("aria-pressed", "true");
  await expect(month.getByLabel("Start date")).toHaveValue("2025-02-28");
  await expect(month.getByLabel("End date")).toHaveValue("2025-03-01");
  if (phone) await expect(card).toHaveScreenshot("custom.png");
  await page.keyboard.press("Escape");
  await expect(dates).toContainText("Feb 28 – Mar 1, 2025");
  await expect(page.getByText("City Library")).toBeVisible();
  expect(calls).toEqual(["2025-03-01", "2025-02-28"]);
  // Day headers stay in view, and a row scrolled into view lands below them.
  const header = page.locator("section summary").first();
  expect(await header.evaluate((summary) => getComputedStyle(summary).position)).toBe("sticky");
  const padding = await page
    .locator("section")
    .first()
    .evaluate((list) => parseFloat(getComputedStyle(list).scrollPaddingTop));
  expect(padding).toBeGreaterThanOrEqual((await header.boundingBox())?.height ?? Infinity);
  if (!phone) await expect(card).toHaveScreenshot("timeline.png");
});

test("shows the summary, a selected stop and one tracker", async ({ page }) => {
  await twoDays(page);
  const phone = test.info().project.name.startsWith("phone-");
  const card = page.locator("route-timeline-card");
  const summary = page.getByRole("button", { name: "Summary" });
  await summary.click();
  await expect(page.locator(".totals").first()).toBeVisible();
  if (phone) await expect(card).toHaveScreenshot("summary.png");
  await summary.click();
  await page
    .getByRole("button", { name: /Museum/ })
    .first()
    .click();
  await expect(page.locator(".details").first()).toBeVisible();
  if (phone) await expect(card).toHaveScreenshot("selected.png");
  await page
    .getByRole("button", { name: /Museum/ })
    .first()
    .click();
  await page.getByRole("button", { name: "Sam", exact: true }).click();
  await expect(page.getByText("Trip", { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "All", exact: true }).click();
  await expect(page.getByText("Trip", { exact: true })).toHaveCount(1);
});

test("switches map layers and exports the shown days", async ({ page, history: { tiles } }) => {
  await twoDays(page);
  const phone = test.info().project.name.startsWith("phone-");
  const options = page.getByRole("button", { name: "More options" });
  await options.click();
  if (phone) await expect(page.locator("route-timeline-card")).toHaveScreenshot("menu.png");
  await page.getByRole("button", { name: "Satellite" }).click();
  await expect.poll(() => tiles.some((path) => path.startsWith("/imagery/"))).toBeTruthy();
  await page.getByRole("button", { name: "Heatmap" }).click();
  await expect(page.getByRole("button", { name: "Heatmap" })).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "GPS points" }).click();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("group", { name: "Map layers" })).toHaveCount(0);
  await expect(options).toBeFocused();
  if (phone) await expect(page.locator("route-timeline-map")).toHaveScreenshot("layers.png");
  await options.click();
  for (const name of ["Satellite", "Heatmap", "GPS points"]) await page.getByRole("button", { name }).click();
  await expect(page.getByRole("group", { name: "Export 2 days" })).toBeVisible();
  const saving = page.waitForEvent("download");
  await page.getByRole("button", { name: "GPX" }).click();
  const saved = await saving;
  expect(saved.suggestedFilename()).toBe("route-timeline-2025-02-28_2025-03-01.gpx");
  const gpx = readFileSync(await saved.path(), "utf8");
  const parsed = await page.evaluate((text) => {
    const document = new DOMParser().parseFromString(text, "application/xml");
    return {
      error: document.querySelector("parsererror")?.textContent,
      creator: document.documentElement.getAttribute("creator"),
      tracks: document.getElementsByTagName("trk").length,
      first: document.querySelector("trkpt > time")?.textContent,
      ele: document.getElementsByTagName("ele").length,
      stop: [...document.querySelectorAll("wpt")].map((point) => point.querySelector("desc")?.textContent)[0],
    };
  }, gpx);
  expect(parsed).toMatchObject({ creator: "Route Timeline", tracks: 4, ele: 0, stop: "River" });
  expect(parsed.error).toBeUndefined();
  expect(parsed.first).toMatch(/^2025-0[23]-\d\dT\d\d:\d\d:00\.000Z$/);
  await options.click();
  const exporting = page.waitForEvent("download");
  await page.getByRole("button", { name: "GeoJSON" }).click();
  const geojson = await exporting;
  expect(geojson.suggestedFilename()).toBe("route-timeline-2025-02-28_2025-03-01.geojson");
  const { features } = JSON.parse(readFileSync(await geojson.path(), "utf8")) as {
    features: { properties: { name: string; desc: string; start: string } }[];
  };
  const starts = features.map(({ properties }) => properties.start);
  expect(starts).toEqual(starts.toSorted());
  expect(features.every(({ properties }) => properties.name && properties.desc)).toBe(true);
});

test("refreshes and moves through days and ranges", async ({ page, history: { calls } }) => {
  await twoDays(page);
  const month = page.getByRole("dialog", { name: "Date" });
  const dates = page.getByRole("button", { name: /^Date, / });
  const presets = month.getByRole("group", { name: "Range" });
  await page.evaluate(() => window.dispatchEvent(new Event("refresh")));
  await expect.poll(() => calls.length).toBe(4);
  // The arrow moves a two-day range by two days.
  await page.getByLabel("Previous day").click();
  await expect(page.locator('time[datetime="2025-02-26"]')).toBeVisible();
  expect(calls).toEqual(["2025-03-01", "2025-02-28", "2025-03-01", "2025-02-28", "2025-02-27", "2025-02-26"]);
  await dates.click();
  await month.getByLabel("Start date").fill("2025-02-24");
  await page.keyboard.press("Enter");
  await expect(page.locator("section details")).toHaveCount(4);
  await month.getByLabel("End date").fill("2025-02-26");
  await page.keyboard.press("Enter");
  await expect(page.locator("section details")).toHaveCount(3);
  // Picking a day in the grid goes back to one day, which has no day header.
  await month.getByRole("button", { name: /^Wed, Feb 26, 2025/ }).click();
  await expect(dates).toContainText("Feb 26, 2025");
  await expect(page.locator("section details")).toHaveCount(0);
  const timeline = page.locator("section").first();
  await timeline.dispatchEvent("touchstart", { touches: [{ identifier: 0, clientX: 200, clientY: 300 }] });
  await timeline.dispatchEvent("touchend", { changedTouches: [{ identifier: 0, clientX: 100, clientY: 310 }] });
  await expect(page.getByRole("button", { name: /^Date, / })).toContainText("Feb 27, 2025");
  for (const [days, name, first] of [
    [7, "Last 7 days", "Feb 23"],
    [30, "Last 30 days", "Jan 31"],
  ] as const) {
    await dates.click();
    await presets.getByRole("button", { name }).click();
    await expect(month).toHaveCount(0);
    await expect(page.locator("section details")).toHaveCount(days);
    await expect(dates).toContainText(first + " – Mar 1, 2025");
  }
  await dates.click();
  await expect(presets.getByRole("button", { name: "Last 30 days" })).toHaveAttribute("aria-pressed", "true");
  await month.getByRole("button", { name: /^Sat, Mar 1, 2025/ }).click();
  await expect(page.locator("section details")).toHaveCount(0);
});

test("changes the card for one viewer in its settings", async ({ page }) => {
  const card = page.locator("route-timeline-card");
  const options = page.getByRole("button", { name: "More options" });
  // Settings… opens a modal panel for this viewer alone; the keyboard reaches every box and Escape returns to ⋮.
  const grouped = test.info().project.name.startsWith("grouped-");
  await options.click();
  await page.getByRole("button", { name: "Settings…" }).click();
  const settings = page.getByRole("dialog", { name: "Card settings" });
  await expect(settings.getByRole("checkbox", { name: "Summary" })).toBeFocused();
  // The buttons stay in reach below the boxes, however short the screen.
  const size = page.viewportSize();
  await page.setViewportSize({ width: 360, height: 480 });
  const bottom = async (element: Locator) => {
    const box = await element.boundingBox();
    return box ? box.y + box.height : Infinity;
  };
  expect(await bottom(settings.getByRole("button", { name: "Close" }))).toBeLessThanOrEqual(await bottom(settings));
  // The last box scrolls clear of the buttons.
  const last = settings.getByRole("checkbox", { name: "River" });
  await last.scrollIntoViewIfNeeded();
  const footer = await settings.locator("footer").boundingBox();
  expect(await bottom(last)).toBeLessThanOrEqual(footer?.y ?? 0);
  if (size) await page.setViewportSize(size);
  if (!grouped) await expect(page).toHaveScreenshot("settings.png");
  await settings.getByRole("checkbox", { name: "River" }).focus();
  await page.keyboard.press("Space");
  await expect(page.getByRole("button", { name: "River", exact: true })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(settings).toHaveCount(0);
  await expect(options).toBeFocused();
  if (!grouped) await expect(card).toHaveScreenshot("hidden.png");
  await options.click();
  await page.getByRole("button", { name: "Settings…" }).click();
  await settings.getByRole("button", { name: "Reset to dashboard defaults" }).click();
  await settings.getByRole("button", { name: "Close" }).click();
  await expect(page.getByRole("button", { name: "River", exact: true })).toBeVisible();
});

test("reads right to left in Arabic", async ({ page }) => {
  await page.evaluate(() => window.dispatchEvent(new Event("arabic")));
  await expect(page.getByRole("heading", { name: "سجل المسارات" })).toBeVisible();
  await expect(page.getByRole("button", { name: "تكبير", exact: true })).toBeVisible();
  await expect(page.getByLabel("اليوم السابق")).toHaveCSS("direction", "rtl");
  await expect(page.getByRole("button", { name: /^تاريخ, / })).toBeVisible();
  await page.getByRole("button", { name: "خيارات إضافية" }).click();
  await page.getByRole("button", { name: "الإعدادات…" }).click();
  await expect(page.getByRole("dialog", { name: "إعدادات البطاقة" })).toHaveCSS("direction", "rtl");
  if (test.info().project.name.startsWith("phone-")) await expect(page).toHaveScreenshot("settings-rtl.png");
  await page.keyboard.press("Escape");
});

base("sets what every viewer starts with in the card editor", async ({ page }) => {
  await page.route("**/*", (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/")
      return route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><body><script type="module" src="/route_timeline/route-timeline-card.js"></script></body>`,
      });
    if (path.startsWith("/route_timeline/"))
      return route.fulfill({ path: path.replace("/route_timeline/", "dist/"), contentType: "text/javascript" });
    return route.abort();
  });
  await page.goto("https://example.test/");
  // Home Assistant draws the form; this stand-in draws each switch of the schema as a checkbox, as ha-form would.
  const changed = await page.evaluate(async () => {
    interface Field {
      name?: string;
      title?: string;
      label?: string;
      selector?: { boolean?: object };
      schema?: Field[];
    }
    customElements.define(
      "ha-form",
      class extends HTMLElement {
        schema: Field[] = [];
        data: Record<string, unknown> = {};
        connectedCallback() {
          const add = (fields: Field[], parent: HTMLElement) => {
            for (const field of fields) {
              if (field.schema) {
                const group = document.createElement("fieldset");
                group.append(Object.assign(document.createElement("legend"), { textContent: field.title }));
                parent.append(group);
                add(field.schema, group);
              } else if (field.selector?.boolean && field.name) {
                const name = field.name;
                const box = Object.assign(document.createElement("input"), {
                  type: "checkbox",
                  checked: this.data[name] === true,
                });
                box.addEventListener("change", () => {
                  this.dispatchEvent(new CustomEvent("value-changed", { detail: { value: { [name]: box.checked } } }));
                });
                const label = document.createElement("label");
                label.append(box, field.label ?? name);
                parent.append(label);
              }
            }
          };
          add(this.schema, this);
        }
      },
    );
    await customElements.whenDefined("route-timeline-card");
    const editor = document.createElement("route-timeline-editor") as HTMLElement & {
      setConfig(config: object): void;
    };
    editor.setConfig({ show_heatmap: false });
    const changes: unknown[] = [];
    editor.addEventListener("config-changed", (event) => changes.push((event as CustomEvent).detail));
    document.body.append(editor);
    (window as Window & typeof globalThis & { changes: unknown[] }).changes = changes;
    return changes;
  });
  expect(changed).toEqual([]);
  const list = page.getByRole("group", { name: "List" });
  await expect(list.getByRole("checkbox")).toHaveCount(4);
  await expect(page.getByRole("group", { name: "Map" }).getByRole("checkbox", { name: "Heatmap" })).not.toBeChecked();
  await page.getByRole("checkbox", { name: "Export" }).focus();
  await page.keyboard.press("Space");
  await expect
    .poll(() => page.evaluate(() => (window as Window & typeof globalThis & { changes: unknown[] }).changes))
    .toEqual([{ config: { show_heatmap: false, show_export: false } }]);
});
