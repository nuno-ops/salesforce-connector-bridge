import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { OwnCrmCard } from "./own-crm-card";
import type { OwnCrmEstimate } from "@/lib/savings/own-crm";

const e: OwnCrmEstimate = {
  verdict: "build", currency: "USD", stayYearly: 39_600, stayBasis: "seats",
  build: { low: 9_000, high: 13_000 }, running: { low: 10_200, high: 10_200 },
  stayTotal: 198_000, buildTotal: { low: 60_000, high: 64_000 }, annual: { low: 26_800, high: 27_600 },
  breakEvenYear: 1, items: [{ label: "The standard CRM", days: 10, size: "medium" }], keepers: ["A customer or partner portal"],
};
const money = (n: number) => `$${n}`;

describe("OwnCrmCard", () => {
  it("shows only the verdict when locked", () => {
    const html = renderToStaticMarkup(createElement(OwnCrmCard, { estimate: e, money, unlocked: false, calendly: "https://calendly.com/x/30min" }));
    expect(html).toContain("A custom CRM could save about $26800 to $27600 a year");
    expect(html).not.toContain("What you&#x27;d rebuild");
  });
  it("shows the breakdown and buttons when unlocked", () => {
    const html = renderToStaticMarkup(createElement(OwnCrmCard, { estimate: e, money, unlocked: true, calendly: "https://calendly.com/x/30min" }));
    expect(html).toContain("Pays for itself in year 1");
    expect(html).toContain("A customer or partner portal");
    expect(html).toContain("utm_content=own-crm-quote");
  });
});
