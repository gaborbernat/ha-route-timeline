import "../src/card";

import { LitElement } from "lit";
import { expect, it } from "vitest";

it("registers the dashboard element", async () => {
  const card = document.createElement("route-timeline-card");
  if (!(card instanceof LitElement)) throw new TypeError("Missing Lit element");
  document.body.append(card);
  await card.updateComplete;
  expect(card.shadowRoot?.textContent).toContain("Route Timeline is under development.");
  card.remove();
});
