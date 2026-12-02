import type { OrgSnapshot, SnapshotLicense } from "@/lib/salesforce/types";
import type { PriceBook } from "./prices";

/**
 * Salesforce AI licenses: Agentforce, Einstein and Data Cloud permission set licenses.
 *
 * Salesforce bundles many of these for free, often in bulk (flyerclub has 100,000 "Agentforce Coworker"
 * and 200 "Agentforce Sales Coach" it never bought), so a license count alone never makes a saving.
 * A license only gets a dollar figure once the customer enters what they pay for it.
 */

/** Words in a permission set license's label that mark it as an AI license. Also used by the scan query. */
export const AI_LICENSE_TERMS = ["Agent", "Einstein", "Data Cloud", "Prompt", "GPT", "Copilot"] as const;
const AI_LABEL = new RegExp(AI_LICENSE_TERMS.map((t) => t.replace(/ /g, "\\s")).join("|"), "i");
/** Setup, builder and free-feature licenses: nothing anyone pays per user for. */
const NOT_PAID_PER_USER =
  /builder|setup|admin|developer|manager|designer|metadata studio|standard einstein|einstein search|activity capture|included|guest|integration/i;
/** At or above this many, a license is a bundle that came with the contract, not seats someone bought. */
const BUNDLE_SIZE = 1000;
/** More than this many times the org's full licenses also marks a bundle. */
const BUNDLE_SEAT_MULTIPLE = 2;
/** Agentforce per-user add-ons (Sales, Service, Field Service), per user per month at list (salesforce.com/agentforce/pricing, Dec 2026). */
export const AGENTFORCE_ADD_ON_LIST_PRICE = 125;

export const isAiLicense = (label: string) => AI_LABEL.test(label) && !NOT_PAID_PER_USER.test(label);
const isAgentforce = (label: string) => /agentforce/i.test(label);

/** A license Salesforce gave in bulk, so its unassigned count says nothing about seats bought. */
export function isBundled(license: SnapshotLicense, fullSeats: number): boolean {
  if (license.total >= BUNDLE_SIZE) return true;
  return fullSeats > 0 && license.total > fullSeats * BUNDLE_SEAT_MULTIPLE;
}

const fullSeats = (snapshot: OrgSnapshot) => Math.max(0, snapshot.userLicenses.find((l) => l.name === "Salesforce")?.total ?? 0);

/** AI licenses worth asking a price for: ones that could be bought per user, plus any the customer already priced. */
export function aiLicensesToPrice(snapshot: OrgSnapshot, priced: Record<string, number> = {}): SnapshotLicense[] {
  const seats = fullSeats(snapshot);
  return snapshot.permissionSetLicenses.filter(
    (l) => l.name in priced || (isAiLicense(l.name) && l.total > 0 && !isBundled(l, seats)),
  );
}

export interface AiCheckInput {
  /** Users already flagged as frozen or inactive: their main seat is counted, their AI licenses aren't yet. */
  leaverIds: Set<string>;
  noticeHint: string;
}

/**
 * The three AI license checks:
 * 1. priced AI licenses held by frozen or inactive users,
 * 2. priced AI licenses bought but not assigned,
 * 3. priced Agentforce licenses in an org with no live agent.
 * Unpriced licenses that would show a saving become one "add a price" row.
 */
export function aiLicenseChecks(snapshot: OrgSnapshot, prices: PriceBook, input: AiCheckInput) {
  const priced = prices.apps?.aiLicenses ?? {};
  const seats = fullSeats(snapshot);
  const assignments = snapshot.aiLicenseAssignments;
  const agents = snapshot.agents;
  const liveAgents = agents ? agents.filter((a) => a.active).length : null;
  const holders = new Map<string, string[]>();
  for (const a of assignments ?? []) holders.set(a.licenseId, [...(holders.get(a.licenseId) ?? []), a.assigneeId]);

  const recs: AiRecommendation[] = [];
  const waiting = new Set<string>();
  const leaverRows: { license: string; users: number; annual: number }[] = [];
  const unassignedRows: { license: string; seats: number; annual: number }[] = [];
  const noAgentRows: { license: string; seats: number; annual: number }[] = [];

  for (const l of aiLicensesToPrice(snapshot, priced)) {
    const price = priced[l.name];
    const bundled = isBundled(l, seats);
    const leavers = (holders.get(l.id) ?? []).filter((id) => input.leaverIds.has(id)).length;
    // Bundles hand out thousands of spare copies, so their unassigned count is never a saving.
    const unassigned = bundled ? 0 : Math.max(0, l.total - l.used);
    const noAgent = isAgentforce(l.name) && liveAgents === 0 ? Math.max(0, l.used - leavers) : 0;
    if (!price) {
      if (leavers > 0 || unassigned > 0 || noAgent > 0) waiting.add(l.name);
      continue;
    }
    if (leavers > 0) leaverRows.push({ license: l.name, users: leavers, annual: leavers * price * 12 });
    if (unassigned > 0) unassignedRows.push({ license: l.name, seats: unassigned, annual: unassigned * price * 12 });
    if (noAgent > 0) noAgentRows.push({ license: l.name, seats: noAgent, annual: noAgent * price * 12 });
  }

  const list = (rows: { license: string }[]) => rows.map((r) => r.license).join(", ");
  const total = (rows: { annual: number }[]) => rows.reduce((a, r) => a + r.annual, 0);

  if (leaverRows.length) {
    const users = leaverRows.reduce((a, r) => a + r.users, 0);
    recs.push({
      id: "ai_leavers",
      title: `Take back ${users} paid AI ${plural(users, "license")} from frozen or inactive users`,
      detail: `These frozen or inactive users also hold ${list(leaverRows)}. Their main seat is already counted above; this is the AI license on top. Deactivating them frees it, then buy fewer at renewal.${input.noticeHint}`,
      count: users,
      annualSavings: total(leaverRows),
      confidence: "high",
    });
  }
  if (unassignedRows.length) {
    const count = unassignedRows.reduce((a, r) => a + r.seats, 0);
    recs.push({
      id: "ai_unassigned",
      title: `Drop ${count} AI ${plural(count, "license")} nobody has`,
      detail: `${unassignedRows.map((r) => `${r.license}: ${r.seats} not assigned`).join("; ")}. You pay for them, but no one can use them. Buy fewer at renewal, or give them to people who'd otherwise need new ones.${input.noticeHint}`,
      count,
      annualSavings: total(unassignedRows),
      confidence: "high",
    });
  }
  if (noAgentRows.length) {
    const count = noAgentRows.reduce((a, r) => a + r.seats, 0);
    recs.push({
      id: "ai_no_agent",
      title: `Drop ${count} Agentforce ${plural(count, "license")}: no agent is switched on`,
      detail: `${list(noAgentRows)} ${plural(noAgentRows.length, "is", "are")} assigned to ${count} ${plural(count, "user")}, but this org has no active agent${agents && agents.length ? ` (${agents.length} built, none active)` : ""}. Without one, the license gives them nothing to use. Drop it at renewal, or switch an agent on and check it's used first.${input.noticeHint}`,
      count,
      annualSavings: total(noAgentRows),
      confidence: "high",
    });
  }
  if (waiting.size) {
    recs.push({
      id: "ai_licenses_price",
      title: `Check ${waiting.size} AI ${plural(waiting.size, "license")} for unused seats`,
      detail: `${[...waiting].join(", ")} ${plural(waiting.size, "has", "have")} seats that are unassigned, held by inactive users, or have no agent to use. Many AI licenses come free with your contract, so we only count the ones you pay for. Add what you pay per user on the Prices page to see the saving (Agentforce add-ons list at $${AGENTFORCE_ADD_ON_LIST_PRICE} a user a month).`,
      count: waiting.size,
      annualSavings: 0,
      confidence: "medium",
      needsPrice: true,
    });
  }
  return recs;
}

export interface AiRecommendation {
  id: string;
  title: string;
  detail: string;
  count: number;
  annualSavings: number;
  confidence: "high" | "medium" | "low";
  needsPrice?: boolean;
}

const plural = (n: number, one: string, many = `${one}s`) => (n === 1 ? one : many);
