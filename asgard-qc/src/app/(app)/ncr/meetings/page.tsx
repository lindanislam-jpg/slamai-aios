import { FilePlus2 } from "lucide-react";
import Link from "next/link";
import { ActionForm } from "@/components/ActionForm";
import { Card, Empty, fmtDate, fmtDateTime, PageHeader, Tabs } from "@/components/ui";
import { requirePagePermission } from "@/lib/auth";
import { str, type SP } from "@/lib/params";
import { candidateCounts, listCandidates } from "@/lib/services/nc-candidates";
import { dismissCandidateAction } from "./actions";

export const metadata = { title: "Meeting Non-conformances" };

const STATUSES = ["OPEN", "ISSUED", "DISMISSED"] as const;

export default async function MeetingNcsPage({ searchParams }: { searchParams: Promise<SP> }) {
  const actor = await requirePagePermission("records.view");
  const sp = await searchParams;
  const tab = ({ open: "OPEN", issued: "ISSUED", dismissed: "DISMISSED" } as const)[(str(sp, "tab") ?? "open") as "open" | "issued" | "dismissed"];
  const status: (typeof STATUSES)[number] = tab ?? "OPEN";
  const [rows, counts] = await Promise.all([listCandidates(status), candidateCounts()]);
  const canIssue = actor.permissions.has("ncr.raise");

  return (
    <div>
      <PageHeader
        title="Meeting Non-conformances"
        subtitle="Problems noted in the morning whiteboard (Daily Management Meeting) and the weekly Thursday meeting. Click Issue NCR to raise one to the responsible department, or mark a note as not an NCR."
      />
      <Tabs
        base="/ncr/meetings"
        active={status.toLowerCase()}
        tabs={[
          { key: "open", label: "To review", count: counts.OPEN ?? 0 },
          { key: "issued", label: "NCR issued", count: counts.ISSUED ?? 0 },
          { key: "dismissed", label: "Not an NCR", count: counts.DISMISSED ?? 0 },
        ] }
      />
      {rows.length === 0 ? (
        <Empty title={status === "OPEN" ? "Nothing to review" : "None yet"}>{status === "OPEN" ? "New problems from the meetings appear here every weekday after 11:00." : ""}</Empty>
      ) : (
        <div className="space-y-3">
          {rows.map((c) => (
            <Card key={c.id} pad={false}>
              <div className="grid gap-3 p-4 lg:grid-cols-[1fr_auto]">
                <div className="min-w-0 space-y-1.5">
                  <div className="flex flex-wrap items-center gap-2 text-xs text-ink-300">
                    <span className="rounded bg-ink-700 px-1.5 py-0.5 font-medium text-ink-100">{c.meeting}</span>
                    <span>{c.noteDate ? fmtDate(c.noteDate) : "undated"}</span>
                    {c.project ? <Link className="link font-semibold" href={`/projects/${c.project.id}?tab=updates`}>{c.project.code}</Link> : c.projectCode ? <span className="font-semibold">{c.projectCode} (not in the app)</span> : <span>General</span>}
                    {c.project && <span className="truncate">{c.project.name}</span>}
                  </div>
                  <p className="whitespace-pre-line text-sm text-ink-100">&ldquo;{c.text}&rdquo;</p>
                  <div className="text-xs text-ink-300">
                    Suggested: {c.suggestedCategory ?? "—"}{c.suggestedDepartment ? ` · ${c.suggestedDepartment}` : ""}{c.componentRef ? ` · ${c.componentRef}` : ""} · <span className="text-ink-400">{c.source}</span>
                  </div>
                  {c.status !== "OPEN" && (
                    <div className="text-xs text-ink-300">
                      {c.status === "ISSUED" ? <>NCR issued{c.ncrId && <> — <Link className="link" href={`/ncr/${c.ncrId}`}>open NCR</Link></>}</> : <>Not an NCR: {c.dismissReason}</>} · {c.decidedByName}{c.decidedAt ? `, ${fmtDateTime(c.decidedAt)}` : ""}
                    </div>
                  )}
                </div>
                {c.status === "OPEN" && canIssue && (
                  <div className="flex flex-col items-stretch gap-2 lg:w-72">
                    <Link className="btn-primary justify-center" href={`/ncr/new?fromNote=${c.id}${c.projectId ? `&projectId=${c.projectId}` : ""}`}><FilePlus2 className="h-4 w-4" />Issue NCR</Link>
                    <ActionForm inline action={dismissCandidateAction.bind(null, c.id)} submit="Not an NCR" submitClass="btn-secondary btn-sm">
                      <input name="reason" required className="input" placeholder="Reason, e.g. covered by NCR-0132" aria-label="Reason it is not an NCR" />
                    </ActionForm>
                  </div>
                )}
              </div>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
