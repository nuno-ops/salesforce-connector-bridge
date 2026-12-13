import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { quoteUrl } from "@/lib/savings/build-options";
import { ownCrmHeadline, YEARS, type OwnCrmEstimate } from "@/lib/savings/own-crm";

export const OWN_CRM_TITLE = "What if you built your own CRM?";

const SIZE_LABEL = { small: "Small", medium: "Medium", large: "Large" } as const;
const TAKE_ON = [
  "Hosting, security and backups",
  "Fixing things and making the changes your team asks for",
  "Moving your data across and checking it",
  "Training the team on the new system",
];

/**
 * Five years on Salesforce against a custom build of the whole org. Locked reports see the verdict only.
 * Outside the savings total: it needs a project, and the figures are estimates to discuss.
 */
export function OwnCrmCard({
  estimate,
  money,
  unlocked,
  calendly,
}: {
  estimate: OwnCrmEstimate;
  money: (n: number) => string;
  unlocked: boolean;
  calendly: string;
}) {
  const e = estimate;
  return (
    <Card id="own-crm" className="scroll-mt-6">
      <CardHeader>
        <CardTitle>{OWN_CRM_TITLE}</CardTitle>
        <CardDescription>
          With AI-assisted development, a CRM built just for your team takes weeks, not years. We sized what you&apos;d need to rebuild
          from your org and compared {YEARS} years of each path. It&apos;s an estimate to talk through, not a quote, so it&apos;s kept out
          of your savings total.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-6">
        <p className={`text-xl font-semibold tracking-[-0.02em] ${e.verdict === "build" ? "text-cobalt" : ""}`}>{ownCrmHeadline(e, money)}</p>

        {!unlocked && (
          <p className="text-sm text-muted-foreground">
            Unlock the full report to see the {YEARS}-year comparison, what you&apos;d have to rebuild and what keeps you on Salesforce.
          </p>
        )}

        {unlocked && (
          <>
            <div className="grid gap-3 sm:grid-cols-3">
              <Stat label="One-off build" value={`${money(e.build.low)} to ${money(e.build.high)}`} />
              <Stat label="Running it, a year" value={`${money(e.running.low)} to ${money(e.running.high)}`} />
              <Stat label={`Salesforce, a year`} value={money(e.stayYearly)} note={e.stayBasis === "invoices" ? "your invoices, after this report's savings" : "your seats, after this report's savings"} />
            </div>

            <CostChart estimate={e} money={money} />

            <div className="grid gap-6 md:grid-cols-2">
              <div className="flex flex-col gap-2">
                <p className="eyebrow">What you&apos;d rebuild</p>
                <ul className="flex flex-col divide-y divide-border text-sm">
                  {e.items.map((i) => (
                    <li key={i.label} className="flex items-start justify-between gap-4 py-2">
                      <span>{i.label}</span>
                      <span className="shrink-0 font-mono text-xs text-muted-foreground">{SIZE_LABEL[i.size]}</span>
                    </li>
                  ))}
                </ul>
              </div>
              <div className="flex flex-col gap-6">
                {e.keepers.length > 0 && (
                  <div className="flex flex-col gap-2">
                    <p className="eyebrow">What keeps you on Salesforce</p>
                    <ul className="list-disc pl-5 text-sm">
                      {e.keepers.map((k) => (
                        <li key={k}>{k}</li>
                      ))}
                    </ul>
                  </div>
                )}
                <div className="flex flex-col gap-2">
                  <p className="eyebrow">What you&apos;d take on</p>
                  <ul className="list-disc pl-5 text-sm text-muted-foreground">
                    {TAKE_ON.map((t) => (
                      <li key={t}>{t}</li>
                    ))}
                  </ul>
                </div>
              </div>
            </div>

            <div className="no-print flex flex-wrap gap-2">
              <Button asChild>
                <a href={quoteUrl(calendly, "own-crm")} target="_blank" rel="noreferrer">
                  Talk it through
                </a>
              </Button>
              <Button asChild variant="outline">
                <a href={quoteUrl(calendly, "own-crm-quote")} target="_blank" rel="noreferrer">
                  Get a fixed quote
                </a>
              </Button>
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}

function Stat({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <div className="rounded-md border border-border p-3">
      <p className="eyebrow">{label}</p>
      <p className="mt-2 font-mono text-lg font-semibold">{value}</p>
      {note && <p className="text-xs text-muted-foreground">{note}</p>}
    </div>
  );
}

/** Cumulative cost of each path, year by year, at the middle of the build range. */
function CostChart({ estimate: e, money }: { estimate: OwnCrmEstimate; money: (n: number) => string }) {
  const build = (e.build.low + e.build.high) / 2;
  const running = (e.running.low + e.running.high) / 2;
  const years = Array.from({ length: YEARS + 1 }, (_, y) => y);
  const stay = years.map((y) => e.stayYearly * y);
  const own = years.map((y) => build + running * y);
  const max = Math.max(...stay, ...own) || 1;
  const W = 600;
  const H = 200;
  const pad = { l: 8, r: 8, t: 12, b: 24 };
  const x = (y: number) => pad.l + (y / YEARS) * (W - pad.l - pad.r);
  const yv = (v: number) => H - pad.b - (v / max) * (H - pad.t - pad.b);
  const path = (vals: number[]) => vals.map((v, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${yv(v).toFixed(1)}`).join(" ");
  return (
    <figure className="flex flex-col gap-2">
      <figcaption className="flex flex-wrap gap-4 text-xs">
        <span className="flex items-center gap-2">
          <span className="inline-block h-0.5 w-5 bg-foreground" /> Staying on Salesforce: {money(e.stayTotal)} over {YEARS} years
        </span>
        <span className="flex items-center gap-2 text-cobalt">
          <span className="inline-block h-0.5 w-5 bg-cobalt" /> Your own CRM: {money(build + running * YEARS)}
        </span>
        <span className="text-muted-foreground">
          {e.breakEvenYear ? `Pays for itself in year ${e.breakEvenYear}` : `Doesn't pay for itself within ${YEARS} years`}
        </span>
      </figcaption>
      <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="img" aria-label={`Cost over ${YEARS} years, staying on Salesforce against building your own CRM`}>
        <line x1={pad.l} x2={W - pad.r} y1={H - pad.b} y2={H - pad.b} className="stroke-border" strokeWidth={1} />
        {years.map((y) => (
          <text key={y} x={x(y)} y={H - 6} textAnchor="middle" className="fill-muted-foreground text-[10px]">
            {y === 0 ? "Now" : `Year ${y}`}
          </text>
        ))}
        <path d={path(stay)} fill="none" className="stroke-foreground" strokeWidth={2} />
        <path d={path(own)} fill="none" className="stroke-cobalt" strokeWidth={2} />
      </svg>
    </figure>
  );
}
