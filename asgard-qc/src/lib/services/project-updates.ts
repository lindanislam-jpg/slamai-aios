import { createHash } from "node:crypto";
import { db } from "@/lib/db";

export interface UpdateImportItem {
  project: string;
  /** YYYY-MM-DD written against the line, or null */
  noteDate?: string | null;
  kind: "note" | "delivery" | "status";
  text: string;
  /** Workbook / sheet the line came from */
  source: string;
}

const KINDS = new Set(["note", "delivery", "status"]);

/** Adds new lines only (same project + kind + text is never added twice). */
export async function importProjectUpdates(items: UpdateImportItem[]) {
  const tally = { added: 0, unchanged: 0, missingProjects: [] as string[] };
  const codes = [...new Set(items.map((i) => i.project.trim().toUpperCase()))];
  const projects = await db.project.findMany({ where: { code: { in: codes } }, select: { id: true, code: true } });
  const byCode = new Map(projects.map((p) => [p.code, p.id]));
  for (const code of codes) if (!byCode.has(code)) tally.missingProjects.push(code);
  const rows = items
    .filter((i) => byCode.has(i.project.trim().toUpperCase()) && KINDS.has(i.kind) && i.text?.trim())
    .map((i) => {
      const text = i.text.trim().slice(0, 2000);
      const day = i.noteDate && /^\d{4}-\d{2}-\d{2}$/.test(i.noteDate) ? new Date(`${i.noteDate}T12:00:00Z`) : null;
      return {
        projectId: byCode.get(i.project.trim().toUpperCase())!,
        noteDate: day,
        kind: i.kind,
        text,
        source: i.source.slice(0, 300),
        hash: createHash("sha256").update(`${i.kind}\n${i.noteDate ?? ""}\n${text}`).digest("hex"),
      };
    });
  const res = await db.projectUpdate.createMany({ data: rows, skipDuplicates: true });
  tally.added = res.count;
  tally.unchanged = rows.length - res.count;
  return tally;
}

/** Newest lines per project (dated lines by their date, then by import time). */
export async function latestUpdates(opts: { projectId?: string | null; perProject?: number; projects?: number } = {}) {
  const rows = await db.projectUpdate.findMany({
    where: opts.projectId ? { projectId: opts.projectId } : { project: { status: { in: ["ACTIVE", "PLANNED", "ON_HOLD", "AWAITING_RELEASE"] } } },
    orderBy: [{ noteDate: { sort: "desc", nulls: "last" } }, { importedAt: "desc" }],
    take: 2000,
    include: { project: { select: { id: true, code: true, name: true } } },
  });
  const grouped = new Map<string, { project: (typeof rows)[number]["project"]; latest: Date | null; notes: typeof rows; delivery: (typeof rows)[number] | null }>();
  for (const r of rows) {
    const g = grouped.get(r.projectId) ?? { project: r.project, latest: null, notes: [], delivery: null };
    grouped.set(r.projectId, g);
    if (r.kind === "delivery" || r.kind === "status") {
      if (!g.delivery) g.delivery = r;
    } else if (g.notes.length < (opts.perProject ?? 3)) g.notes.push(r);
    const d = r.noteDate ?? r.importedAt;
    if (!g.latest || d > g.latest) g.latest = d;
  }
  return [...grouped.values()].sort((a, b) => (b.latest?.getTime() ?? 0) - (a.latest?.getTime() ?? 0)).slice(0, opts.projects ?? 50);
}

export async function lastUpdateImport() {
  const r = await db.projectUpdate.findFirst({ orderBy: { importedAt: "desc" }, select: { importedAt: true, source: true } });
  return r;
}
