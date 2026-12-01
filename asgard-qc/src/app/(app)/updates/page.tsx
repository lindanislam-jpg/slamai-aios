import Link from "next/link";
import { FilterBar, FilterSelect } from "@/components/fields";
import { Card, Empty, fmtDate, fmtDateTime, PageHeader } from "@/components/ui";
import { requirePagePermission } from "@/lib/auth";
import { projectOptions } from "@/lib/options";
import { str, type SP } from "@/lib/params";
import { lastUpdateImport, latestUpdates } from "@/lib/services/project-updates";

export const metadata = { title: "Production Updates" };

export default async function UpdatesPage({ searchParams }: { searchParams: Promise<SP> }) {
  await requirePagePermission("records.view");
  const sp = await searchParams;
  const projectId = str(sp, "projectId");
  const [groups, projects, last] = await Promise.all([latestUpdates({ projectId, perProject: projectId ? 200 : 6, projects: 100 }), projectOptions(), lastUpdateImport()]);

  return (
    <div>
      <PageHeader
        title="Production Updates"
        subtitle={`What is happening on each project, from the Daily Management Meeting workbook in SharePoint — read every weekday at 11:00.${last ? ` Last read ${fmtDateTime(last.importedAt)}.` : ""}`}
      />
      <FilterBar reset="/updates">
        <FilterSelect name="projectId" label="Project" options={projects} value={projectId} empty="All projects" />
      </FilterBar>
      {groups.length === 0 ? (
        <Empty title="No production updates yet">They are added every weekday at 11:00 from the Daily Management Meeting workbook.</Empty>
      ) : (
        <div className="space-y-4">
          {groups.map((g) => (
            <Card key={g.project.id} title={<span><Link className="link" href={`/projects/${g.project.id}?tab=updates`}>{g.project.code}</Link> <span className="text-sm font-normal text-ink-300">{g.project.name}</span></span>} actions={g.latest ? <span className="text-xs text-ink-300">latest {fmtDate(g.latest)}</span> : undefined} pad={false}>
              {g.delivery && <div className="border-b border-ink-700 px-4 py-2 text-sm"><span className="font-semibold text-gold-300">Delivery:</span> {g.delivery.text}</div>}
              <ul className="divide-y divide-ink-700 text-sm">
                {g.notes.map((n) => (
                  <li key={n.id} className="grid gap-1 px-4 py-2 sm:grid-cols-[7rem_1fr]">
                    <span className="text-xs text-ink-300">{n.noteDate ? fmtDate(n.noteDate) : "undated"}</span>
                    <span className="whitespace-pre-line">{n.text}</span>
                  </li>
                ))}
              </ul>
              {!projectId && <div className="border-t border-ink-700 px-4 py-1.5 text-right"><Link className="link text-xs" href={`/updates?projectId=${g.project.id}`}>All updates for {g.project.code}</Link></div>}
            </Card>
          ))}
        </div>
      )}
      <p className="mt-4 text-[11px] text-ink-400">Copied as written from the Daily Management Meeting workbook, which remains the controlling record. Money figures are never copied.</p>
    </div>
  );
}
