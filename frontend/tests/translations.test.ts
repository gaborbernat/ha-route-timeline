import { expect, it } from "vitest";

import source from "../../custom_components/route_timeline/strings.json";
import english from "../src/translations/en.json";

// Home Assistant publishes the locale list in frontend/src/translations/translationMetadata.json.
const locales =
  "af ar bg bn bs ca cs cy da de el en en-GB eo es es-419 et eu fa fi fr fy ga gl gsw he hi hr hu hy id is it ja ka ko lb lt lv mk ml ms nb nl nn pl pt pt-BR ro ru sk sl sq sr sr-Latn sv ta te th tr uk ur vi zh-Hans zh-Hant" // codespell:ignore te
    .split(" ");
const integration = import.meta.glob<typeof source>("../../custom_components/route_timeline/translations/*.json", {
  eager: true,
  import: "default",
});
const dashboard = import.meta.glob<typeof english>("../src/translations/*.json", { eager: true, import: "default" });

function shape(messages: object): object {
  return Object.fromEntries(
    Object.entries(messages).map(([key, value]: [string, unknown]): [string, object | string] => {
      if (typeof value === "object" && value !== null) return [key, shape(value)];
      expect(value).toMatch(/\S/);
      return [key, typeof value];
    }),
  );
}

it("ships the English setup strings unchanged", () => {
  expect(integration["../../custom_components/route_timeline/translations/en.json"]).toEqual(source);
});

it.each(locales)("ships complete setup and dashboard translations for %s", (locale) => {
  const setup = integration["../../custom_components/route_timeline/translations/" + locale + ".json"];
  expect(shape(setup)).toEqual(shape(source));
  const { tracks, ...settings } = setup.config.step.user.data;
  expect([tracks, setup.config.step.reconfigure.data]).toEqual([expect.any(String), settings]);
  expect(shape(dashboard["../src/translations/" + locale + ".json"])).toEqual(shape(english));
  const messages = dashboard["../src/translations/" + locale + ".json"];
  // Each placeholder the card fills in survives translation.
  for (const [key, text] of Object.entries(english))
    for (const placeholder of text.match(/\{\w+\}/g) ?? [])
      expect([key, messages[key as keyof typeof english]]).toEqual([key, expect.stringContaining(placeholder)]);
});
