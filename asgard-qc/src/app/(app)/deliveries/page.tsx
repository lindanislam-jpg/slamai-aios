import { ExternalLink } from "lucide-react";
import Link from "next/link";
import { ActionForm } from "@/components/ActionForm";
import { Badge, Card, Empty, fmtDate, fmtDateTime, PageHeader, Tabs } from "@/components/ui";
import { requirePagePermission } from "@/lib/auth";
import { str, type SP } from "@/lib/params";
import { deliveryCounts, listDeliveries, RESOLUTIONS, type DeliveryState } from "@/lib/services/deliveries";
import { reopenDeliveryAction, resolveDeliveryAction } from "./actions";

export const metadata = { title: "Deliveries & MIS" };

const TABS: { key: string; state: DeliveryState; label: string }[] = [
  { key: "missing", state: "NO_MIS", label: "No MIS found" },
  { key: "possible", state: "POSSIBLE", label: "Possible match" },
  { key: "found", state: "MIS_FOUND", label: "MIS on file" },
  { key: "resolved", state: "RESOLVED", label: "Recorded by a person" },
  { key: "overheads", state: "OVERHEAD", label: "Overheads (GEN01)" },
];

/** Older than this with no MIS is shown red. */
const LATE_DAYS = 2;

export default async function DeliveriesPage({ searchParams }: { searchParams: Promise<SP> }) {
  const actor = await requirePagePermission("records.view");
  const sp = await searchParams;
  const tab = TABS.find((t) => t.key === str(sp, "tab")) ?? TABS[0];
  const all = await listDeliveries();
  const counts = deliveryCounts(all);
  const rows = all.filter((r) => r.state === tab.state);
  const canWrite = actor.permissions.has("inspection.write");
  const lastImport = all.reduce<Date | null>((m, r) => (!m || r.importedAt > m ? r.importedAt : m), null);

  return (
    <div>
      <PageHeader
        title="Deliveries & MIS"
        subtitle={
          <>
            Supplier delivery dockets filed in SharePoint, checked against the Material Inspection Sheets (MIS) by PO number. This only shows which paperwork was found — it does not say the goods passed.
            {lastImport && <> Last read from SharePoint {fmtDateTime(lastImport)}.</>}
          </>
        }
      />
      <Tabs base="/deliveries" active={tab.key} tabs={TABS.map((t) => ({ key: t.key, label: t.label, count: counts[t.state] }))} />
      {tab.state === "NO_MIS" && rows.length > 0 && (
        <p className="mb-3 text-sm text-ink-300">
          No MIS with the same PO number was found in SharePoint. Check Teams chat, paper or the app before chasing; if it exists or is not needed, record it here so it leaves this list.
        </p>
      )}
      {rows.length === 0 ? (
        <Empty title={tab.state === "NO_MIS" ? "Every delivery has an MIS or a decision" : "None"} />
      ) : (
        <div className="space-y-2">
          {rows.map((d) => {
            const late = d.state === "NO_MIS" && d.daysSince != null && d.daysSince > LATE_DAYS;
            return (
              <Card key={d.id} pad={false}>
                <div className="grid gap-3 p-3 lg:grid-cols-[1fr_auto]">
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2 text-sm">
                      <span className="font-semibold text-ink-100">{d.poRef ? `PO ${d.poRef}` : "No PO in file name"}</span>
                      <span className="text-ink-300">{d.supplier ?? "Supplier not known"}</span>
                      {d.project ? <Link className="link" href={`/projects/${d.project.id}`}>{d.project.code}</Link> : <span className="text-ink-300">{d.projectCode ?? "—"}{d.projectCode && d.projectCode !== "GEN01" ? " (not in the app)" : ""}</span>}
                      <span className="text-ink-300">Docket {fmtDate(d.docketDate)}</span>
                      {d.state === "NO_MIS" && d.daysSince != null && <Badge tone={late ? "bad" : "warn"} label={`${d.daysSince} day${d.daysSince === 1 ? "" : "s"} without MIS`} />}
                    </div>
                    <div className="text-xs">
                      <a className="link inline-flex items-center gap-1" href={d.url} target="_blank" rel="noreferrer">{d.fileName}<ExternalLink className="h-3 w-3" /></a>
                    </div>
                    {d.mis.length > 0 && (
                      <div className="text-xs text-ink-300">
                        MIS:{" "}
                        {d.mis.map((m, i) => (
                          <span key={m.id}>{i > 0 && " · "}<a className="link" href={m.url} target="_blank" rel="noreferrer">{m.fileName}</a>{m.reportDate ? ` (${fmtDate(m.reportDate)})` : ""}</span>
                        ))}
                      </div>
                    )}
                    {d.state === "POSSIBLE" && (
                      <div className="text-xs text-ink-300">
                        {d.possibleMis.length > 0 && (
                          <>MIS in the same supplier folder (PO not matched):{" "}
                            {d.possibleMis.map((m, i) => (
                              <span key={m.id}>{i > 0 && " · "}<a className="link" href={m.url} target="_blank" rel="noreferrer">{m.fileName}</a>{m.reportDate ? ` (${fmtDate(m.reportDate)})` : ""}</span>
                            ))}. </>
                        )}
                        {d.appMatches.length > 0 && (
                          <>Incoming inspection in the app mentioning this PO:{" "}
                            {d.appMatches.map((a, i) => (
                              <span key={a.id}>{i > 0 && " · "}<Link className="link" href={`/inspections/${a.id}`}>{a.code}</Link></span>
                            ))}. </>
                        )}
                        Check it is the same delivery, then record it below.
                      </div>
                    )}
                    {d.resolution && (
                      <div className="text-xs text-ink-300">
                        {RESOLUTIONS[d.resolution as keyof typeof RESOLUTIONS] ?? d.resolution}: {d.resolutionNote} · {d.resolvedByName}{d.resolvedAt ? `, ${fmtDateTime(d.resolvedAt)}` : ""}
                      </div>
                    )}
                  </div>
                  {canWrite && (d.state === "NO_MIS" || d.state === "POSSIBLE" || d.state === "OVERHEAD") && (
                    <div className="lg:w-80">
                      <ActionForm inline action={resolveDeliveryAction.bind(null, d.id)} submit="Record" submitClass="btn-secondary btn-sm">
                        <select name="kind" className="input" aria-label="What happened" defaultValue={d.state === "OVERHEAD" ? "NOT_NEEDED" : "DONE_ELSEWHERE"}>
                          {Object.entries(RESOLUTIONS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                        </select>
                        <input name="note" required className="input" placeholder="Note, e.g. MIS in Teams chat 24 Nov" aria-label="Note" />
                      </ActionForm>
                    </div>
                  )}
                  {canWrite && d.state === "RESOLVED" && (
                    <div>
                      <ActionForm inline action={reopenDeliveryAction.bind(null, d.id)} submit="Undo" submitClass="btn-ghost btn-sm" confirm="Undo this decision?" />
                    </div>
                  )}
                </div>
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}
