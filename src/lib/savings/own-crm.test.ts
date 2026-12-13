import { describe, expect, it } from "vitest";
import type { OrgSnapshot, SnapshotBuildInventory } from "@/lib/salesforce/types";
import { defaultPriceBook } from "./prices";
import { ownCrmEstimate, ownCrmHeadline } from "./own-crm";

const empty: SnapshotBuildInventory = {
  apexClasses: 0,
  apexChars: 0,
  triggers: 0,
  screenFlows: 0,
  otherFlows: 0,
  routingFlows: 0,
  reportsUsed: 0,
  sites: 0,
  visualforcePages: 0,
  lightningComponents: 0,
};

function snap(seats: number, inv: Partial<SnapshotBuildInventory> | null, extra: Partial<OrgSnapshot> = {}): OrgSnapshot {
  return {
    version: 1,
    capturedAt: "2026-12-13T00:00:00Z",
    organization: { id: "00D", name: "Acme", edition: "Enterprise Edition", isSandbox: false, instanceUrl: "https://acme.my.salesforce.com" },
    users: [],
    objectPermissions: [],
    permissionSetAssignments: [],
    oauthTokens: [],
    userLicenses: [{ id: "UL", name: "Salesforce", total: seats, used: seats }],
    packageLicenses: [],
    permissionSetLicenses: [],
    storage: null,
    sandboxes: [],
    buildInventory: inv === null ? null : { ...empty, ...inv },
    warnings: [],
    ...extra,
  };
}

const prices = { ...defaultPriceBook("Enterprise Edition"), currency: "USD" };
const result = { prices, annualSavings: 0 };
const money = (n: number) => `$${Math.round(n).toLocaleString("en-US")}`;

describe("ownCrmEstimate", () => {
  it("favours a custom build for a small org on standard objects", () => {
    const e = ownCrmEstimate(snap(20, { screenFlows: 2, otherFlows: 8, reportsUsed: 20 }, { ownCustomObjects: 5 }), result, null)!;
    expect(e.stayYearly).toBe(20 * 165 * 12);
    expect(e.verdict).toBe("build");
    expect(e.annual.low).toBeGreaterThan(20_000);
    expect(e.annual.high).toBeGreaterThan(e.annual.low);
    expect(e.breakEvenYear).toBe(1);
    expect(ownCrmHeadline(e, money)).toMatch(/^A custom CRM could save about \$[\d,]+ to \$[\d,]+ a year$/);
  });

  it("says stay for a heavily built org", () => {
    const inv = { apexClasses: 388, apexChars: 3_175_376, triggers: 32, screenFlows: 30, otherFlows: 109, routingFlows: 1, reportsUsed: 119, sites: 1 };
    const agents = [{ name: "Voice", type: "ExternalCopilot", active: true }];
    const e = ownCrmEstimate(snap(10, inv, { ownCustomObjects: 55, agents }), result, null)!;
    expect(e.verdict).toBe("stay");
    expect(e.keepers).toEqual(expect.arrayContaining(["1 live Agentforce agent", "Case routing (Omni-Channel)", "A customer or partner portal"]));
    expect(e.items[0].size).toBe("large");
    expect(ownCrmHeadline(e, money)).toMatch(/^Stay on Salesforce/);
  });

  it("compares against the bill after the report's savings", () => {
    const e = ownCrmEstimate(snap(20, {}), { prices, annualSavings: 10_000 }, null)!;
    expect(e.stayYearly).toBe(20 * 165 * 12 - 10_000);
  });

  it("uses the invoices when they're readable", () => {
    const contract = { annualSpend: { amount: 12_000, currency: "USD" } } as never;
    const e = ownCrmEstimate(snap(20, {}), result, contract)!;
    expect(e.stayBasis).toBe("invoices");
    expect(e.stayYearly).toBe(12_000);
  });

  it("shows nothing without an inventory, on a sandbox, or outside USD", () => {
    expect(ownCrmEstimate(snap(20, null), result, null)).toBeNull();
    expect(ownCrmEstimate(snap(20, {}), { ...result, sandbox: true }, null)).toBeNull();
    expect(ownCrmEstimate(snap(20, {}), { prices: { ...prices, currency: "EUR" }, annualSavings: 0 }, null)).toBeNull();
  });
});
