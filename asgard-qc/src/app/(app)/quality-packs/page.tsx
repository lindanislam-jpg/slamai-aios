import { FilterBar, FilterInput, FilterSelect } from "@/components/fields";
import { PackFolderAttach } from "@/components/packs/PackFolderAttach";
import { Crumbs, PackFolderGrid, type PackFolderCard } from "@/components/packs/PackFolders";
import Link from "next/link";
import { PackPdfUpload } from "@/components/packs/PackPdfUpload";
import { PROJECT_FILE_EXTENSIONS } from "@/lib/domain/constants";
import { PackSummary, PackTable, RecordPackForm } from "@/components/packs/PackViews";
import { getSetting } from "@/lib/settings";
import { storage } from "@/lib/storage";
import { Badge, Card, Empty, fmtDate, PageHeader, Stat } from "@/components/ui";
import { clearSignoffReviewAction, confirmSignoffGapAction, markReturnedAction, notASignoffGapAction } from "./actions";
import { requirePagePermission } from "@/lib/auth";
import { projectOptions } from "@/lib/options";
import { str, type SP } from "@/lib/params";
import { describeGaps, type SignoffGap, signoffByFile, signoffChecks, type SignoffListRow, summariseSignoffs } from "@/lib/services/signoff";
import { chaseCounts, type ChaseRow, DISCIPLINES, listPacks, packChase, packCounts, packGroupFolders, packProjectFolders, packsInGroup, packStageLabel, packTargets, packWithFiles } from "@/lib/services/quality-packs";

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
  const fileId = str(sp, "file");
  const listView = str(sp, "view") === "list";
  const chaseView = str(sp, "chase") === "1";
  const signoffView = str(sp, "signoff") === "1";
  const pageNo = Number(str(sp, "page")) || null;
  const [rows, counts, projects, limits, targets] = await Promise.all([listPacks({ projectId, stage, discipline, q }), packCounts({ projectId }), projectOptions(), getSetting("uploadLimits"), packTargets(projectId)]);
  const returned = counts.reduce((n, c) => n + c.returned, 0);
  const chase = await packChase();
  const notBack = chase.filter((c) => c.status === "out").length;
  const signoffs = await signoffChecks();
  const so = summariseSignoffs(signoffs);
  const canWrite = actor.permissions.has("inspection.write");
  const back = `/quality-packs?${new URLSearchParams(Object.entries({ projectId, stage, discipline, q }).filter((e): e is [string, string] => !!e[1])).toString()}`;
  const hrefFor = (id: string, s?: string) => `/quality-packs?projectId=${id}${s ? `&stage=${s}` : ""}`;
  const otherView = chaseView || signoffView;
  const showUploads = !otherView && !packId && !(projectId && !q && !listView);
  const folderView = !otherView && !q && !listView && (packId || (!projectId && !stage && !discipline) || (projectId && !stage && !discipline) || (projectId && stage && discipline));

  return (
    <div>
      <PageHeader title="Quality Packs" subtitle="Inspection and QC packs per project and discipline: issued to the shop floor, and returned completed. Open a project folder to see its packs and download the files." />
      {msg && <p className="mb-4 rounded-lg border border-gold-600/50 bg-gold-500/10 px-4 py-3 text-sm" role="status">{msg}</p>}
      <div className="mb-5 grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Stat label="Returned packs" value={returned} tone="ok" href="/quality-packs?stage=RETURNED" />
        <Stat label="Not back yet" value={notBack} tone={notBack ? "warn" : undefined} href="/quality-packs?chase=1" />
        <Stat label="Sign-off flags to check" value={so.toReview} tone={so.toReview ? "warn" : so.checked ? "ok" : undefined} href="/quality-packs?signoff=1" sub={so.checked ? `${so.ok} of ${so.checked} files fully signed` : "Not run yet"} title="Returned pack files whose Final QC Release signature or date box looks empty or unclear" />
        <Stat label="Projects with packs" value={counts.length} />
      </div>
      {!folderView && !otherView && counts.length > 0 && <Card title="By project" pad={false} className="mb-5"><PackSummary counts={counts} hrefFor={hrefFor} /></Card>}
      {chaseView && <ChaseView rows={chase} projectId={projectId} canWrite={canWrite} />}
      {signoffView && <SignoffView rows={signoffs} projectId={projectId} canWrite={canWrite} />}
      {folderView && <div className="mb-6"><PackFolderView projectId={projectId} discipline={discipline} stage={stage} packId={packId} fileId={fileId} projects={projects} chase={chase} pageNo={pageNo} /></div>}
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
      {folderView || otherView ? null : (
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
async function PackFolderView({ projectId, discipline, stage, packId, fileId, projects, chase, pageNo }: { chase: ChaseRow[]; pageNo: number | null; projectId: string | null; discipline: string | null; stage: "ISSUED" | "RETURNED" | null; packId: string | null; fileId: string | null; projects: { value: string; label: string }[] }) {
  const projectLabel = (id: string) => projects.find((p) => p.value === id)?.label ?? "Project";
  const listLink = (extra = "") => <Link className="link" href={`/quality-packs?view=list${extra}`}>Show as a list</Link>;

  if (packId) {
    const d = await packWithFiles(packId);
    if (!d) return <Empty title="Pack not found" />;
    const { pack } = d;
    const groupHref = `/quality-packs?projectId=${pack.project.id}&discipline=${encodeURIComponent(pack.discipline)}&stage=${pack.stage}`;
    const main = pack.projectFile && !pack.projectFile.removedAt ? pack.projectFile : null;
    const total = d.folders.reduce((n, f) => n + f.files.length, 0) + (main ? 1 : 0);
    const ordered = [...(main ? [{ ...main, folder: "" }] : []), ...d.folders.flatMap((g) => g.files.map((f) => ({ ...f, folder: g.folder })))];
    const pdfs = ordered.filter((f) => isPdf(f.fileName));
    const at = fileId ? pdfs.findIndex((f) => f.id === fileId) : -1;
    const viewing = at >= 0 ? pdfs[at] : null;
    const viewHref = (id: string) => `/quality-packs?packId=${pack.id}&file=${id}#viewer`;
    const checks = await signoffByFile(ordered.map((f) => f.id));
    const viewingCheck = viewing ? checks.get(viewing.id) : undefined;
    return (
      <>
        <Crumbs items={[{ label: "All projects", href: "/quality-packs" }, { label: `${pack.project.code} — ${pack.project.name}`, href: `/quality-packs?projectId=${pack.project.id}` }, { label: `${pack.discipline} · ${packStageLabel(pack.stage)}`, href: groupHref }, { label: pack.name }]} right={pack.sourceUrl ? <a className="link" href={pack.sourceUrl} target="_blank" rel="noreferrer">Open in SharePoint</a> : undefined} />
        <p className="mb-3 text-sm text-ink-300">{pack.code} · {plural(total, "file")} in the app{pack.returnedAt ? ` · returned ${pack.returnedAt.toLocaleDateString("en-GB")}` : ""}. Files download as they were stored, unchanged.</p>
        {viewing && (
          <div id="viewer" className="card mb-4 scroll-mt-24 overflow-hidden">
            <div className="flex flex-wrap items-center gap-2 border-b border-ink-700 px-4 py-2 text-sm">
              <span className="min-w-0 flex-1 truncate font-semibold text-ink-100" title={viewing.fileName}>{viewing.folder ? `${viewing.folder.replace(/\//g, " › ")} › ` : ""}{viewing.fileName}</span>
              <span className="text-xs text-ink-300">{at + 1} of {pdfs.length}</span>
              {at > 0 ? <Link className="btn-secondary btn-sm" href={viewHref(pdfs[at - 1].id)}>‹ Previous</Link> : <span className="btn-secondary btn-sm pointer-events-none opacity-40">‹ Previous</span>}
              {at < pdfs.length - 1 ? <Link className="btn-secondary btn-sm" href={viewHref(pdfs[at + 1].id)}>Next ›</Link> : <span className="btn-secondary btn-sm pointer-events-none opacity-40">Next ›</span>}
              <a className="btn-secondary btn-sm" href={`/api/files/pdf/${viewing.id}`} target="_blank" rel="noreferrer">Open full screen</a>
              <a className="btn-secondary btn-sm" href={`/api/files/project-file/${viewing.id}`}>Download</a>
              <Link className="btn-secondary btn-sm" href={`/quality-packs?packId=${pack.id}`} aria-label="Close viewer">✕</Link>
            </div>
            {viewingCheck?.status === "gaps" && (
              <p className="border-b border-ink-700 bg-warn-500/10 px-4 py-2 text-sm">
                <strong className="text-warn-400">Sign-off check:</strong> {describeGaps(viewingCheck.gaps)} — empty or unclear on {gapPages(viewingCheck.gaps)}.{" "}
                {viewingCheck.reviewOutcome === "confirmed" ? "A person confirmed it is missing." : viewingCheck.reviewOutcome === "false_alarm" ? "A person checked: not a gap." : <>Look at the page and record what you find on the <Link className="link" href="/quality-packs?signoff=1">sign-off check</Link>.</>}
              </p>
            )}
            <p className="px-4 py-2 text-xs text-ink-300 sm:hidden">On a phone, tap <strong>Open full screen</strong> if the PDF does not show below.</p>
            <iframe key={`${viewing.id}-${pageNo ?? 1}`} src={`/api/files/pdf/${viewing.id}${pageNo ? `#page=${pageNo}` : ""}`} title={viewing.fileName} className="block h-[80vh] w-full bg-white" />
          </div>
        )}
        {main && (
          <Card className="mb-4" pad={false}><FileRows files={[main]} viewHref={viewHref} current={viewing?.id} checks={checks} /></Card>
        )}
        {d.folders.map((g) => (
          <Card key={g.folder || "_"} title={<span className="flex items-center gap-2">{g.folder ? g.folder.replace(/\//g, " › ") : "Files"}<span className="text-xs font-normal text-ink-300">{plural(g.files.length, "file")}</span></span>} className="mb-4" pad={false}>
            <FileRows files={g.files} viewHref={viewHref} current={viewing?.id} checks={checks} />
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
    const status = new Map(chase.map((c) => [c.id, c]));
    const order = { out: 0, back: 1, reference: 2 } as const;
    if (stage === "ISSUED") packs.sort((a, b) => order[status.get(a.id)?.status ?? "out"] - order[status.get(b.id)?.status ?? "out"]);
    const items: PackFolderCard[] = packs.map((p) => {
      const c = status.get(p.id);
      const inApp = p._count.attachedFiles + (p.projectFile && !p.projectFile.removedAt ? 1 : 0);
      const isFolder = p.kind === "folder" || p._count.attachedFiles > 1;
      return {
        key: p.id,
        kind: isFolder ? "folder" : "file",
        title: p.name,
        subtitle: p.code,
        lines: [
          ...(c ? [c.status === "out" ? <span className="font-semibold text-warn-400">Not back yet</span> : c.status === "back" ? <span className="text-ok-400" title={c.matchedWith}>Probably back: {c.matchedWith} <span className="text-ink-400">(matched by name — check)</span></span> : <span className="text-ink-300">Reference (weld map / template / image) — not expected back</span>] : []),
          inApp ? <span className="text-ok-400">{plural(inApp, "file")} in the app</span> : <span className="text-ink-300">{p.kind === "folder" ? `Folder${p.fileCount ? ` of ${p.fileCount} files` : ""} — in SharePoint` : "In SharePoint"}</span>],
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
      lines: [plural(g.packs, "pack"), ...(g.stage === "ISSUED" ? [chaseLine(chase.filter((c) => c.project.id === projectId && c.discipline === g.discipline))] : []), g.files ? <span className="text-ok-400">{plural(g.files, "file")} in the app</span> : <span className="text-ink-300">Files in SharePoint</span>],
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
  const cc = chaseCounts(chase);
  const items: PackFolderCard[] = folders.map((c) => ({
    key: c.project.id,
    title: c.project.code,
    subtitle: c.project.name,
    lines: [<><span className="text-ok-400">{c.returned} returned</span>{cc.get(c.project.id)?.out ? <> · <span className="text-warn-400">{cc.get(c.project.id)!.out} not back yet</span></> : null}</>, c.files ? <span className="text-ok-400">{plural(c.files, "file")} in the app</span> : <span className="text-ink-300">Files in SharePoint</span>],
    href: `/quality-packs?projectId=${c.project.id}`,
  }));
  return (
    <>
      <Crumbs items={[{ label: "All projects" }]} right={listLink()} />
      {items.length ? <PackFolderGrid items={items} /> : <Empty title="No quality packs yet" />}
    </>
  );
}

const isPdf = (name: string) => /\.pdf$/i.test(name);

type FileChecks = Awaited<ReturnType<typeof signoffByFile>>;

function SignoffBadge({ c }: { c?: FileChecks extends Map<string, infer V> ? V : never }) {
  if (!c || c.status === "no_block") return null;
  if (c.status === "ok") return <span title="Every Final QC Release signature and date box has handwriting in it"><Badge tone="ok" label="Signed" /></span>;
  if (c.reviewOutcome === "false_alarm") return <span title="Flagged, then checked by a person: not a gap"><Badge tone="neutral" label="Checked: OK" /></span>;
  if (c.reviewOutcome === "confirmed") return <span title={describeGaps(c.gaps)}><Badge tone="bad" label="Signature missing" /></span>;
  return <span title={`${describeGaps(c.gaps)} — empty or unclear, check`}><Badge tone="warn" label="Check sign-off" /></span>;
}

const gapPages = (gaps: SignoffGap[]) => {
  const ps = [...new Set(gaps.map((g) => g.page))];
  return ps.length === 1 ? `page ${ps[0]}` : `pages ${ps.join(", ")}`;
};

function FileRows({ files, viewHref, current, checks }: { files: { id: string; code: string; fileName: string; sizeBytes: number }[]; viewHref: (id: string) => string; current?: string; checks?: FileChecks }) {
  return (
    <ul className="divide-y divide-ink-700">
      {files.map((f) => (
        <li key={f.id} className={`flex items-center gap-3 px-4 py-2 text-sm ${f.id === current ? "bg-gold-500/10" : ""}`}>
          {isPdf(f.fileName) ? <Link className="link min-w-0 flex-1 truncate" href={viewHref(f.id)} title={f.fileName}>{f.fileName}</Link> : <span className="min-w-0 flex-1 truncate" title={f.fileName}>{f.fileName}</span>}
          <SignoffBadge c={checks?.get(f.id)} />
          <span className="text-xs text-ink-300">{f.code} · {mb(f.sizeBytes)}</span>
          {isPdf(f.fileName) && <Link className="btn-primary btn-sm" href={viewHref(f.id)}>View</Link>}
          <a className="btn-secondary btn-sm" href={`/api/files/project-file/${f.id}`}>Download</a>
        </li>
      ))}
    </ul>
  );
}

function chaseLine(rows: ChaseRow[]) {
  const n = (s: string) => rows.filter((r) => r.status === s).length;
  return <><span className={n("out") ? "text-warn-400" : "text-ok-400"}>{n("out")} not back yet</span> · {n("back")} probably back · {n("reference")} reference</>;
}

/** The chase list: issued packs with no returned file found for the same unit. */
function ChaseView({ rows, projectId, canWrite }: { rows: ChaseRow[]; projectId: string | null; canWrite: boolean }) {
  const mine = projectId ? rows.filter((r) => r.project.id === projectId) : rows;
  const out = mine.filter((r) => r.status === "out");
  const back = mine.filter((r) => r.status === "back");
  const byProject = new Map<string, ChaseRow[]>();
  for (const r of out) byProject.set(r.project.id, [...(byProject.get(r.project.id) ?? []), r]);
  const backHref = `/quality-packs?chase=1${projectId ? `&projectId=${projectId}` : ""}`;
  return (
    <div className="mb-6">
      <Crumbs items={[{ label: "All projects", href: "/quality-packs" }, { label: "Packs not back yet" }]} right={<Link className="link" href="/quality-packs?view=list&stage=ISSUED">Every issued pack</Link>} />
      <p className="mb-3 text-sm text-ink-300">
        {plural(out.length, "issued pack")} with no returned pack found for the same unit. Weld maps, blank templates and images are left out, and so are issued packs
        whose unit already has a returned file ({back.length}, matched by name — check them below). Nothing here is changed automatically; mark a pack returned when it is back.
      </p>
      {[...byProject.values()].map((list) => (
        <Card key={list[0].project.id} title={<span className="flex items-center gap-2"><Link className="link" href={`/quality-packs?projectId=${list[0].project.id}`}>{list[0].project.code}</Link><span className="text-xs font-normal text-ink-300">{list[0].project.name} · {list.length} not back</span></span>} className="mb-4" pad={false}>
          <div className="table-wrap">
            <table className="tbl">
              <thead><tr><th>Pack</th><th>Discipline</th><th>Listed since</th><th>Source</th>{canWrite && <th />}</tr></thead>
              <tbody>
                {list.map((p) => (
                  <tr key={p.id}>
                    <td><div className="font-medium">{p.name}</div><div className="text-[11px] text-ink-400">{p.code}</div></td>
                    <td className="text-xs">{p.discipline}</td>
                    <td className="whitespace-nowrap text-xs" title="When the app first listed it from SharePoint; the folder listing carries no issue date">{fmtDate(p.createdAt)}</td>
                    <td className="text-xs">{p.sourceUrl ? <a className="link" href={p.sourceUrl} target="_blank" rel="noreferrer">Open in SharePoint</a> : "—"}</td>
                    {canWrite && (
                      <td>
                        <form action={markReturnedAction} className="flex items-center gap-1">
                          <input type="hidden" name="id" value={p.id} /><input type="hidden" name="back" value={backHref} />
                          <input type="date" name="date" className="input h-8 w-36 py-0 text-xs" aria-label={`Date ${p.code} came back`} />
                          <button className="btn-secondary btn-sm" type="submit">Mark returned</button>
                        </form>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      ))}
      {!out.length && <Empty title="Nothing outstanding">Every issued pack has a returned pack for the same unit, or is a reference file.</Empty>}
      {back.length > 0 && (
        <details className="mt-2 text-sm">
          <summary className="cursor-pointer text-ink-300">{plural(back.length, "issued pack")} probably back (matched by name — check)</summary>
          <ul className="mt-2 space-y-1">{back.map((b) => <li key={b.id}><span className="text-ink-400">{b.project.code}</span> {b.name} <span className="text-ink-400">→</span> <span className="text-ok-400">{b.matchedWith}</span></li>)}</ul>
        </details>
      )}
    </div>
  );
}

/** Sign-off check: returned pack files whose Final QC Release boxes look empty. Flags only. */
function SignoffView({ rows, projectId, canWrite }: { rows: SignoffListRow[]; projectId: string | null; canWrite: boolean }) {
  const mine = projectId ? rows.filter((r) => r.project.id === projectId) : rows;
  const s = summariseSignoffs(mine);
  const flagged = mine.filter((r) => r.status === "gaps");
  const open = flagged.filter((r) => !r.reviewOutcome);
  const confirmed = flagged.filter((r) => r.reviewOutcome === "confirmed");
  const falseAlarms = flagged.filter((r) => r.reviewOutcome === "false_alarm");
  const notChecked = mine.filter((r) => r.status === "no_block");
  const backHref = `/quality-packs?signoff=1${projectId ? `&projectId=${projectId}` : ""}`;
  const viewAt = (r: SignoffListRow) => (r.pack ? `/quality-packs?packId=${r.pack.id}&file=${r.file.id}&page=${r.gaps[0]?.page ?? 1}#viewer` : `/api/files/pdf/${r.file.id}`);
  const fileCell = (r: SignoffListRow) => (
    <td>
      <Link className="link font-medium" href={viewAt(r)}>{r.file.fileName}</Link>
      <div className="text-[11px] text-ink-400">{r.pack ? `${r.pack.discipline} · ${r.pack.name}` : ""} · {r.file.code}</div>
    </td>
  );
  const missingCell = (r: SignoffListRow) => (
    <td className="text-xs"><span className="text-warn-400">{describeGaps(r.gaps)}</span><div className="text-[11px] text-ink-400">{gapPages(r.gaps)}</div></td>
  );
  const byProject = new Map<string, SignoffListRow[]>();
  for (const r of open) byProject.set(r.project.id, [...(byProject.get(r.project.id) ?? []), r]);
  return (
    <div className="mb-6">
      <Crumbs items={[{ label: "All projects", href: "/quality-packs" }, { label: "Sign-off check" }]} />
      <p className="mb-3 text-sm text-ink-300">
        The app looked at the <strong>Final QC Release of Section</strong> block in each returned pack file and measured whether every signature box and Date box has
        handwriting in it. {s.checked} file{s.checked === 1 ? "" : "s"} checked: <span className="text-ok-400">{s.ok} fully signed</span>, {flagged.length} flagged.
        A flag is only a pointer, not a decision: open the page, look, and record what you find. Nothing on the pack changes.
      </p>
      {[...byProject.values()].map((list) => (
        <Card key={list[0].project.id} title={<span className="flex items-center gap-2"><Link className="link" href={`/quality-packs?projectId=${list[0].project.id}`}>{list[0].project.code}</Link><span className="text-xs font-normal text-ink-300">{list[0].project.name} · {list.length} to look at</span></span>} className="mb-4" pad={false}>
          <div className="table-wrap">
            <table className="tbl">
              <thead><tr><th>File</th><th>Empty or unclear</th><th /></tr></thead>
              <tbody>
                {list.map((r) => (
                  <tr key={r.id}>
                    {fileCell(r)}
                    {missingCell(r)}
                    <td>
                      <div className="flex flex-wrap items-center gap-1">
                        <Link className="btn-primary btn-sm" href={viewAt(r)}>View page</Link>
                        {canWrite && (
                          <form action={confirmSignoffGapAction} className="flex flex-wrap items-center gap-1">
                            <input type="hidden" name="id" value={r.id} /><input type="hidden" name="back" value={backHref} />
                            <input name="note" className="input h-8 w-40 py-0 text-xs" placeholder="Note (optional)" aria-label={`Note on ${r.file.fileName}`} maxLength={500} />
                            <button className="btn-secondary btn-sm" type="submit">Confirmed missing</button>
                            <button className="btn-secondary btn-sm" type="submit" formAction={notASignoffGapAction} title="It is signed, or the row is struck through / not applicable">Not a gap</button>
                          </form>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      ))}
      {!open.length && <Empty title={s.checked ? "Nothing to look at" : "The sign-off check has not run yet"}>{s.checked ? "Every flagged file has been looked at." : "Results appear here after the next pack sync."}</Empty>}
      {confirmed.length > 0 && (
        <Card title={`Confirmed missing (${confirmed.length}) — chase on the paper pack`} className="mb-4" pad={false}>
          <div className="table-wrap">
            <table className="tbl">
              <thead><tr><th>Project</th><th>File</th><th>Missing</th><th>Checked by</th>{canWrite && <th />}</tr></thead>
              <tbody>
                {confirmed.map((r) => (
                  <tr key={r.id}>
                    <td className="text-xs">{r.project.code}</td>
                    {fileCell(r)}
                    {missingCell(r)}
                    <td className="text-xs">{r.reviewedByName} · {fmtDate(r.reviewedAt)}{r.reviewNote ? <div className="text-ink-300">{r.reviewNote}</div> : null}</td>
                    {canWrite && <td><UndoReview id={r.id} back={backHref} /></td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}
      {falseAlarms.length > 0 && (
        <details className="mb-3 text-sm">
          <summary className="cursor-pointer text-ink-300">{plural(falseAlarms.length, "flag")} checked by a person: not a gap (signed, or not applicable)</summary>
          <ul className="mt-2 space-y-1">{falseAlarms.map((r) => <li key={r.id} className="flex flex-wrap items-center gap-2"><span className="text-ink-400">{r.project.code}</span><Link className="link" href={viewAt(r)}>{r.file.fileName}</Link><span className="text-ink-400">{describeGaps(r.gaps)} · {r.reviewedByName}{r.reviewNote ? ` — ${r.reviewNote}` : ""}</span>{canWrite && <UndoReview id={r.id} back={backHref} />}</li>)}</ul>
        </details>
      )}
      {notChecked.length > 0 && (
        <details className="text-sm">
          <summary className="cursor-pointer text-ink-300">{plural(notChecked.length, "file")} not checked — no Final QC Release block found (weld maps, drawings, other forms, or a page the scan could not read)</summary>
          <ul className="mt-2 space-y-1">{notChecked.map((r) => <li key={r.id}><span className="text-ink-400">{r.project.code}</span> <Link className="link" href={viewAt(r)}>{r.file.fileName}</Link></li>)}</ul>
        </details>
      )}
    </div>
  );
}

function UndoReview({ id, back }: { id: string; back: string }) {
  return (
    <form action={clearSignoffReviewAction}>
      <input type="hidden" name="id" value={id} /><input type="hidden" name="back" value={back} />
      <button className="btn-secondary btn-sm" type="submit">Undo</button>
    </form>
  );
}
