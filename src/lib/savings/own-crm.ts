import { reviewApps } from "@/lib/apps/review";
import type { OrgSnapshot } from "@/lib/salesforce/types";
import { BUILD_HOURLY_RATE } from "./build-options";
import type { ContractSummary } from "./contract";
import type { SavingsResult } from "./engine";

/**
 * "What if you built your own CRM?": five years of staying on Salesforce against an AI-assisted custom build
 * that replaces the whole org. Pure and deterministic. Shown outside the savings total: it's a project, not a cut.
 *
 * Staying is priced after the report's own savings, so the build is compared with the cheapest way to stay.
 * Effort rates are Nuno's AI-assisted build rates (2026-12-13); the day rate is never shown to the customer.
 */

const DAY_RATE = BUILD_HOURLY_RATE.amount * 8;
export const YEARS = 5;
/** Days of work for each thing the org has. */
export const EFFORT = {
  /** Accounts, contacts, leads, opportunities, cases, reports, permissions, email sync: the standard CRM. */
  baseCrm: 10,
  customObject: 0.5,
  screenFlow: 0.5,
  otherFlow: 0.25,
  trigger: 0.25,
  /** Per 1,000 lines of Apex. Lines are estimated from characters, at about 40 per line. */
  apexPerThousandLines: 1,
  /** Per report someone ran in the last 90 days. */
  report: 0.1,
  visualforcePage: 0.5,
  lightningComponent: 0.5,
  /** Each Salesforce feature that is expensive to rebuild: portal, routing, telephony, live agents, CPQ. */
  feature: 7.5,
} as const;
const CHARS_PER_LINE = 40;
/** Moving the data and testing: a tenth of the build, between these bounds. */
const MIGRATION_DAYS = { share: 0.1, min: 5, max: 20 } as const;
/** Upkeep: at least one day a month, or this share of the build a year if more. */
const UPKEEP_MIN_DAYS_PER_YEAR = 12;
const UPKEEP_SHARE = 0.2;
export const HOSTING_YEARLY = 3000;
/** The build range around the estimate. */
const RANGE = { low: 0.8, high: 1.3 } as const;

export type Size = "small" | "medium" | "large";

export interface RebuildItem {
  label: string;
  days: number;
  size: Size;
}

export interface OwnCrmEstimate {
  /** `build`: a custom build costs less over five years even at the high end; `stay`: it costs more even at the low end; `close`: it depends. */
  verdict: "build" | "close" | "stay";
  currency: string;
  /** What staying costs a year, after the report's savings. */
  stayYearly: number;
  /** "invoices" when the yearly bill comes from the org's own invoices, "seats" when from seat prices. */
  stayBasis: "invoices" | "seats";
  build: { low: number; high: number };
  running: { low: number; high: number };
  /** Five-year totals. */
  stayTotal: number;
  buildTotal: { low: number; high: number };
  /** Average a year over five years: positive saves, negative costs more. Low uses the high build cost. */
  annual: { low: number; high: number };
  /** Year the build pays for itself at the middle estimate, `null` when it doesn't within five years. */
  breakEvenYear: number | null;
  items: RebuildItem[];
  /** Salesforce features found that are expensive to rebuild. */
  keepers: string[];
}

const size = (days: number): Size => (days < 5 ? "small" : days <= 20 ? "medium" : "large");
const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

/** `null` when there's nothing to compare: a sandbox, no inventory, no paid seats, or prices in another currency than the build rate. */
export function ownCrmEstimate(
  snapshot: OrgSnapshot,
  result: Pick<SavingsResult, "prices" | "annualSavings" | "sandbox">,
  contract: ContractSummary | null,
): OwnCrmEstimate | null {
  const inv = snapshot.buildInventory;
  const currency = result.prices.currency ?? "USD";
  if (result.sandbox || snapshot.organization.isSandbox || !inv || currency !== BUILD_HOURLY_RATE.currency) return null;

  const seats = (name: string) => Math.max(0, snapshot.userLicenses.find((l) => l.name === name)?.total ?? 0);
  const seatBill = (seats("Salesforce") * result.prices.fullMonthly + seats("Salesforce Platform") * result.prices.platformMonthly) * 12;
  const invoices = contract?.annualSpend && contract.annualSpend.currency === currency && contract.annualSpend.amount > 0 ? contract.annualSpend.amount : null;
  const bill = invoices ?? seatBill;
  const stayYearly = Math.round(bill - result.annualSavings);
  if (seats("Salesforce") === 0 || stayYearly <= 0) return null;

  const items: RebuildItem[] = [];
  const add = (label: string, days: number) => {
    if (days > 0) items.push({ label, days, size: size(days) });
  };
  add("The standard CRM: accounts, contacts, leads, opportunities, cases, permissions and email sync", EFFORT.baseCrm);
  const objects = snapshot.ownCustomObjects ?? 0;
  if (objects) add(`${plural(objects, "custom object")}`, objects * EFFORT.customObject);
  const lines = Math.round(inv.apexChars / CHARS_PER_LINE);
  if (inv.apexClasses) add(`${plural(inv.apexClasses, "piece")} of custom code (about ${plural(Math.round(lines / 1000) * 1000 || lines, "line")})`, (lines / 1000) * EFFORT.apexPerThousandLines);
  if (inv.triggers) add(plural(inv.triggers, "trigger"), inv.triggers * EFFORT.trigger);
  const flows = inv.screenFlows + inv.otherFlows;
  if (flows) add(`${plural(flows, "automation")} (${inv.screenFlows} with screens)`, inv.screenFlows * EFFORT.screenFlow + inv.otherFlows * EFFORT.otherFlow);
  if (inv.reportsUsed) add(`${plural(inv.reportsUsed, "report")} people ran in the last 90 days`, inv.reportsUsed * EFFORT.report);
  const pages = (inv.visualforcePages ?? 0) + (inv.lightningComponents ?? 0);
  if (pages) add(`${plural(pages, "custom page")} and component${pages === 1 ? "" : "s"}`, (inv.visualforcePages ?? 0) * EFFORT.visualforcePage + (inv.lightningComponents ?? 0) * EFFORT.lightningComponent);

  const keepers: string[] = [];
  const liveAgents = (snapshot.agents ?? []).filter((a) => a.active).length;
  if (liveAgents) keepers.push(`${plural(liveAgents, "live Agentforce agent")}`);
  if (inv.routingFlows) keepers.push("Case routing (Omni-Channel)");
  if (inv.sites) keepers.push(inv.sites === 1 ? "A customer or partner portal" : `${inv.sites} customer or partner portals`);
  const tools = reviewApps(snapshot).tools;
  if (tools.some((t) => t.category === "Telephony")) keepers.push("Phone system connected to Salesforce");
  if ((snapshot.installedPackages ?? []).some((p) => p.namespace === "SBQQ")) keepers.push("Salesforce CPQ (quotes)");
  for (const k of keepers) add(k, EFFORT.feature);
  const mobile = snapshot.pageUsage?.mobileUserIds?.length ?? 0;
  if (mobile) keepers.push(`${plural(mobile, "person", "people")} using the Salesforce mobile app`);

  const buildDays = items.reduce((a, i) => a + i.days, 0);
  const migration = Math.min(MIGRATION_DAYS.max, Math.max(MIGRATION_DAYS.min, buildDays * MIGRATION_DAYS.share));
  const oneOff = (k: number) => Math.round((buildDays * k + migration) * DAY_RATE);
  const runningFor = (build: number) => Math.round(Math.max(UPKEEP_MIN_DAYS_PER_YEAR * DAY_RATE, UPKEEP_SHARE * build) + HOSTING_YEARLY);
  const build = { low: oneOff(RANGE.low), high: oneOff(RANGE.high) };
  const running = { low: runningFor(build.low), high: runningFor(build.high) };
  const stayTotal = stayYearly * YEARS;
  const buildTotal = { low: build.low + running.low * YEARS, high: build.high + running.high * YEARS };
  const annual = { low: Math.round((stayTotal - buildTotal.high) / YEARS), high: Math.round((stayTotal - buildTotal.low) / YEARS) };
  const verdict = annual.low > 0 ? "build" : annual.high < 0 ? "stay" : "close";

  const mid = { build: oneOff(1), running: runningFor(oneOff(1)) };
  let breakEvenYear: number | null = null;
  for (let y = 1; y <= YEARS; y++) {
    if (mid.build + mid.running * y <= stayYearly * y) {
      breakEvenYear = y;
      break;
    }
  }

  return {
    verdict,
    currency,
    stayYearly,
    stayBasis: invoices ? "invoices" : "seats",
    build,
    running,
    stayTotal,
    buildTotal,
    annual,
    breakEvenYear,
    items: items.sort((a, b) => b.days - a.days),
    keepers,
  };
}

/** One line for the verdict, used on the report, the free scan, print and CSV. */
export function ownCrmHeadline(e: OwnCrmEstimate, money: (n: number) => string): string {
  if (e.verdict === "build") return `A custom CRM could save about ${money(e.annual.low)} to ${money(e.annual.high)} a year`;
  if (e.verdict === "stay") return `Stay on Salesforce: a custom build would cost about ${money(-e.annual.high * YEARS)} to ${money(-e.annual.low * YEARS)} more over ${YEARS} years`;
  return `Too close to call: between saving ${money(Math.max(0, e.annual.high))} and costing ${money(Math.max(0, -e.annual.low))} a year`;
}
