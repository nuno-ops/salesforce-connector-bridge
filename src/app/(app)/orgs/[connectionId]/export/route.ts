import { NextResponse, type NextRequest } from "next/server";
import { requireConnection } from "@/lib/auth";
import { orgUnlocked } from "@/lib/billing/server";
import { savingsCsv } from "@/lib/csv";
import { summarizeContract } from "@/lib/savings/contract";
import { ownCrmEstimate } from "@/lib/savings/own-crm";
import { latestScan } from "@/lib/scan";

export async function GET(_request: NextRequest, { params }: RouteContext<"/orgs/[connectionId]/export">) {
  const { connectionId } = await params;
  const { connection, workspace } = await requireConnection(connectionId);
  const scan = await latestScan(connection.id, { succeededOnly: true });
  if (connection.isSandbox) return new NextResponse("Sandboxes have no savings to export. Connect your production org.", { status: 404 });
  if (!scan?.result) return new NextResponse("Run a scan first.", { status: 404 });
  if (!(await orgUnlocked(workspace.id, scan))) return new NextResponse("Unlock the full report to export.", { status: 402 });
  const ownCrm = scan.snapshot ? ownCrmEstimate(scan.snapshot, scan.result, summarizeContract(scan.snapshot.salesforceAccount, scan.startedAt)) : null;
  const filename = `salesforce-savings-${connection.orgName.replace(/[^a-z0-9]+/gi, "-").toLowerCase()}-${scan.startedAt.toISOString().slice(0, 10)}.csv`;
  return new NextResponse(savingsCsv(scan.result, connection.instanceUrl, ownCrm), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "private, no-store",
    },
  });
}
