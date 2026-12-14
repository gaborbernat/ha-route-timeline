import { expect, it } from "vitest";
import type { LitElement } from "lit";
import "../src/card";

it("registers the dashboard element", async () => {
  const card = document.createElement("route-timeline-card") as LitElement;
  document.body.append(card);
  await card.updateComplete;
  expect(card.shadowRoot?.textContent).toContain("Route Timeline is under development.");
  card.remove();
});
