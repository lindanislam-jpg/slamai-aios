import { FilterBar, FilterInput, FilterSelect } from "@/components/fields";
import { PackFolderAttach } from "@/components/packs/PackFolderAttach";
import { Crumbs, PackFolderGrid, type PackFolderCard } from "@/components/packs/PackFolders";
import Link from "next/link";
import { PackPdfUpload } from "@/components/packs/PackPdfUpload";
import { PROJECT_FILE_EXTENSIONS } from "@/lib/domain/constants";
import { PackSummary, PackTable, RecordPackForm } from "@/components/packs/PackViews";
import { getSetting } from "@/lib/settings";
import { storage } from "@/lib/storage";
import { Card, Empty, PageHeader, Stat } from "@/components/ui";
import { requirePagePermission } from "@/lib/auth";
import { projectOptions } from "@/lib/options";
import { str, type SP } from "@/lib/params";
import { DISCIPLINES, listPacks, packCounts, packGroupFolders, packProjectFolders, packsInGroup, packStageLabel, packTargets, packWithFiles } from "@/lib/services/quality-packs";

export const metadata = { title: "Quality Packs" };

export default async function QualityPacksPage({ searchParams }: { searchParams: Promise<SP> }) {
  const actor = await requirePagePermission("records.view");
  const sp = await searchParams;
  const projectId = str(sp, "projectId");
  const stageRaw = str(sp, "stage");
  const stage = stageRaw === "ISSUED" || stageRaw === "RETURNED" ? stageRaw : null;
  const discipline = str(sp, "discipline");
  const q = str(sp, "q");
  const msg = str(sp, "msg");
  const packId = str(sp, "packId");
  const listView = str(sp, "view") === "list";
  const [rows, counts, projects, limits, targets] = await Promise.all([listPacks({ projectId, stage, discipline, q }), packCounts({ projectId }), projectOptions(), getSetting("uploadLimits"), packTargets(projectId)]);
  const returned = counts.reduce((n, c) => n + c.returned, 0);
  const issued = counts.reduce((n, c) => n + c.issued, 0);
  const canWrite = actor.permissions.has("inspection.write");
  const back = `/quality-packs?${new URLSearchParams(Object.entries({ projectId, stage, discipline, q }).filter((e): e is [string, string] => !!e[1])).toString()}`;
  const hrefFor = (id: string, s?: string) => `/quality-packs?projectId=${id}${s ? `&stage=${s}` : ""}`;
  const showUploads = !packId && !(projectId && !q && !listView);
  const folderView = !q && !listView && (packId || (!projectId && !stage && !discipline) || (projectId && !stage && !discipline) || (projectId && stage && discipline));

  return (
    <div>
      <PageHeader title="Quality Packs" subtitle="Inspection and QC packs per project and discipline: issued to the shop floor, and returned completed. Open a project folder to see its packs and download the files." />
      {msg && <p className="mb-4 rounded-lg border border-gold-600/50 bg-gold-500/10 px-4 py-3 text-sm" role="status">{msg}</p>}
      <div className="mb-5 grid grid-cols-2 gap-3 sm:grid-cols-3">
        <Stat label="Returned packs" value={returned} tone="ok" href="/quality-packs?stage=RETURNED" />
        <Stat label="Issued, not back" value={issued} tone={issued ? "warn" : undefined} href="/quality-packs?stage=ISSUED" />
        <Stat label="Projects with packs" value={counts.length} />
      </div>
      {!folderView && counts.length > 0 && <Card title="By project" pad={false} className="mb-5"><PackSummary counts={counts} hrefFor={hrefFor} /></Card>}
      {folderView && <div className="mb-6"><PackFolderView projectId={projectId} discipline={discipline} stage={stage} packId={packId} projects={projects} /></div>}
      {showUploads && canWrite && targets.length > 0 && (
        <Card title="Attach the pack files from your OneDrive folders" className="mb-5">
          <PackFolderAttach packs={targets} extensions={PROJECT_FILE_EXTENSIONS} maxFileMb={limits.maxFileMb} direct={storage().driver === "vercel-blob"} />
        </Card>
      )}
      {showUploads && canWrite && (
        <Card title="Add packs from PDFs" className="mb-5">
          <PackPdfUpload projects={projects} direct={storage().driver === "vercel-blob"} maxFileMb={limits.maxFileMb} />
          <details className="mt-4 border-t border-ink-700 pt-3"><summary className="cursor-pointer text-sm text-ink-300">No PDF? Record a pack by typing</summary><div className="mt-3"><RecordPackForm projects={projects} back={back} /></div></details>
        </Card>
      )}
      {folderView ? null : (
      <>
      <FilterBar reset="/quality-packs">
        <FilterSelect name="projectId" label="Project" options={projects} value={projectId} empty="All projects" />
        <FilterSelect name="stage" label="Status" options={[{ value: "RETURNED", label: "Returned" }, { value: "ISSUED", label: "Issued (not back)" }]} value={stage} empty="All" />
        <FilterSelect name="discipline" label="Discipline" options={DISCIPLINES.map((d) => ({ value: d, label: d }))} value={discipline} empty="All" />
        <FilterInput name="q" label="Search" value={q} placeholder="Pack or file name" />
      </FilterBar>
      {rows.length === 0 ? <Empty title="No quality packs match">{counts.length ? "Clear the filters to see all packs." : "Packs appear here once imported from SharePoint or recorded above."}</Empty> : (
        <Card title={`${rows.length} pack(s)${rows.length === 1000 ? " — first 1000, use the filters" : ""}`} pad={false}><PackTable rows={rows} canWrite={canWrite} back={back} /></Card>
      )}
      </>
      )}
    </div>
  );
}

const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
const mb = (b: number) => (b >= 1_048_576 ? `${(b / 1_048_576).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);

/** Folders: all projects → project (discipline · stage) → packs → one pack's files. */
async function PackFolderView({ projectId, discipline, stage, packId, projects }: { projectId: string | null; discipline: string | null; stage: "ISSUED" | "RETURNED" | null; packId: string | null; projects: { value: string; label: string }[] }) {
  const projectLabel = (id: string) => projects.find((p) => p.value === id)?.label ?? "Project";
  const listLink = (extra = "") => <Link className="link" href={`/quality-packs?view=list${extra}`}>Show as a list</Link>;

  if (packId) {
    const d = await packWithFiles(packId);
    if (!d) return <Empty title="Pack not found" />;
    const { pack } = d;
    const groupHref = `/quality-packs?projectId=${pack.project.id}&discipline=${encodeURIComponent(pack.discipline)}&stage=${pack.stage}`;
    const main = pack.projectFile && !pack.projectFile.removedAt ? pack.projectFile : null;
    const total = d.folders.reduce((n, f) => n + f.files.length, 0) + (main ? 1 : 0);
    return (
      <>
        <Crumbs items={[{ label: "All projects", href: "/quality-packs" }, { label: `${pack.project.code} — ${pack.project.name}`, href: `/quality-packs?projectId=${pack.project.id}` }, { label: `${pack.discipline} · ${packStageLabel(pack.stage)}`, href: groupHref }, { label: pack.name }]} right={pack.sourceUrl ? <a className="link" href={pack.sourceUrl} target="_blank" rel="noreferrer">Open in SharePoint</a> : undefined} />
        <p className="mb-3 text-sm text-ink-300">{pack.code} · {plural(total, "file")} in the app{pack.returnedAt ? ` · returned ${pack.returnedAt.toLocaleDateString("en-GB")}` : ""}. Files download as they were stored, unchanged.</p>
        {main && (
          <Card className="mb-4" pad={false}><FileRows files={[main]} /></Card>
        )}
        {d.folders.map((g) => (
          <Card key={g.folder || "_"} title={<span className="flex items-center gap-2">{g.folder ? g.folder.replace(/\//g, " › ") : "Files"}<span className="text-xs font-normal text-ink-300">{plural(g.files.length, "file")}</span></span>} className="mb-4" pad={false}>
            <FileRows files={g.files} />
          </Card>
        ))}
        {!total && <Empty title="No files from this pack are in the app yet">{pack.sourceUrl ? <a className="link" href={pack.sourceUrl} target="_blank" rel="noreferrer">Open it in SharePoint</a> : "They are still only in SharePoint."}</Empty>}
        {d.notInApp.length > 0 && (
          <details className="mt-2 text-sm text-ink-300"><summary className="cursor-pointer">{plural(d.notInApp.length, "file")} listed in SharePoint but not in the app yet</summary><ul className="mt-2 list-inside list-disc">{d.notInApp.map((n) => <li key={n}>{n}</li>)}</ul></details>
        )}
      </>
    );
  }

  if (projectId && discipline && stage) {
    const packs = await packsInGroup(projectId, discipline, stage);
    const items: PackFolderCard[] = packs.map((p) => {
      const inApp = p._count.attachedFiles + (p.projectFile && !p.projectFile.removedAt ? 1 : 0);
      const isFolder = p.kind === "folder" || p._count.attachedFiles > 1;
      return {
        key: p.id,
        kind: isFolder ? "folder" : "file",
        title: p.name,
        subtitle: p.code,
        lines: [inApp ? <span className="text-ok-400">{plural(inApp, "file")} in the app</span> : <span className="text-ink-300">{p.kind === "folder" ? `Folder${p.fileCount ? ` of ${p.fileCount} files` : ""} — in SharePoint` : "In SharePoint"}</span>],
        href: `/quality-packs?packId=${p.id}`,
      };
    });
    return (
      <>
        <Crumbs items={[{ label: "All projects", href: "/quality-packs" }, { label: projectLabel(projectId), href: `/quality-packs?projectId=${projectId}` }, { label: `${discipline} · ${packStageLabel(stage)}` }]} right={listLink(`&projectId=${projectId}&discipline=${encodeURIComponent(discipline)}&stage=${stage}`)} />
        <p className="mb-3 text-sm text-ink-300">{plural(packs.length, "pack")}. Open one to see its files.</p>
        {items.length ? <PackFolderGrid items={items} /> : <Empty title="No packs here" />}
      </>
    );
  }

  if (projectId) {
    const groups = await packGroupFolders(projectId);
    const items: PackFolderCard[] = groups.map((g) => ({
      key: `${g.discipline}|${g.stage}`,
      title: `${g.discipline} · ${packStageLabel(g.stage)}`,
      lines: [plural(g.packs, "pack"), g.files ? <span className="text-ok-400">{plural(g.files, "file")} in the app</span> : <span className="text-ink-300">Files in SharePoint</span>],
      href: `/quality-packs?projectId=${projectId}&discipline=${encodeURIComponent(g.discipline)}&stage=${g.stage}`,
    }));
    return (
      <>
        <Crumbs items={[{ label: "All projects", href: "/quality-packs" }, { label: projectLabel(projectId) }]} right={listLink(`&projectId=${projectId}`)} />
        {items.length ? <PackFolderGrid items={items} /> : <Empty title="No quality packs for this project yet" />}
      </>
    );
  }

  const folders = await packProjectFolders();
  const items: PackFolderCard[] = folders.map((c) => ({
    key: c.project.id,
    title: c.project.code,
    subtitle: c.project.name,
    lines: [<><span className="text-ok-400">{c.returned} returned</span> · {c.issued} issued, not back</>, c.files ? <span className="text-ok-400">{plural(c.files, "file")} in the app</span> : <span className="text-ink-300">Files in SharePoint</span>],
    href: `/quality-packs?projectId=${c.project.id}`,
  }));
  return (
    <>
      <Crumbs items={[{ label: "All projects" }]} right={listLink()} />
      {items.length ? <PackFolderGrid items={items} /> : <Empty title="No quality packs yet" />}
    </>
  );
}

function FileRows({ files }: { files: { id: string; code: string; fileName: string; sizeBytes: number }[] }) {
  return (
    <ul className="divide-y divide-ink-700">
      {files.map((f) => (
        <li key={f.id} className="flex items-center gap-3 px-4 py-2 text-sm">
          <span className="min-w-0 flex-1 truncate" title={f.fileName}>{f.fileName}</span>
          <span className="text-xs text-ink-300">{f.code} · {mb(f.sizeBytes)}</span>
          <a className="btn-secondary btn-sm" href={`/api/files/project-file/${f.id}`}>Download</a>
        </li>
      ))}
    </ul>
  );
}
