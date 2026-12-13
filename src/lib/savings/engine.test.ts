import { describe, expect, it } from "vitest";
import type { OrgSnapshot, SnapshotUser } from "@/lib/salesforce/types";
import { computeSavings, reportRecommendations, toOtherOrg } from "./engine";
import { defaultPriceBook, effectivePriceBook, type PriceBook } from "./prices";

const NOW = new Date("2026-10-01T00:00:00Z");
const daysAgo = (n: number) =>
  new Date(NOW.getTime() - n * 86_400_000).toISOString();

function user(id: string, overrides: Partial<SnapshotUser> = {}): SnapshotUser {
  return {
    id,
    name: `User ${id}`,
    username: `${id}@example.com`,
    email: `${id}@example.com`,
    userType: "Standard",
    profileId: "SALES",
    profileName: "Sales User",
    licenseName: "Salesforce",
    lastLoginDate: daysAgo(1),
    createdDate: daysAgo(400),
    ...overrides,
  };
}

function snapshot(overrides: Partial<OrgSnapshot> = {}): OrgSnapshot {
  return {
    version: 1,
    capturedAt: NOW.toISOString(),
    organization: {
      id: "00D000000000001AAA",
      name: "Acme",
      edition: "Enterprise Edition",
      isSandbox: false,
      instanceUrl: "https://acme.my.salesforce.com",
    },
    users: [],
    objectPermissions: [
      // The "SALES" profile can read Opportunities; "SUPPORT_LITE" has nothing on CRM objects.
      {
        parentId: "PS_SALES_PROFILE",
        profileId: "SALES",
        sobjectType: "Opportunity",
        read: true,
        create: true,
        edit: true,
        delete: false,
      },
      {
        parentId: "PS_LITE_PROFILE",
        profileId: "SUPPORT_LITE",
        sobjectType: "Case",
        read: false,
        create: false,
        edit: false,
        delete: false,
      },
      {
        parentId: "PS_CASE_ACCESS",
        profileId: null,
        sobjectType: "Case",
        read: true,
        create: false,
        edit: false,
        delete: false,
      },
    ],
    permissionSetAssignments: [],
    oauthTokens: [],
    userLicenses: [],
    packageLicenses: [],
    permissionSetLicenses: [],
    storage: {
      dataMaxMB: 1000,
      dataRemainingMB: 900,
      fileMaxMB: 1000,
      fileRemainingMB: 900,
    },
    sandboxes: [],
    metrics: { leadsByMonth: [], opportunitiesByMonth: [] },
    warnings: [],
    ...overrides,
  };
}

const prices: PriceBook = defaultPriceBook("Enterprise Edition");

describe("defaultPriceBook", () => {
  it("uses the edition list price", () => {
    expect(defaultPriceBook("Enterprise Edition").fullMonthly).toBe(165);
    expect(defaultPriceBook("Unlimited Edition").fullMonthly).toBe(330);
    expect(defaultPriceBook("Professional Edition").fullMonthly).toBe(100);
    expect(defaultPriceBook("Base Edition").fullMonthly).toBe(25);
    expect(defaultPriceBook("Developer Edition").fullMonthly).toBe(100);
  });
});

describe("computeSavings", () => {
  it("returns zero for a healthy org", () => {
    const result = computeSavings(
      snapshot({ users: [user("a"), user("b")] }),
      prices,
      { now: NOW },
    );
    expect(result.annualSavings).toBe(0);
    expect(result.recommendations).toEqual([]);
  });

  it("flags users who never logged in or are past the inactivity threshold", () => {
    const result = computeSavings(
      snapshot({
        users: [
          user("never", { lastLoginDate: null }),
          user("stale", { lastLoginDate: daysAgo(45) }),
          user("old", { lastLoginDate: daysAgo(200) }),
          user("fresh", { lastLoginDate: daysAgo(3) }),
        ],
      }),
      prices,
      { now: NOW },
    );
    expect(result.users.inactive.map((u) => u.id)).toEqual([
      "never",
      "stale",
      "old",
    ]);
    expect(
      result.users.inactive.find((u) => u.id === "stale")?.confidence,
    ).toBe("medium");
    expect(result.users.inactive.find((u) => u.id === "old")?.confidence).toBe(
      "high",
    );
    expect(result.byCategory.inactive_users).toBe(3 * 165 * 12);
  });

  it("does not flag brand-new users who haven't logged in yet", () => {
    const result = computeSavings(
      snapshot({
        users: [user("new", { lastLoginDate: null, createdDate: daysAgo(5) })],
      }),
      prices,
      { now: NOW },
    );
    expect(result.users.inactive).toEqual([]);
  });

  it("ignores users on licenses it can't price", () => {
    const result = computeSavings(
      snapshot({
        users: [
          user("chatter", { licenseName: "Chatter Free", lastLoginDate: null }),
        ],
      }),
      prices,
      { now: NOW },
    );
    expect(result.annualSavings).toBe(0);
  });

  it("prices inactive Platform users at the Platform price", () => {
    const result = computeSavings(
      snapshot({
        users: [
          user("p", {
            licenseName: "Salesforce Platform",
            lastLoginDate: null,
          }),
        ],
      }),
      prices,
      { now: NOW },
    );
    expect(result.byCategory.inactive_users).toBe(25 * 12);
  });

  it("finds integration users and caps savings at the free Integration licenses", () => {
    const tokens = (userId: string) => [
      {
        id: `${userId}-1`,
        appName: "MuleSoft",
        userId,
        useCount: 5000,
        lastUsedDate: daysAgo(1),
      },
      {
        id: `${userId}-2`,
        appName: "Zapier",
        userId,
        useCount: 10,
        lastUsedDate: daysAgo(1),
      },
    ];
    const result = computeSavings(
      snapshot({
        users: [user("i1"), user("i2"), user("human"), user("rep")],
        oauthTokens: [
          ...tokens("i1"),
          ...tokens("i2"),
          // People using per-person tools heavily (chat, dialer, mobile) aren't integrations.
          ...["human", "rep"].flatMap((userId) =>
            ["Slack", "JustCall SoftPhone Dialer", "Salesforce for iOS"].map((appName) => ({
              id: `${userId}-${appName}`,
              appName,
              userId,
              useCount: 9000,
              lastUsedDate: daysAgo(1),
            })),
          ),
        ],
        userLicenses: [
          { id: "L1", name: "Salesforce Integration", total: 5, used: 4 },
        ],
      }),
      prices,
      { now: NOW },
    );
    expect(result.users.integration.map((u) => u.id).sort()).toEqual([
      "i1",
      "i2",
    ]);
    expect(
      result.users.integration.filter((u) => u.annualSavings > 0),
    ).toHaveLength(1);
    expect(result.byCategory.integration_users).toBe(165 * 12);
  });

  it("only counts accounts no person uses, and unrecognised apps only when one or two accounts use them", () => {
    const token = (userId: string, appName: string, useCount = 20_000) => ({ id: `${userId}-${appName}`, appName, userId, useCount, lastUsedDate: daysAgo(1) });
    const result = computeSavings(
      snapshot({
        users: [user("admin"), user("connector"), user("bot")],
        oauthTokens: [
          // An admin whose login also runs a connector still needs the seat.
          token("admin", "Windsor Connector"),
          token("admin", "Slack", 50),
          token("connector", "Windsor Connector"),
          token("bot", "Fivetran"),
        ],
        userLicenses: [{ id: "L1", name: "Salesforce Integration", total: 5, used: 0 }],
      }),
      prices,
      { now: NOW },
    );
    expect(result.users.integration.map((u) => u.id).sort()).toEqual(["bot", "connector"]);
    const rec = result.recommendations.find((r) => r.category === "integration_users");
    expect(rec?.title).toBe("Move 2 integration users to a free Integration license");
  });

  it("treats integration savings as advisory when no Integration licenses exist", () => {
    const result = computeSavings(
      snapshot({ users: [user("x", { username: "api.user@acme.com" })] }),
      prices,
      { now: NOW },
    );
    const rec = result.recommendations.find(
      (r) => r.category === "integration_users",
    );
    expect(rec?.advisory).toBe(true);
    expect(result.annualSavings).toBe(0);
  });

  it("finds full-license users with no read access to Opportunity, Lead or Case", () => {
    const result = computeSavings(
      snapshot({
        users: [
          user("sales"),
          user("lite", { profileId: "SUPPORT_LITE" }),
          user("lite-with-ps", { profileId: "SUPPORT_LITE" }),
        ],
        permissionSetAssignments: [
          { assigneeId: "lite-with-ps", permissionSetId: "PS_CASE_ACCESS" },
        ],
      }),
      prices,
      { now: NOW },
    );
    expect(result.users.platform.map((u) => u.id)).toEqual(["lite"]);
    // No Lightning usage, so we can't see their custom objects: priced at Platform Plus (4 x $25).
    expect(result.byCategory.platform_licenses).toBe((165 - 100) * 12);
  });

  it("skips platform eligibility when permissions couldn't be read", () => {
    const result = computeSavings(
      snapshot({
        users: [user("lite", { profileId: "SUPPORT_LITE" })],
        objectPermissions: [],
      }),
      prices,
      { now: NOW },
    );
    expect(result.users.platform).toEqual([]);
    expect(result.notes.join(" ")).toMatch(
      /Platform license eligibility was skipped/,
    );
  });

  it("puts each user in only one bucket", () => {
    const result = computeSavings(
      snapshot({
        users: [
          user("dup", {
            profileId: "SUPPORT_LITE",
            lastLoginDate: null,
            username: "integration@acme.com",
          }),
        ],
        userLicenses: [
          { id: "L1", name: "Salesforce Integration", total: 5, used: 0 },
        ],
      }),
      prices,
      { now: NOW },
    );
    expect(result.users.inactive).toHaveLength(1);
    expect(result.users.integration).toHaveLength(0);
    expect(result.users.platform).toHaveLength(0);
    expect(result.annualSavings).toBe(165 * 12);
  });

  it("counts unassigned seats", () => {
    const result = computeSavings(
      snapshot({
        userLicenses: [{ id: "L", name: "Salesforce", total: 50, used: 45 }],
      }),
      prices,
      { now: NOW },
    );
    expect(result.byCategory.unused_seats).toBe(5 * 165 * 12);
  });

  it("only prices extra full sandboxes when a sandbox price is known", () => {
    const sandboxes = [
      { name: "uat", licenseType: "FULL", description: null },
      { name: "perf", licenseType: "FULL", description: null },
      { name: "dev", licenseType: "DEVELOPER", description: null },
    ];
    const advisory = computeSavings(snapshot({ sandboxes }), prices, {
      now: NOW,
    });
    expect(advisory.sandboxes).toEqual({
      full: 2,
      partial: 0,
      developer: 1,
      total: 3,
    });
    expect(advisory.recommendations[0]).toMatchObject({
      category: "sandboxes",
      advisory: true,
      annualSavings: 0,
    });

    const priced = computeSavings(
      snapshot({ sandboxes }),
      { ...prices, fullSandboxMonthly: 4000 },
      { now: NOW },
    );
    expect(priced.byCategory.sandboxes).toBe(4000 * 12);
  });

  it("warns about storage above 75% without inventing a dollar figure", () => {
    const result = computeSavings(
      snapshot({
        storage: {
          dataMaxMB: 1000,
          dataRemainingMB: 50,
          fileMaxMB: 1000,
          fileRemainingMB: 900,
        },
      }),
      prices,
      { now: NOW },
    );
    expect(result.recommendations[0]).toMatchObject({
      category: "storage",
      advisory: true,
      annualSavings: 0,
      confidence: "high",
    });
    expect(result.storage?.dataUsedPct).toBeCloseTo(0.95);
  });

  it("uses custom prices", () => {
    const result = computeSavings(
      snapshot({ users: [user("never", { lastLoginDate: null })] }),
      { ...prices, fullMonthly: 120, source: "manual" },
      { now: NOW },
    );
    expect(result.annualSavings).toBe(1440);
    expect(result.monthlySavings).toBe(120);
  });

  it("sorts recommendations by savings", () => {
    const result = computeSavings(
      snapshot({
        users: [user("never", { lastLoginDate: null })],
        userLicenses: [{ id: "L", name: "Salesforce", total: 20, used: 10 }],
        packageLicenses: [
          {
            id: "P",
            namespace: "dsfs",
            status: "Active",
            allowed: 10,
            used: 2,
          },
        ],
      }),
      prices,
      // No list prices, so the package seats stay as unpriced advice.
      { now: NOW, listPrices: {} },
    );
    expect(result.recommendations.map((r) => r.category)).toEqual([
      "unused_seats",
      "inactive_users",
      "package_licenses",
    ]);
  });
});

describe("view-only users", () => {
  const activity = (byUser: Record<string, number>) => ({
    objects: ["Account", "Opportunity"],
    byUser,
    windowDays: 90,
  });

  it("flags full-license users who log in but never create or edit records", () => {
    const result = computeSavings(
      snapshot({
        users: [
          user("busy"),
          user("viewer"),
          user("admin", { profileName: "System Administrator" }),
          user("newbie", { createdDate: daysAgo(20) }),
          user("platform", { licenseName: "Salesforce Platform" }),
          user("gone", { lastLoginDate: null }),
        ],
        writeActivity: activity({ busy: 12 }),
      }),
      prices,
      { now: NOW },
    );
    expect(result.users.viewOnly.map((u) => u.id)).toEqual(["viewer"]);
    expect(result.users.inactive.map((u) => u.id)).toEqual(["gone"]);
    expect(result.byCategory.view_only_users).toBe((165 - 100) * 12);
    expect(
      result.recommendations.find((r) => r.category === "view_only_users"),
    ).toMatchObject({ confidence: "low", advisory: false });
  });

  it("skips the check, with a note, when activity wasn't collected", () => {
    const missing = computeSavings(
      snapshot({ users: [user("viewer")] }),
      prices,
      { now: NOW },
    );
    expect(missing.users.viewOnly).toEqual([]);
    expect(missing.notes.some((n) => n.includes("new scan"))).toBe(true);

    const unreadable = computeSavings(
      snapshot({ users: [user("viewer")], writeActivity: null }),
      prices,
      { now: NOW },
    );
    expect(unreadable.users.viewOnly).toEqual([]);
    expect(unreadable.notes.some((n) => n.includes("wasn't readable"))).toBe(
      true,
    );
  });
});

describe("installed apps", () => {
  const obj = (
    apiName: string,
    lastModified: string | null,
    unreadable = false,
  ) => ({
    apiName,
    label: apiName,
    lastCreated: lastModified,
    lastModified,
    unreadable,
  });

  it("marks apps idle when none of their objects changed in 90 days", () => {
    const result = computeSavings(
      snapshot({
        packageLicenses: [
          {
            id: "P",
            namespace: "old",
            status: "Active",
            allowed: 10,
            used: 10,
          },
        ],
        installedPackages: [
          {
            namespace: "busy",
            name: "Busy App",
            truncated: false,
            objects: [
              obj("busy__A__c", daysAgo(200)),
              obj("busy__B__c", daysAgo(3)),
            ],
          },
          {
            namespace: "old",
            name: "Old App",
            truncated: false,
            objects: [obj("old__A__c", daysAgo(200)), obj("old__B__c", null)],
          },
          {
            namespace: "empty",
            name: "Empty App",
            truncated: false,
            objects: [obj("empty__A__c", null)],
          },
          {
            namespace: "code",
            name: "Code Only",
            truncated: false,
            objects: [],
          },
          {
            namespace: "locked",
            name: "Locked",
            truncated: false,
            objects: [obj("locked__A__c", null, true)],
          },
        ],
      }),
      prices,
      { now: NOW },
    );
    expect(result.apps?.map((a) => [a.name, a.status])).toEqual([
      ["Empty App", "idle"],
      ["Old App", "idle"],
      ["Code Only", "unknown"],
      ["Locked", "unknown"],
      ["Busy App", "active"],
    ]);
    expect(result.apps?.find((a) => a.name === "Old App")).toMatchObject({
      seats: { allowed: 10, used: 10 },
      lastActivity: daysAgo(200),
    });
    const recs = result.recommendations.filter(
      (r) => r.category === "unused_apps",
    );
    expect(recs.map((r) => [r.id, r.confidence])).toEqual([
      ["unused_apps:old", "medium"],
      ["unused_apps:empty", "low"],
    ]);
    expect(recs.every((r) => r.advisory && r.annualSavings === 0)).toBe(true);
    expect(result.annualSavings).toBe(0);
  });

  it("leaves apps empty when packages weren't collected", () => {
    expect(computeSavings(snapshot(), prices, { now: NOW }).apps).toBeNull();
    const unreadable = computeSavings(
      snapshot({ installedPackages: null }),
      prices,
      { now: NOW },
    );
    expect(unreadable.apps).toBeNull();
    expect(unreadable.notes.some((n) => n.includes("Installed apps"))).toBe(
      true,
    );
  });
});

describe("app prices", () => {
  const obj = (lastModified: string | null) => ({
    apiName: "x__A__c",
    label: "A",
    lastCreated: lastModified,
    lastModified,
    unreadable: false,
  });
  const priced = (apps: NonNullable<PriceBook["apps"]>): PriceBook => ({
    ...prices,
    apps,
  });
  const token = (
    appName: string,
    userId: string,
    lastUsed: number,
    useCount = 50,
  ) => ({
    id: `${appName}-${userId}`,
    appName,
    userId,
    useCount,
    lastUsedDate: daysAgo(lastUsed),
  });

  it("prices an idle package by its seats, without counting its unused seats again", () => {
    const result = computeSavings(
      snapshot({
        packageLicenses: [
          {
            id: "P1",
            namespace: "old",
            status: "Active",
            allowed: 10,
            used: 4,
          },
          {
            id: "P2",
            namespace: "busy",
            status: "Active",
            allowed: 20,
            used: 15,
          },
        ],
        installedPackages: [
          {
            namespace: "old",
            name: "Old App",
            truncated: false,
            objects: [obj(daysAgo(200))],
          },
          {
            namespace: "busy",
            name: "Busy App",
            truncated: false,
            objects: [obj(daysAgo(2))],
          },
          {
            namespace: "flat",
            name: "Flat App",
            truncated: false,
            objects: [obj(null)],
          },
        ],
      }),
      priced({ packages: { old: 30, busy: 10, flat: 100 }, connectedApps: {} }),
      { now: NOW },
    );
    // Idle with seats: 10 seats × $30 × 12. Idle without seats: $100 a month × 12.
    expect(result.apps?.map((a) => [a.name, a.annualSavings])).toEqual([
      ["Old App", 3600],
      ["Flat App", 1200],
      ["Busy App", 0],
    ]);
    // What each app costs a year, used or not, for the cloud marketplace options.
    expect(result.apps?.map((a) => [a.name, a.annualCost])).toEqual([
      ["Old App", 3600],
      ["Flat App", 1200],
      ["Busy App", 2400],
    ]);
    const ids = result.recommendations.map((r) => [
      r.id,
      r.annualSavings,
      r.advisory,
    ]);
    expect(ids).toContainEqual(["unused_apps:old", 3600, false]);
    expect(ids).toContainEqual(["unused_apps:flat", 1200, false]);
    // Busy App's 5 unused seats × $10 × 12; Old App's seats are already covered by cancelling it.
    expect(ids).toContainEqual(["package_licenses:busy", 600, false]);
    expect(ids.some(([id]) => id === "package_licenses:old")).toBe(false);
    expect(result.byCategory.unused_apps).toBe(4800);
    expect(result.byCategory.package_licenses).toBe(600);
  });

  it("prices unused connected apps and the smaller app in an overlap", () => {
    const result = computeSavings(
      snapshot({
        oauthTokens: [
          token("Clearbit", "u1", 200),
          token("Outreach", "u1", 1),
          token("Outreach", "u2", 1),
          token("Salesloft", "u3", 1),
          token("Gong", "u4", 300),
        ],
      }),
      priced({
        packages: {},
        connectedApps: { Clearbit: 250, Outreach: 900, Salesloft: 400 },
      }),
      { now: NOW },
    );
    expect(
      result.connectedApps?.map((a) => [a.appName, a.annualSavings]),
    ).toEqual([
      ["Salesloft", 4800],
      ["Clearbit", 3000],
      ["Gong", 0],
      ["Outreach", 0],
    ]);
    const recs = result.recommendations.filter(
      (r) => r.category === "connected_apps",
    );
    expect(recs.map((r) => [r.id, r.annualSavings, r.advisory])).toEqual([
      ["connected_apps:overlap:Sales engagement", 4800, false],
      ["connected_apps:Clearbit", 3000, false],
      // Gong has no price, so it stays as advice.
      ["connected_apps:Gong", 0, true],
    ]);
    expect(result.byCategory.connected_apps).toBe(7800);
  });

  it("keeps unpriced apps as advice with no dollar figure", () => {
    const result = computeSavings(
      snapshot({
        oauthTokens: [token("Clearbit", "u1", 200)],
        packageLicenses: [
          { id: "P", namespace: "old", status: "Active", allowed: 10, used: 2 },
        ],
        installedPackages: [
          {
            namespace: "old",
            name: "Old App",
            truncated: false,
            objects: [obj(daysAgo(200))],
          },
        ],
      }),
      prices,
      { now: NOW },
    );
    const apps = result.recommendations.filter((r) =>
      ["connected_apps", "unused_apps", "package_licenses"].includes(
        r.category,
      ),
    );
    expect(apps).toHaveLength(3);
    expect(apps.every((r) => r.advisory && r.annualSavings === 0)).toBe(true);
    expect(result.annualSavings).toBe(0);
  });

  it("never prices Salesforce's own apps", () => {
    const result = computeSavings(
      snapshot({ oauthTokens: [token("Salesforce Chatter", "u1", 200)] }),
      priced({ packages: {}, connectedApps: { "Salesforce Chatter": 50 } }),
      { now: NOW },
    );
    expect(result.connectedApps?.[0]).toMatchObject({
      salesforce: true,
      verdict: "remove",
      annualSavings: 0,
    });
    const rec = result.recommendations.find(
      (r) => r.category === "connected_apps",
    );
    expect(rec).toMatchObject({
      title: "Revoke unused access: Salesforce Chatter",
      advisory: true,
      annualSavings: 0,
    });
    expect(rec?.detail).not.toContain("price");
  });

  it("falls back to public list prices until the customer enters their own", () => {
    const listPrices = {
      seated: {
        name: "Seated",
        price: 20,
        unit: "user" as const,
        tier: "Standard",
        source: "https://example.com",
        checked: "2026-10-09",
      },
      flat: {
        name: "Flat",
        price: 500,
        unit: "org" as const,
        tier: "Team",
        source: "https://example.com",
        checked: "2026-10-09",
      },
      busy: {
        name: "Busy",
        price: 10,
        unit: "user" as const,
        tier: "Pro",
        source: "https://example.com",
        checked: "2026-10-09",
      },
      mine: {
        name: "Mine",
        price: 99,
        unit: "user" as const,
        tier: "Pro",
        source: "https://example.com",
        checked: "2026-10-09",
      },
    };
    const result = computeSavings(
      snapshot({
        packageLicenses: [
          {
            id: "P1",
            namespace: "seated",
            status: "Active",
            allowed: 5,
            used: 5,
          },
          {
            id: "P2",
            namespace: "busy",
            status: "Active",
            allowed: 10,
            used: 6,
          },
          {
            id: "P3",
            namespace: "mine",
            status: "Active",
            allowed: 2,
            used: 2,
          },
        ],
        installedPackages: [
          {
            namespace: "seated",
            name: "Seated",
            truncated: false,
            objects: [obj(daysAgo(200))],
          },
          {
            namespace: "flat",
            name: "Flat",
            truncated: false,
            objects: [obj(null)],
          },
          {
            namespace: "busy",
            name: "Busy",
            truncated: false,
            objects: [obj(daysAgo(1))],
          },
          {
            namespace: "mine",
            name: "Mine",
            truncated: false,
            objects: [obj(daysAgo(200))],
          },
        ],
      }),
      priced({ packages: { mine: 40 }, connectedApps: {} }),
      { now: NOW, listPrices },
    );
    expect(
      result.apps?.map((a) => [a.name, a.annualSavings, a.priceSource]),
    ).toEqual([
      ["Flat", 6000, "list"],
      ["Seated", 1200, "list"],
      ["Mine", 960, "customer"],
      ["Busy", 0, "list"],
    ]);
    const seats = result.recommendations.find(
      (r) => r.id === "package_licenses:busy",
    );
    expect(seats).toMatchObject({
      annualSavings: 480,
      advisory: false,
      confidence: "low",
    });
    expect(seats?.detail).toContain("list price");
    expect(
      result.recommendations.find((r) => r.id === "unused_apps:seated")?.detail,
    ).toContain("Seated's list price (Standard");
  });
});

describe("frozen and duplicate users", () => {
  it("flags frozen users with high confidence before the inactive check", () => {
    const result = computeSavings(
      snapshot({
        users: [user("ice", { lastLoginDate: daysAgo(200) }), user("ok")],
        frozenUserIds: ["ice", "someone-inactive-not-in-list"],
      }),
      prices,
      { now: NOW },
    );
    expect(result.users.frozen?.map((u) => u.id)).toEqual(["ice"]);
    expect(result.users.inactive).toEqual([]);
    expect(result.byCategory.frozen_users).toBe(165 * 12);
    expect(result.recommendations[0]).toMatchObject({ category: "frozen_users", confidence: "high", advisory: false });
  });

  it("flags extra paid accounts that share an email, keeping the most recently used one", () => {
    const result = computeSavings(
      snapshot({
        users: [
          user("main", { name: "Jo Doe", email: "jo@acme.com", lastLoginDate: daysAgo(1) }),
          user("admin", { name: "Jo Doe", email: "JO@acme.com ", lastLoginDate: daysAgo(5) }),
          user("bot", { name: "Report Runner", email: "ops@acme.com", lastLoginDate: daysAgo(2) }),
          user("ops", { name: "Sam Ops", email: "ops@acme.com", lastLoginDate: daysAgo(1) }),
          user("solo", { email: "solo@acme.com" }),
        ],
      }),
      prices,
      { now: NOW },
    );
    expect(result.users.duplicate?.map((u) => [u.id, u.confidence])).toEqual([
      ["admin", "medium"],
      ["bot", "low"],
    ]);
    expect(result.users.duplicate?.[0].reason).toContain("Jo Doe");
    expect(result.byCategory.duplicate_users).toBe(2 * 165 * 12);
  });

  it("doesn't double count a duplicate that's already inactive", () => {
    const result = computeSavings(
      snapshot({
        users: [
          user("main", { email: "jo@acme.com", lastLoginDate: daysAgo(1) }),
          user("old", { email: "jo@acme.com", lastLoginDate: daysAgo(120) }),
        ],
      }),
      prices,
      { now: NOW },
    );
    expect(result.users.inactive.map((u) => u.id)).toEqual(["old"]);
    expect(result.users.duplicate).toEqual([]);
    expect(result.annualSavings).toBe(165 * 12);
  });
});

describe("Unlimited Edition fit", () => {
  const unlimited = (overrides: Partial<OrgSnapshot> = {}) =>
    snapshot({
      organization: { ...snapshot().organization, edition: "Unlimited Edition" },
      users: [user("a"), user("b"), user("c", { lastLoginDate: null })],
      userLicenses: [{ id: "L", name: "Salesforce", total: 3, used: 3 }],
      apiRequests: { max: 115_000, remaining: 100_000 },
      ownCustomObjects: 40,
      sandboxes: [],
      ...overrides,
    });
  const uePrices = defaultPriceBook("Unlimited Edition");

  it("prices a move to Enterprise on seats no other check claimed", () => {
    const result = computeSavings(unlimited(), uePrices, { now: NOW });
    // "c" is inactive and already counted at the full price.
    expect(result.edition).toMatchObject({ seats: 2, blocked: false });
    expect(result.edition?.signals.every((s) => s.needsUnlimited === false)).toBe(true);
    expect(result.byCategory.edition).toBeCloseTo(2 * (330 - 165) * 12);
    expect(result.recommendations.find((r) => r.category === "edition")).toMatchObject({ confidence: "low", advisory: false });
  });

  it("scales with the price the customer actually pays", () => {
    const result = computeSavings(unlimited(), { ...uePrices, fullMonthly: 200, source: "manual" }, { now: NOW });
    expect(result.byCategory.edition).toBeCloseTo(2 * 100 * 12);
  });

  it("subtracts a Full Copy sandbox add-on when its price is known", () => {
    const sandboxes = [{ name: "uat", licenseType: "FULL", description: null }];
    const unpriced = computeSavings(unlimited({ sandboxes }), uePrices, { now: NOW });
    expect(unpriced.edition?.signals.find((s) => s.key === "full_sandbox")?.needsUnlimited).toBe(true);
    expect(unpriced.recommendations.find((r) => r.category === "edition")?.detail).toContain("add-on");

    const priced = computeSavings(unlimited({ sandboxes }), { ...uePrices, fullSandboxMonthly: 100 }, { now: NOW });
    expect(priced.byCategory.edition).toBeCloseTo(2 * 165 * 12 - 100 * 12);
  });

  it("suggests nothing when the org has outgrown Enterprise limits", () => {
    const heavyApi = computeSavings(unlimited({ apiRequests: { max: 500_000, remaining: 100_000 } }), uePrices, { now: NOW });
    expect(heavyApi.edition?.blocked).toBe(true);
    expect(heavyApi.byCategory.edition).toBe(0);
    expect(heavyApi.recommendations.some((r) => r.category === "edition")).toBe(false);

    const manyObjects = computeSavings(unlimited({ ownCustomObjects: 450 }), uePrices, { now: NOW });
    expect(manyObjects.edition?.blocked).toBe(true);
  });

  it("only gives advice when the limits weren't readable", () => {
    const result = computeSavings(unlimited({ apiRequests: null, ownCustomObjects: null }), uePrices, { now: NOW });
    expect(result.recommendations.find((r) => r.category === "edition")).toMatchObject({ advisory: true, annualSavings: 0 });
  });

  it("skips other editions", () => {
    expect(computeSavings(snapshot({ users: [user("a")] }), prices, { now: NOW }).edition).toBeNull();
  });
});

describe("reportRecommendations", () => {
  it("shows dollar savings, lists the ones a price would unlock, and drops pure advice", () => {
    const result = computeSavings(
      snapshot({
        users: [user("never", { lastLoginDate: null })],
        packageLicenses: [{ id: "P", namespace: "zzz", status: "Active", allowed: 10, used: 2 }],
        sandboxes: [
          { name: "a", licenseType: "FULL", description: null },
          { name: "b", licenseType: "FULL", description: null },
        ],
        storage: { dataMaxMB: 1000, dataRemainingMB: 50, fileMaxMB: 1000, fileRemainingMB: 900 },
      }),
      prices,
      { now: NOW, listPrices: {} },
    );
    const { priced, needsPrice } = reportRecommendations(result.recommendations);
    expect(priced.map((r) => r.category)).toEqual(["inactive_users"]);
    expect(needsPrice.map((r) => r.category).sort()).toEqual(["package_licenses", "sandboxes"]);
    expect(result.recommendations.some((r) => r.category === "storage")).toBe(true);
  });
});

/** An active contract ending 2027-03-31 with monthly invoices of `monthly` for the last few months. */
function account(monthly: number, currency = "USD", extra: { date: string; total: number }[] = []) {
  return {
    contracts: [
      {
        id: "C1",
        number: "0001",
        startDate: "2026-04-01",
        endDate: "2027-03-31",
        status: "Activated",
        autoRenew: true,
        billingFrequency: "Monthly",
        currency,
      },
    ],
    invoices: [
      ...["2026-09-01", "2026-08-01", "2026-07-01"].map((date) => ({ contractId: "C1", date, total: monthly, currency })),
      ...extra.map((e) => ({ contractId: null, ...e, currency })),
    ],
  };
}

describe("prices from invoices", () => {
  const licenses = [
    { id: "L1", name: "Salesforce", total: 10, used: 8 },
    { id: "L2", name: "Salesforce Platform", total: 4, used: 4 },
  ];

  it("scales list prices to the yearly bill, never above list in USD", () => {
    // List: 10 x 165 + 4 x 25 = 1,750 a month. The bill is 1,400: a 20% discount.
    const discounted = effectivePriceBook(prices, snapshot({ userLicenses: licenses, salesforceAccount: account(1400) }), NOW);
    expect(discounted).toMatchObject({ source: "invoices", currency: "USD", fullMonthly: 132, platformMonthly: 20 });
    // Add-ons can push the bill above list; we don't inflate seat prices for them.
    const above = effectivePriceBook(prices, snapshot({ userLicenses: licenses, salesforceAccount: account(3000) }), NOW);
    expect(above).toMatchObject({ source: "invoices", fullMonthly: 165, platformMonthly: 25 });
  });

  it("uses the contract currency, keeps customer prices and falls back to USD list prices", () => {
    const gbp = effectivePriceBook(prices, snapshot({ userLicenses: licenses, salesforceAccount: account(1225, "GBP") }), NOW);
    expect(gbp).toMatchObject({ source: "invoices", currency: "GBP", fullMonthly: 115.5, platformMonthly: 17.5 });
    const manual = { ...prices, source: "manual" as const, fullMonthly: 90 };
    expect(effectivePriceBook(manual, snapshot({ userLicenses: licenses, salesforceAccount: account(1225, "GBP") }), NOW)).toMatchObject({
      source: "manual",
      currency: "GBP",
      fullMonthly: 90,
    });
    expect(effectivePriceBook(prices, snapshot({ userLicenses: licenses }), NOW)).toMatchObject({ source: "edition_default", currency: "USD", fullMonthly: 165 });
  });

  it("prices savings with invoice prices, adds the notice date and drops USD list prices for other currencies", () => {
    const result = computeSavings(
      snapshot({
        users: [user("gone", { lastLoginDate: null })],
        userLicenses: licenses,
        salesforceAccount: account(1225, "GBP"),
        installedPackages: [{ namespace: "dsfs", name: "Docusign", objects: [{ apiName: "dsfs__E__c", label: "E", lastCreated: null, lastModified: null, unreadable: false }], truncated: false }],
      }),
      prices,
      { now: NOW, listPrices: { dsfs: { name: "Docusign", price: 40, unit: "org", tier: "Standard", checked: "2026-10", source: "https://example.com" } } },
    );
    expect(result.prices.currency).toBe("GBP");
    expect(result.users.inactive[0].annualSavings).toBeCloseTo(115.5 * 12);
    const seats = result.recommendations.find((r) => r.id === "unused_seats:Salesforce");
    expect(seats?.annualSavings).toBeCloseTo(2 * 115.5 * 12);
    expect(seats?.detail).toContain("Tell Salesforce by Mar 1, 2027");
    expect(result.apps?.[0]).toMatchObject({ status: "idle", annualSavings: 0, priceSource: null });
  });
});

describe("people paying in two orgs", () => {
  const activity = (byUser: Record<string, number>) => ({ objects: ["Account"], byUser, windowDays: 90 });
  const other = toOtherOrg(
    snapshot({
      organization: { id: "00D2", name: "Acme EU", edition: "Enterprise Edition", isSandbox: false, instanceUrl: "https://eu.example.com" },
      users: [user("worker", { email: "pat@acme.com" }), user("idle", { email: "sam@acme.com" }), user("free", { email: "lee@acme.com", licenseName: "Chatter Free" })],
      writeActivity: activity({ worker: 5 }),
    }),
  );

  it("flags a seat here when the person only works in the other org", () => {
    const result = computeSavings(
      snapshot({
        users: [
          user("pat", { email: "Pat@acme.com" }),
          user("sam", { email: "sam@acme.com" }),
          user("lee", { email: "lee@acme.com" }),
          user("busy", { email: "pat2@acme.com" }),
        ],
        writeActivity: activity({ busy: 3 }),
      }),
      prices,
      { now: NOW, otherOrgs: [other] },
    );
    expect(result.users.crossOrg?.map((u) => u.id)).toEqual(["pat"]);
    expect(result.users.crossOrg?.[0].reason).toContain("Acme EU");
    expect(result.byCategory.cross_org_users).toBe(165 * 12);
    // Claimed here, so the view-only check doesn't count pat again.
    expect(result.users.viewOnly.map((u) => u.id)).toEqual(["sam", "lee"]);
  });

  it("does nothing without other orgs or activity data", () => {
    const users = [user("pat", { email: "pat@acme.com" })];
    expect(computeSavings(snapshot({ users, writeActivity: activity({}) }), prices, { now: NOW }).users.crossOrg).toEqual([]);
    expect(computeSavings(snapshot({ users }), prices, { now: NOW, otherOrgs: [other] }).users.crossOrg).toEqual([]);
  });
});

describe("Service Cloud feature licenses", () => {
  const activity = { objects: ["Case"], byUser: { agent: 4, sales: 2 }, byObject: { Case: { agent: 4 }, Opportunity: { sales: 2 } }, windowDays: 90 };
  const base = {
    users: [user("agent"), user("sales"), user("gone", { lastLoginDate: null })],
    serviceCloudUserIds: ["agent", "sales", "gone"],
    writeActivity: activity,
  };

  it("asks for a price, then prices users who never touch a Case", () => {
    const unpriced = computeSavings(snapshot(base), prices, { now: NOW });
    expect(unpriced.users.serviceCloud?.map((u) => u.id)).toEqual(["sales"]);
    expect(unpriced.recommendations.find((r) => r.category === "service_cloud_users")).toMatchObject({ advisory: true, needsPrice: true });

    const priced = computeSavings(snapshot(base), { ...prices, apps: { packages: {}, connectedApps: {}, addOns: { serviceCloudUserMonthly: 50 } } }, { now: NOW });
    expect(priced.byCategory.service_cloud_users).toBe(50 * 12);
    // The inactive user's whole seat is already counted, so their feature license isn't.
    expect(priced.users.inactive.map((u) => u.id)).toEqual(["gone"]);
  });

  it("skips the check on snapshots without per-object activity", () => {
    const result = computeSavings(snapshot({ ...base, writeActivity: { ...activity, byObject: undefined } }), prices, { now: NOW });
    expect(result.users.serviceCloud).toEqual([]);
  });
});

describe("stale sandboxes", () => {
  const sandboxes = [
    { name: "uat", licenseType: "FULL", description: null, lastRefreshed: daysAgo(500) },
    { name: "staging", licenseType: "FULL", description: null, lastRefreshed: daysAgo(30) },
    { name: "train", licenseType: "PARTIAL", description: null, lastRefreshed: daysAgo(400) },
    { name: "dev", licenseType: "DEVELOPER", description: null, lastRefreshed: daysAgo(900) },
  ];

  const sandboxPrices = { ...prices, fullSandboxMonthly: 4000, apps: { packages: {}, connectedApps: {}, addOns: { partialSandboxMonthly: 1000 } } };

  it("prices sandboxes not refreshed in a year, without counting the stale Full Copy twice", () => {
    // Enterprise includes one Partial Copy, so the only Partial Copy ("train") costs nothing to keep.
    const result = computeSavings(snapshot({ sandboxes }), sandboxPrices, { now: NOW });
    expect(result.staleSandboxes?.map((s) => s.name)).toEqual(["uat"]);
    const stale = result.recommendations.find((r) => r.id === "stale_sandboxes");
    expect(stale).toMatchObject({ annualSavings: 4000 * 12, advisory: false });
    expect(stale?.detail).toContain("uat (Full Copy");
    // Two Full Copies, one stale: the "extra Full Copy" check has nothing left to add.
    expect(result.recommendations.find((r) => r.id === "sandboxes")).toBeUndefined();
    expect(result.byCategory.sandboxes).toBe(4000 * 12);
  });

  it("doesn't count the sandboxes that come free with the edition", () => {
    const org = (edition: string) => ({ ...snapshot().organization, edition });
    // Unlimited includes one Full and one Partial Copy: two Full Copies means only one is paid for.
    const unlimited = computeSavings(snapshot({ sandboxes, organization: org("Unlimited Edition") }), sandboxPrices, { now: NOW });
    expect(unlimited.staleSandboxes?.map((s) => s.name)).toEqual(["uat"]);
    const onlyFree = [sandboxes[0], sandboxes[2]];
    const free = computeSavings(snapshot({ sandboxes: onlyFree, organization: org("Unlimited Edition") }), sandboxPrices, { now: NOW });
    expect(free.staleSandboxes).toEqual([]);
    expect(free.recommendations.find((r) => r.id === "stale_sandboxes")).toBeUndefined();
    // Professional includes neither, so both stale sandboxes are paid for.
    const pro = computeSavings(snapshot({ sandboxes: onlyFree, organization: org("Professional Edition") }), sandboxPrices, { now: NOW });
    expect(pro.byCategory.sandboxes).toBe((4000 + 1000) * 12);
  });

  it("asks for a price when none is known and ignores sandboxes with no refresh date", () => {
    const result = computeSavings(snapshot({ sandboxes }), prices, { now: NOW });
    expect(result.recommendations.find((r) => r.id === "stale_sandboxes")).toMatchObject({ advisory: true, needsPrice: true, annualSavings: 0 });
    const undated = computeSavings(snapshot({ sandboxes: sandboxes.map((s) => ({ ...s, lastRefreshed: null })) }), prices, { now: NOW });
    expect(undated.staleSandboxes).toEqual([]);
  });
});

describe("installed app usage", () => {
  const obj = (apiName: string, lastCreated: string | null) => ({ apiName, label: apiName, lastCreated, lastModified: lastCreated, unreadable: false });

  it("ignores housekeeping objects and Salesforce's own free packages", () => {
    const result = computeSavings(
      snapshot({
        installedPackages: [
          // Only an error log: a quiet log says nothing about whether the app is used.
          { namespace: "ZeroBounce", name: "ZeroBounce", objects: [obj("ZeroBounce__Error_Log__c", daysAgo(200))], truncated: false },
          { namespace: "CodeBuilder", name: "Code Builder", objects: [obj("CodeBuilder__Project__c", daysAgo(200))], truncated: false },
          { namespace: "dial", name: "Dialer", objects: [obj("dial__Call_Log__c", daysAgo(200)), obj("dial__Settings__c", daysAgo(1))], truncated: false },
        ],
      }),
      prices,
      { now: NOW, listPrices: {} },
    );
    expect(result.apps?.map((a) => [a.name, a.status, a.objectCount])).toEqual([
      ["Dialer", "idle", 1],
      ["ZeroBounce", "unknown", 0],
    ]);
  });
});

describe("licence fit from Lightning usage", () => {
  const writes = (byObject: Record<string, Record<string, number>>) => ({
    objects: ["Account", "Opportunity", "Lead", "Case"],
    byUser: Object.fromEntries(Object.values(byObject).flatMap((m) => Object.entries(m))),
    byObject: { Opportunity: {}, Lead: {}, Case: {}, ...byObject },
    windowDays: 90,
  });
  const pages = (overrides: Partial<NonNullable<OrgSnapshot["pageUsage"]>> = {}) => ({
    windowDays: 90,
    byUser: { ops: 400, rep: 900, phone: 400, light: 20, agent: 600, admin: 300 },
    salesByUser: { rep: 500 },
    casesByUser: { agent: 300 },
    mobileUserIds: ["phone"],
    customObjectsByUser: { ops: 3 },
    monthlyActive: [],
    ...overrides,
  });
  const base = {
    users: [
      user("ops"),
      user("rep"),
      user("phone"),
      user("light"),
      user("agent"),
      user("admin", { profileName: "System Administrator" }),
    ],
    serviceCloudUserIds: ["agent"],
    writeActivity: writes({ Account: { ops: 30, phone: 5, light: 2 }, Case: { agent: 40 } }),
    pageUsage: pages(),
  };

  it("moves users who never open sales or service records to Platform", () => {
    const result = computeSavings(snapshot(base), prices, { now: NOW });
    expect(result.users.platform.map((u) => u.id)).toEqual(["ops"]);
    expect(result.recommendations.find((r) => r.id === "platform_usage")).toMatchObject({ count: 1, annualSavings: (165 - 25) * 12 });
  });

  it("prices Platform Plus for users who open more custom objects than Platform Starter covers", () => {
    const many = computeSavings(snapshot({ ...base, pageUsage: pages({ customObjectsByUser: { ops: 11 } }) }), prices, { now: NOW });
    expect(many.recommendations.find((r) => r.id === "platform_usage")).toMatchObject({ count: 1, annualSavings: (165 - 100) * 12 });
    expect(many.users.platform[0].reason).toContain("Platform Plus");

    const unreadable = computeSavings(snapshot({ ...base, pageUsage: pages({ customObjectsByUser: null }) }), prices, { now: NOW });
    expect(unreadable.byCategory.platform_licenses).toBe((165 - 100) * 12);

    // Paying $90 a seat, Plus at 4 x $25 saves nothing, so nobody is flagged.
    const cheap = computeSavings(snapshot({ ...base, pageUsage: pages({ customObjectsByUser: { ops: 11 } }) }), { ...prices, fullMonthly: 90 }, { now: NOW });
    expect(cheap.users.platform).toEqual([]);
  });

  it("doesn't price view-only users as Platform when they open sales or service records", () => {
    const result = computeSavings(
      snapshot({
        ...base,
        users: [user("reader"), user("idle")],
        writeActivity: writes({}),
        pageUsage: pages({ byUser: { reader: 30, idle: 10 }, salesByUser: { reader: 25 }, casesByUser: {}, mobileUserIds: [], customObjectsByUser: {} }),
      }),
      prices,
      { now: NOW },
    );
    expect(result.users.viewOnly.map((u) => u.id)).toEqual(["idle"]);
    expect(result.byCategory.view_only_users).toBe((165 - 25) * 12);
    expect(result.notes.some((n) => n.startsWith("1 user edit nothing but do open sales"))).toBe(true);
  });

  it("doesn't flag anyone who edited an Opportunity, Lead or Case", () => {
    const result = computeSavings(snapshot({ ...base, writeActivity: writes({ Lead: { ops: 1 }, Case: { agent: 40 } }) }), prices, { now: NOW });
    expect(result.users.platform).toEqual([]);
  });

  it("needs page views and per-object activity", () => {
    expect(computeSavings(snapshot({ ...base, pageUsage: null }), prices, { now: NOW }).users.platform).toEqual([]);
    const noCase = { ...base.writeActivity, byObject: { Opportunity: {}, Lead: {} } };
    expect(computeSavings(snapshot({ ...base, writeActivity: noCase }), prices, { now: NOW }).users.platform).toEqual([]);
  });

  it("prices the Sales Cloud side for agents who only work Cases once a price is entered", () => {
    const unpriced = computeSavings(snapshot(base), prices, { now: NOW });
    expect(unpriced.recommendations.find((r) => r.id === "service_only_users")).toMatchObject({ count: 1, needsPrice: true, advisory: true });

    const priced = computeSavings(snapshot(base), { ...prices, apps: { packages: {}, connectedApps: {}, addOns: { serviceCloudUserMonthly: 60 } } }, { now: NOW });
    expect(priced.users.serviceCloud?.map((u) => u.id)).toEqual(["agent"]);
    expect(priced.byCategory.service_cloud_users).toBe(60 * 12);
  });
});

describe("unassigned seats against the busiest month", () => {
  const months = (counts: number[]) =>
    counts.map((users, i) => ({ month: `2026-${String(i + 1).padStart(2, "0")}`, license: "Salesforce", users }));
  const pageUsage = (counts: number[]) => ({ windowDays: 90, byUser: {}, salesByUser: {}, casesByUser: {}, mobileUserIds: [], monthlyActive: months(counts) });
  const licenses = [{ id: "L", name: "Salesforce", total: 64, used: 49 }];

  it("keeps the seats the busiest month needed", () => {
    const result = computeSavings(snapshot({ userLicenses: licenses, pageUsage: pageUsage([45, 48, 49, 49, 48, 46, 49, 56, 60]) }), prices, { now: NOW });
    const seats = result.recommendations.find((r) => r.id === "unused_seats:Salesforce");
    expect(seats).toMatchObject({ count: 4, annualSavings: 4 * 165 * 12, confidence: "high" });
    expect(seats?.detail).toContain("September 2026");
  });

  it("counts every unassigned seat when even the busiest month needed fewer", () => {
    const result = computeSavings(snapshot({ userLicenses: licenses, pageUsage: pageUsage([40, 41, 42, 43, 44, 45]) }), prices, { now: NOW });
    expect(result.recommendations.find((r) => r.id === "unused_seats:Salesforce")).toMatchObject({ count: 15 });
  });

  it("shows no saving when the busiest month used every seat", () => {
    const result = computeSavings(snapshot({ userLicenses: licenses, pageUsage: pageUsage([50, 55, 60, 64, 62, 58]) }), prices, { now: NOW });
    expect(result.byCategory.unused_seats).toBe(0);
    expect(result.notes.some((n) => n.includes("busiest month"))).toBe(true);
  });

  it("falls back to today's count with too little history", () => {
    const result = computeSavings(snapshot({ userLicenses: licenses, pageUsage: pageUsage([60, 60]) }), prices, { now: NOW });
    expect(result.recommendations.find((r) => r.id === "unused_seats:Salesforce")).toMatchObject({ count: 15, confidence: "medium" });
  });

  it("mentions leavers who kept their seat for months", () => {
    const deactivations = [
      { deactivatedAt: daysAgo(10), lastLoginDate: daysAgo(130), licenseName: "Salesforce" },
      { deactivatedAt: daysAgo(20), lastLoginDate: daysAgo(20), licenseName: "Salesforce" },
    ];
    const result = computeSavings(snapshot({ userLicenses: licenses, deactivations }), prices, { now: NOW });
    expect(result.recommendations.find((r) => r.id === "unused_seats:Salesforce")?.detail).toContain("1 person who left kept a paid seat for 120 days");
  });
});

describe("sandbox orgs", () => {
  it("counts no savings, because a sandbox's users and licences aren't on the bill", () => {
    const result = computeSavings(
      snapshot({
        organization: { id: "00D9", name: "Acme Partial", edition: "Enterprise Edition", isSandbox: true, instanceUrl: "https://acme--partial.sandbox.my.salesforce.com" },
        users: [user("gone", { lastLoginDate: null }), user("lite", { profileId: "SUPPORT_LITE" })],
        frozenUserIds: ["gone"],
      }),
      prices,
      { now: NOW },
    );
    expect(result.sandbox).toBe(true);
    expect(result.annualSavings).toBe(0);
    expect(result.recommendations).toEqual([]);
    expect(Object.values(result.byCategory).every((v) => v === 0)).toBe(true);
    expect(result.users.frozen).toEqual([]);
  });
});

describe("storage checks", () => {
  const withStoragePrice = (perGb?: number, filePerGb?: number): PriceBook => ({
    ...prices,
    apps: { packages: {}, connectedApps: {}, addOns: { dataStoragePerGbMonthly: perGb, fileStoragePerGbMonthly: filePerGb } },
  });
  const licenses = (n: number) => [{ id: "L1", name: "Salesforce", total: n, used: n }];
  const detail = (overrides: Partial<NonNullable<OrgSnapshot["storageDetail"]>> = {}): NonNullable<OrgSnapshot["storageDetail"]> => ({
    oldActivities: { Task: 0, Event: 0 },
    oldActivityYears: 3,
    emails: null,
    oldCampaignMembers: 0,
    oldCampaignYears: 2,
    growth: {},
    growthWindowDays: 30,
    ...overrides,
  });
  const find = (r: ReturnType<typeof computeSavings>, id: string) => r.recommendations.find((x) => x.id === id);

  it("prices bought data storage the org doesn't need, keeping 20% room", () => {
    // Allowance: 10 GB + 100 licences x 20 MB = 12,240 MB. Max 16,240 MB, so 4,000 MB was bought; 6,240 MB used.
    const snap = snapshot({ userLicenses: licenses(100), storage: { dataMaxMB: 16_240, dataRemainingMB: 10_000, fileMaxMB: 10_240, fileRemainingMB: 10_000 } });
    const priced = computeSavings(snap, withStoragePrice(250), { now: NOW });
    const rec = find(priced, "storage_unused_data");
    expect(rec?.annualSavings).toBe(Math.round((4000 / 1024) * 250 * 12));
    expect(rec?.advisory).toBe(false);
    expect(priced.byCategory.storage).toBe(rec?.annualSavings);

    const unpriced = computeSavings(snap, prices, { now: NOW });
    expect(reportRecommendations(unpriced.recommendations).needsPrice.map((r) => r.id)).toContain("storage_unused_data");
  });

  it("uses 120 MB per licence on Unlimited, so the same org has nothing bought", () => {
    const snap = snapshot({
      organization: { ...snapshot().organization, edition: "Unlimited Edition" },
      userLicenses: licenses(100),
      storage: { dataMaxMB: 16_240, dataRemainingMB: 10_000, fileMaxMB: 10_240, fileRemainingMB: 10_000 },
    });
    expect(find(computeSavings(snap, withStoragePrice(250), { now: NOW }), "storage_unused_data")).toBeUndefined();
  });

  it("prices clean-ups only as the bought storage they let the org drop", () => {
    // 4,000 MB bought and nearly all used: nothing to drop until old records go.
    const snap = snapshot({
      userLicenses: licenses(100),
      storage: { dataMaxMB: 16_240, dataRemainingMB: 1_240, fileMaxMB: 10_240, fileRemainingMB: 10_000 },
      storageDetail: detail({
        oldActivities: { Task: 2_000_000, Event: 0 },
        emails: { total: 200_000, old: 100_000, oldEmailYears: 1 },
        oldCampaignMembers: 300_000,
      }),
    });
    const result = computeSavings(snap, withStoragePrice(250), { now: NOW });
    expect(find(result, "storage_unused_data")).toBeUndefined();
    // 2M tasks x 2 KB = 3,906 MB freed: used 11,094 MB needs 13,867 MB, so 2,000 MB (four blocks) can go.
    expect(find(result, "storage_old_activities")?.annualSavings).toBe(Math.round((2000 / 1024) * 250 * 12));
    // HTML at an estimated 5 KB each frees ~488 MB more: one more block. Campaign members (~586 MB) free two more.
    expect(find(result, "storage_email_html")?.annualSavings).toBe(Math.round((500 / 1024) * 250 * 12));
    expect(find(result, "storage_old_campaign_members")?.annualSavings).toBe(Math.round((1000 / 1024) * 250 * 12));
    expect(result.byCategory.storage).toBe(
      Math.round((2000 / 1024) * 250 * 12) + Math.round((500 / 1024) * 250 * 12) + Math.round((1000 / 1024) * 250 * 12),
    );
  });

  it("shows no clean-up saving when no storage was bought", () => {
    const snap = snapshot({
      userLicenses: licenses(100),
      storage: { dataMaxMB: 12_240, dataRemainingMB: 6_000, fileMaxMB: 10_240, fileRemainingMB: 10_000 },
      storageDetail: detail({ oldActivities: { Task: 2_000_000 }, oldCampaignMembers: 300_000 }),
    });
    const result = computeSavings(snap, withStoragePrice(250), { now: NOW });
    expect(result.byCategory.storage).toBe(0);
    expect(reportRecommendations(result.recommendations).priced).toEqual([]);
  });

  it("prices the storage a fast-growing org would have to buy within a year", () => {
    // 10 licences: 10,440 MB included, none bought, 500 MB left; 30,000 tasks a month is about 59 MB.
    const snap = snapshot({
      users: [user("bot", { name: "JustCall Integration" })],
      userLicenses: licenses(10),
      storage: { dataMaxMB: 10_440, dataRemainingMB: 500, fileMaxMB: 10_240, fileRemainingMB: 10_000 },
      storageDetail: detail({ growth: { Task: { created: 30_000, topCreators: [{ userId: "bot", count: 27_000 }] } } }),
    });
    const result = computeSavings(snap, withStoragePrice(250), { now: NOW });
    const rec = find(result, "storage_growth");
    expect(rec?.title).toBe("Data storage runs out in about 8 months: stop what's filling it");
    expect(rec?.detail).toContain("90% of those were created by JustCall Integration");
    expect(rec?.annualSavings).toBe(Math.round((500 / 1024) * 250 * 12));

    const unpriced = computeSavings(snap, prices, { now: NOW });
    expect(reportRecommendations(unpriced.recommendations).needsPrice.map((r) => r.id)).toContain("storage_growth");
  });

  it("prices unused bought file storage in 10 GB blocks", () => {
    const snap = snapshot({ storage: { dataMaxMB: 10_240, dataRemainingMB: 9_000, fileMaxMB: 30_720, fileRemainingMB: 28_672 } });
    const rec = find(computeSavings(snap, withStoragePrice(undefined, 5), { now: NOW }), "storage_unused_file");
    expect(rec?.annualSavings).toBe(Math.round(20 * 5 * 12));
  });

  it("counts nothing on a sandbox", () => {
    const snap = snapshot({
      organization: { ...snapshot().organization, isSandbox: true },
      userLicenses: licenses(100),
      storage: { dataMaxMB: 16_240, dataRemainingMB: 10_000, fileMaxMB: 10_240, fileRemainingMB: 10_000 },
    });
    expect(computeSavings(snap, withStoragePrice(250), { now: NOW }).annualSavings).toBe(0);
  });
});

describe("AI licenses", () => {
  const seats = [{ id: "UL1", name: "Salesforce", total: 64, used: 46 }];
  const withAi = (aiLicenses: Record<string, number>): PriceBook => ({ ...prices, apps: { packages: {}, connectedApps: {}, aiLicenses } });
  const agentforce = { id: "PSL_AF", name: "Agentforce for Sales", total: 20, used: 12 };
  const find = (r: ReturnType<typeof computeSavings>, id: string) => r.recommendations.find((x) => x.id === id);

  it("never prices bundled AI licenses, even when they look unused", () => {
    const snap = snapshot({
      userLicenses: seats,
      permissionSetLicenses: [
        { id: "P1", name: "Agentforce Coworker", total: 100_000, used: 0 },
        { id: "P2", name: "Agentforce Sales Coach", total: 200, used: 0 },
        { id: "P3", name: "Agent platform builder", total: 50, used: 0 },
      ],
      aiLicenseAssignments: [],
      agents: [],
    });
    const result = computeSavings(snap, prices, { now: NOW });
    expect(result.recommendations.filter((r) => r.category === "ai_licenses")).toEqual([]);
  });

  it("asks for a price before counting a paid-looking AI license", () => {
    const snap = snapshot({ userLicenses: seats, permissionSetLicenses: [agentforce], aiLicenseAssignments: [], agents: [] });
    const result = computeSavings(snap, prices, { now: NOW });
    expect(result.byCategory.ai_licenses).toBe(0);
    const { needsPrice } = reportRecommendations(result.recommendations);
    expect(needsPrice.map((r) => r.id)).toContain("ai_licenses_price");
  });

  it("prices unassigned seats, leavers' licenses and Agentforce with no live agent once priced", () => {
    const snap = snapshot({
      users: [user("active"), user("gone", { lastLoginDate: daysAgo(120) })],
      userLicenses: seats,
      permissionSetLicenses: [agentforce],
      aiLicenseAssignments: [
        { assigneeId: "active", licenseId: "PSL_AF" },
        { assigneeId: "gone", licenseId: "PSL_AF" },
      ],
      agents: [{ name: "Draft agent", type: "InternalCopilot", active: false }],
    });
    const result = computeSavings(snap, withAi({ "Agentforce for Sales": 125 }), { now: NOW });
    expect(find(result, "ai_leavers")?.annualSavings).toBe(125 * 12);
    expect(find(result, "ai_unassigned")?.annualSavings).toBe(8 * 125 * 12);
    // 12 assigned, minus the leaver already counted.
    expect(find(result, "ai_no_agent")?.annualSavings).toBe(11 * 125 * 12);
    expect(find(result, "ai_no_agent")?.detail).toContain("1 built, none active");
    expect(result.byCategory.ai_licenses).toBe((1 + 8 + 11) * 125 * 12);
  });

  it("doesn't flag Agentforce seats when an agent is live or agents weren't readable", () => {
    const base = { userLicenses: seats, permissionSetLicenses: [{ ...agentforce, total: 12 }], aiLicenseAssignments: [] };
    const live = computeSavings(snapshot({ ...base, agents: [{ name: "Sales agent", type: "InternalCopilot", active: true }] }), withAi({ "Agentforce for Sales": 125 }), { now: NOW });
    expect(find(live, "ai_no_agent")).toBeUndefined();
    const unknown = computeSavings(snapshot({ ...base, agents: null }), withAi({ "Agentforce for Sales": 125 }), { now: NOW });
    expect(find(unknown, "ai_no_agent")).toBeUndefined();
  });

  it("counts a priced bundle's leavers but not its spare copies", () => {
    const snap = snapshot({
      users: [user("gone", { lastLoginDate: daysAgo(120) })],
      userLicenses: seats,
      permissionSetLicenses: [{ id: "P1", name: "Einstein Conversation Insights", total: 2000, used: 1 }],
      aiLicenseAssignments: [{ assigneeId: "gone", licenseId: "P1" }],
      agents: [],
    });
    const result = computeSavings(snap, withAi({ "Einstein Conversation Insights": 50 }), { now: NOW });
    expect(find(result, "ai_leavers")?.annualSavings).toBe(50 * 12);
    expect(find(result, "ai_unassigned")).toBeUndefined();
  });
});
