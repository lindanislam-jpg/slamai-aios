import { buildReturnedIndex, classifyIssued, type ChaseStatus, type ReturnedEntry } from "@/lib/pack-chase";
import type { PackStage, Prisma } from "@prisma/client";
import { z } from "zod";
import { recordEvent } from "../audit";
import { db } from "../db";
import { ValidationError } from "../errors";
import type { Actor } from "../permissions";
import { nextCode } from "../sequence";
import { assertCan, found, transaction } from "./base";

/**
 * Quality packs: the inspection / QC packs sent to the shop floor per
 * discipline (Issued) and the completed ones that came back (Returned).
 * Imported entries mirror the project's SharePoint folders, where the files
 * themselves stay; entries can also be recorded by hand.
 */

export const DISCIPLINES = ["Structural", "Architectural", "Mechanical", "Electrical", "Other"] as const;

/** "2. Structural Inspections" -> "Structural"; anything unrecognised is kept as written. */
export function disciplineName(folder: string): string {
  const s = folder.replace(/^\s*\d+\.?\s*/, "").replace(/\s*inspections?\s*$/i, "").trim();
  const hit = DISCIPLINES.find((d) => d.toLowerCase() === s.toLowerCase());
  return hit ?? (s || "Other");
}

export interface PackFilter { projectId?: string | null; stage?: PackStage | null; discipline?: string | null; q?: string | null }

export function packWhere(f: PackFilter): Prisma.QualityPackWhereInput {
  return {
    ...(f.projectId ? { projectId: f.projectId } : {}),
    ...(f.stage ? { stage: f.stage } : {}),
    ...(f.discipline ? { discipline: f.discipline } : {}),
    ...(f.q ? { OR: [{ name: { contains: f.q, mode: "insensitive" } }, { files: { has: f.q } }] } : {}),
  };
}

export async function listPacks(f: PackFilter, take = 1000) {
  return db.qualityPack.findMany({
    where: packWhere(f),
    orderBy: [{ returnedAt: { sort: "desc", nulls: "last" } }, { project: { code: "asc" } }, { discipline: "asc" }, { name: "asc" }],
    take,
    include: { project: { select: { id: true, code: true, name: true } }, projectFile: { select: { id: true, fileName: true, removedAt: true } }, attachedFiles: { where: { removedAt: null }, orderBy: { fileName: "asc" }, select: { id: true, fileName: true } } },
  });
}

/** Counts per project and discipline, for the register and the dashboard. */
export async function packCounts(f: PackFilter = {}) {
  const rows = await db.qualityPack.groupBy({ by: ["projectId", "discipline", "stage"], where: packWhere(f), _count: { _all: true } });
  const projects = await db.project.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.projectId))] } }, select: { id: true, code: true, name: true } });
  const byId = new Map(projects.map((p) => [p.id, p]));
  const out = new Map<string, { project: { id: string; code: string; name: string }; issued: number; returned: number; byDiscipline: Record<string, { issued: number; returned: number }> }>();
  for (const r of rows) {
    const p = byId.get(r.projectId);
    if (!p) continue;
    const e = out.get(p.id) ?? { project: p, issued: 0, returned: 0, byDiscipline: {} };
    const d = (e.byDiscipline[r.discipline] ??= { issued: 0, returned: 0 });
    if (r.stage === "RETURNED") { e.returned += r._count._all; d.returned += r._count._all; } else { e.issued += r._count._all; d.issued += r._count._all; }
    out.set(p.id, e);
  }
  return [...out.values()].sort((a, b) => b.returned - a.returned || a.project.code.localeCompare(b.project.code));
}

const packInput = z.object({
  projectId: z.string().min(1, "Choose a project."),
  discipline: z.string().trim().min(1, "Choose a discipline.").max(60),
  name: z.string().trim().min(1, "Name the pack (e.g. Skid No 4 paint QC pack).").max(200),
  stage: z.enum(["ISSUED", "RETURNED"]),
  date: z.coerce.date().optional().nullable(),
  returnedByName: z.string().trim().max(120).optional().nullable(),
  notes: z.string().trim().max(2000).optional().nullable(),
});

/** Record a pack by hand: issued to the floor, or already back. */
export async function recordPack(actor: Actor, raw: z.input<typeof packInput>) {
  assertCan(actor, "inspection.write");
  const d = packInput.parse(raw);
  return transaction(async (tx) => {
    found(await tx.project.findUnique({ where: { id: d.projectId }, select: { id: true } }), "Project");
    const code = await nextCode(tx, "QP", 4);
    const row = await tx.qualityPack.create({
      data: {
        code, projectId: d.projectId, discipline: d.discipline, name: d.name, stage: d.stage, kind: "record",
        issuedAt: d.stage === "ISSUED" ? d.date ?? new Date() : null,
        returnedAt: d.stage === "RETURNED" ? d.date ?? new Date() : null,
        returnedByName: d.stage === "RETURNED" ? d.returnedByName || null : null,
        notes: d.notes || null, createdByName: actor.name,
      },
    });
    await recordEvent(tx, actor, "quality_pack.record", "QualityPack", row.id, { summary: `${code} ${d.name} recorded as ${d.stage.toLowerCase()}`, after: d });
    return row;
  });
}

/** An issued pack has come back completed. */
export async function markPackReturned(actor: Actor, id: string, raw: { date?: string | Date | null; returnedByName?: string | null; notes?: string | null }) {
  assertCan(actor, "inspection.write");
  const d = z.object({ date: z.coerce.date().optional().nullable(), returnedByName: z.string().trim().max(120).optional().nullable(), notes: z.string().trim().max(2000).optional().nullable() }).parse(raw);
  return transaction(async (tx) => {
    const before = found(await tx.qualityPack.findUnique({ where: { id } }), "Quality pack");
    if (before.stage === "RETURNED") throw new ValidationError(`${before.code} is already returned.`);
    const row = await tx.qualityPack.update({
      where: { id },
      data: { stage: "RETURNED", returnedAt: d.date ?? new Date(), returnedByName: d.returnedByName || null, notes: [before.notes, d.notes].filter(Boolean).join("\n") || null },
    });
    await recordEvent(tx, actor, "quality_pack.returned", "QualityPack", id, { summary: `${before.code} ${before.name} returned`, before: { stage: before.stage }, after: { stage: "RETURNED", returnedAt: row.returnedAt, returnedByName: row.returnedByName } });
    return row;
  });
}

/** Notes prefix on a pack file imported from SharePoint, followed by the file's SharePoint path. */
export const PACK_FILE_NOTE = "SharePoint: ";

export interface PackImportItem {
  project: string;
  discipline: string;
  stage: PackStage;
  name: string;
  kind: "file" | "folder";
  fileCount?: number | null;
  files?: string[];
  sourcePath: string;
  sourceUrl?: string | null;
}

/**
 * Mirror the SharePoint pack listing. One entry per item in an Issued or
 * Returned folder, keyed by project + SharePoint path, so a re-run only adds
 * new items and refreshes file lists; nothing is deleted. Dates are not
 * invented: a folder listing carries none, so returnedAt stays empty.
 */
export async function importPacks(actor: Actor, items: PackImportItem[]) {
  const tally = { created: 0, updated: 0, unchanged: 0, failed: 0, missingProjects: [] as string[] };
  const projects = new Map<string, string | null>();
  for (const it of items) {
    try {
      const code = it.project.toUpperCase();
      if (!projects.has(code)) projects.set(code, (await db.project.findUnique({ where: { code }, select: { id: true } }))?.id ?? null);
      const projectId = projects.get(code);
      if (!projectId) {
        if (!tally.missingProjects.includes(code)) tally.missingProjects.push(code);
        tally.failed++;
        continue;
      }
      const files = (it.files ?? []).slice(0, 300).map((f) => f.slice(0, 300));
      const existing = await db.qualityPack.findUnique({ where: { projectId_sourcePath: { projectId, sourcePath: it.sourcePath } } });
      if (existing) {
        // No listing supplied (e.g. a run that only brings new files): keep the stored one.
        if (it.files === undefined && it.fileCount === undefined) { tally.unchanged++; continue; }
        if (existing.fileCount === (it.fileCount ?? null) && existing.files.join("\n") === files.join("\n")) { tally.unchanged++; continue; }
        await db.qualityPack.update({ where: { id: existing.id }, data: { fileCount: it.fileCount ?? null, files } });
        tally.updated++;
        continue;
      }
      await transaction(async (tx) => {
        const c = await nextCode(tx, "QP", 4);
        const row = await tx.qualityPack.create({
          data: {
            code: c, projectId, discipline: it.discipline.slice(0, 60), name: it.name.slice(0, 200), stage: it.stage, kind: it.kind,
            fileCount: it.fileCount ?? null, files, sourcePath: it.sourcePath.slice(0, 1000), sourceUrl: it.sourceUrl?.slice(0, 2000) ?? null,
            createdByName: "Imported from SharePoint",
          },
        });
        await recordEvent(tx, actor, "quality_pack.import", "QualityPack", row.id, { summary: `${c} ${it.name} (${it.stage.toLowerCase()}) imported from SharePoint` });
      });
      tally.created++;
    } catch (e) {
      tally.failed++;
      console.log(`Pack ${it.project} ${it.name}: not imported —`, e instanceof Error ? e.message : e);
    }
  }
  return tally;
}

/**
 * Packs from uploaded PDFs: each file already stored on the project (via the
 * normal project-file upload) becomes one pack, named after the file, with
 * the file linked for download. A file already linked to a pack is skipped.
 */
export async function packsFromFiles(actor: Actor, raw: { projectId: string; discipline: string; stage: PackStage; date?: string | null; fileCodes: string[] }) {
  assertCan(actor, "inspection.write");
  const d = z.object({
    projectId: z.string().min(1),
    discipline: z.string().trim().min(1).max(60),
    stage: z.enum(["ISSUED", "RETURNED"]),
    date: z.coerce.date().optional().nullable(),
    fileCodes: z.array(z.string().min(1)).min(1).max(100),
  }).parse({ ...raw, date: raw.date || null });
  const files = await db.projectFile.findMany({ where: { projectId: d.projectId, code: { in: d.fileCodes }, removedAt: null }, include: { qualityPacks: { select: { code: true } } } });
  const out = { created: [] as string[], skipped: [] as string[] };
  for (const f of files) {
    if (f.qualityPacks.length) { out.skipped.push(`${f.fileName} (already pack ${f.qualityPacks[0].code})`); continue; }
    await transaction(async (tx) => {
      const code = await nextCode(tx, "QP", 4);
      const when = d.date ?? new Date();
      const row = await tx.qualityPack.create({
        data: {
          code, projectId: d.projectId, discipline: d.discipline, name: f.fileName.replace(/\.[a-z0-9]{1,5}$/i, "").slice(0, 200), stage: d.stage, kind: "upload",
          fileCount: 1, files: [f.fileName], projectFileId: f.id,
          issuedAt: d.stage === "ISSUED" ? when : null, returnedAt: d.stage === "RETURNED" ? when : null,
          createdByName: actor.name,
        },
      });
      await recordEvent(tx, actor, "quality_pack.upload", "QualityPack", row.id, { summary: `${code} ${row.name} (${d.stage.toLowerCase()}) from file ${f.code}` });
      out.created.push(code);
    });
  }
  const missing = d.fileCodes.filter((c) => !files.some((f) => f.code === c));
  if (missing.length) out.skipped.push(...missing.map((c) => `${c} (file not found on this project)`));
  return out;
}

/**
 * Link files already stored on a project (uploaded through the normal
 * project-file upload) to the quality pack they came from. A file can belong
 * to one pack; a file already linked to another pack is left as it is.
 */
export async function attachFilesToPacks(actor: Actor, links: { packId: string; fileCode: string }[]) {
  assertCan(actor, "inspection.write");
  const out = { linked: 0, already: 0, problems: [] as string[] };
  for (const l of links.slice(0, 2000)) {
    const pack = await db.qualityPack.findUnique({ where: { id: l.packId }, select: { id: true, code: true, projectId: true } });
    if (!pack) { out.problems.push(`${l.fileCode}: pack not found`); continue; }
    const file = await db.projectFile.findFirst({ where: { code: l.fileCode, projectId: pack.projectId, removedAt: null }, select: { id: true, qualityPackId: true, fileName: true } });
    if (!file) { out.problems.push(`${l.fileCode}: file not found on the pack's project`); continue; }
    if (file.qualityPackId === pack.id) { out.already++; continue; }
    if (file.qualityPackId) { out.problems.push(`${file.fileName}: already belongs to another pack`); continue; }
    await transaction(async (tx) => {
      await tx.projectFile.update({ where: { id: file.id }, data: { qualityPackId: pack.id } });
      await recordEvent(tx, actor, "quality_pack.attach_file", "QualityPack", pack.id, { summary: `${pack.code}: ${file.fileName} (${l.fileCode}) attached` });
    });
    out.linked++;
  }
  return out;
}

/** Packs imported from SharePoint, with how many files each has in the app, for matching picked folders. */
export async function packTargets(projectId?: string | null) {
  const rows = await db.qualityPack.findMany({
    where: { sourcePath: { not: null }, ...(projectId ? { projectId } : {}) },
    select: { id: true, code: true, name: true, kind: true, stage: true, projectId: true, sourcePath: true, project: { select: { code: true } }, _count: { select: { attachedFiles: { where: { removedAt: null } } } } },
  });
  return rows.map((r) => ({ id: r.id, code: r.code, name: r.name, kind: r.kind, stage: r.stage, job: r.project.code, projectId: r.projectId, sourcePath: r.sourcePath, files: r._count.attachedFiles }));
}

// ---- Folder view: project → discipline · stage → pack → files -------------

const STAGE_LABEL: Record<PackStage, string> = { RETURNED: "Returned", ISSUED: "Issued" };
export const packStageLabel = (s: PackStage) => STAGE_LABEL[s];

/** One folder per project with packs: pack counts and how many pack files are in the app. */
export async function packProjectFolders() {
  const [counts, files] = await Promise.all([
    packCounts(),
    db.projectFile.groupBy({ by: ["projectId"], where: { removedAt: null, OR: [{ qualityPackId: { not: null } }, { qualityPacks: { some: {} } }] }, _count: { _all: true } }),
  ]);
  const fileCount = new Map(files.map((f) => [f.projectId, f._count._all]));
  return counts
    .map((c) => ({ ...c, files: fileCount.get(c.project.id) ?? 0 }))
    .sort((a, b) => a.project.code.localeCompare(b.project.code, "en", { numeric: true }));
}

/** Inside a project: one folder per discipline and stage. */
export async function packGroupFolders(projectId: string) {
  const [rows, files] = await Promise.all([
    db.qualityPack.groupBy({ by: ["discipline", "stage"], where: { projectId }, _count: { _all: true } }),
    db.projectFile.findMany({
      where: { projectId, removedAt: null, OR: [{ qualityPackId: { not: null } }, { qualityPacks: { some: {} } }] },
      select: { qualityPack: { select: { discipline: true, stage: true } }, qualityPacks: { select: { discipline: true, stage: true }, take: 1 } },
    }),
  ]);
  const fileCount = new Map<string, number>();
  for (const f of files) {
    const p = f.qualityPack ?? f.qualityPacks[0];
    if (p) fileCount.set(`${p.discipline}|${p.stage}`, (fileCount.get(`${p.discipline}|${p.stage}`) ?? 0) + 1);
  }
  return rows
    .map((r) => ({ discipline: r.discipline, stage: r.stage, packs: r._count._all, files: fileCount.get(`${r.discipline}|${r.stage}`) ?? 0 }))
    .sort((a, b) => a.discipline.localeCompare(b.discipline) || (a.stage === "RETURNED" ? -1 : 1));
}

/** The packs in one discipline/stage folder, with how many of their files are in the app. */
export async function packsInGroup(projectId: string, discipline: string, stage: PackStage) {
  return db.qualityPack.findMany({
    where: { projectId, discipline, stage },
    orderBy: [{ kind: "desc" }, { name: "asc" }],
    select: {
      id: true, code: true, name: true, kind: true, fileCount: true, sourceUrl: true, returnedAt: true, issuedAt: true,
      projectFile: { select: { id: true, fileName: true, removedAt: true } },
      _count: { select: { attachedFiles: { where: { removedAt: null } } } },
    },
  });
}

/** One pack with its files grouped by the SharePoint sub-folder they came from. */
export async function packWithFiles(packId: string) {
  const pack = await db.qualityPack.findUnique({
    where: { id: packId },
    include: {
      project: { select: { id: true, code: true, name: true } },
      projectFile: { select: { id: true, code: true, fileName: true, sizeBytes: true, removedAt: true } },
      attachedFiles: { where: { removedAt: null }, orderBy: { fileName: "asc" }, select: { id: true, code: true, fileName: true, sizeBytes: true, notes: true } },
    },
  });
  if (!pack) return null;
  const groups = new Map<string, { id: string; code: string; fileName: string; sizeBytes: number }[]>();
  for (const f of pack.attachedFiles) {
    const src = f.notes?.split("\n").find((l) => l.startsWith(PACK_FILE_NOTE))?.slice(PACK_FILE_NOTE.length);
    const rel = src && pack.sourcePath && src.startsWith(`${pack.sourcePath}/`) ? src.slice(pack.sourcePath.length + 1) : f.fileName;
    const folder = rel.includes("/") ? rel.slice(0, rel.lastIndexOf("/")) : "";
    if (!groups.has(folder)) groups.set(folder, []);
    groups.get(folder)!.push({ id: f.id, code: f.code, fileName: f.fileName, sizeBytes: f.sizeBytes });
  }
  const inApp = new Set(pack.attachedFiles.map((f) => f.fileName));
  const notInApp = pack.files.filter((name) => !inApp.has(name.split("/").pop() ?? name));
  return {
    pack,
    folders: [...groups.entries()].sort(([a], [b]) => a.localeCompare(b, "en", { numeric: true })).map(([folder, files]) => ({ folder, files: files.sort((a, b) => a.fileName.localeCompare(b.fileName, "en", { numeric: true })) })),
    notInApp,
  };
}

// ---- Chase list: which issued packs are really still out -------------------

export interface ChaseRow {
  id: string; code: string; name: string; discipline: string; sourceUrl: string | null; createdAt: Date;
  project: { id: string; code: string; name: string };
  status: ChaseStatus; matchedWith?: string;
}

/**
 * Every issued pack with a status worked out from names (see lib/pack-chase):
 * "back" (a returned file for the same unit exists), "reference" (weld map,
 * template, image) or "out". Read-only; nothing is changed.
 */
export async function packChase(projectId?: string | null): Promise<ChaseRow[]> {
  const packs = await db.qualityPack.findMany({
    where: projectId ? { projectId } : {},
    select: { id: true, code: true, name: true, discipline: true, stage: true, files: true, sourceUrl: true, createdAt: true, project: { select: { id: true, code: true, name: true } } },
  });
  const returnedByProject = new Map<string, ReturnedEntry[]>();
  for (const p of packs) {
    if (p.stage !== "RETURNED") continue;
    const list = returnedByProject.get(p.project.id) ?? [];
    list.push({ path: p.name, label: p.name });
    for (const f of p.files) list.push({ path: `${p.name}/${f}`, label: `${p.name} › ${f.replace(/\//g, " › ")}` });
    returnedByProject.set(p.project.id, list);
  }
  const indexes = new Map([...returnedByProject].map(([k, v]) => [k, buildReturnedIndex(v)]));
  return packs
    .filter((p) => p.stage === "ISSUED")
    .map((p) => ({ id: p.id, code: p.code, name: p.name, discipline: p.discipline, sourceUrl: p.sourceUrl, createdAt: p.createdAt, project: p.project, ...classifyIssued(p.name, indexes.get(p.project.id) ?? []) }))
    .sort((a, b) => a.project.code.localeCompare(b.project.code, "en", { numeric: true }) || a.discipline.localeCompare(b.discipline) || a.name.localeCompare(b.name, "en", { numeric: true }));
}

/** Per project: issued packs still out / probably back / reference only. */
export function chaseCounts(rows: ChaseRow[]) {
  const m = new Map<string, { out: number; back: number; reference: number }>();
  for (const r of rows) {
    const c = m.get(r.project.id) ?? { out: 0, back: 0, reference: 0 };
    c[r.status]++;
    m.set(r.project.id, c);
  }
  return m;
}
