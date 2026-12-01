import { createHash } from "node:crypto";
import { db } from "@/lib/db";
import { NCR_DEFECT_CATEGORIES } from "@/lib/domain/constants";
import type { Actor } from "@/lib/permissions";
import { raiseNcr } from "@/lib/services/ncrs";

export interface UpdateImportItem {
  project: string;
  /** YYYY-MM-DD written against the line, or null */
  noteDate?: string | null;
  kind: "note" | "delivery" | "status";
  text: string;
  /** Workbook / sheet the line came from */
  source: string;
  /** Set only when the line itself reports a defect, damage or non-conformance. */
  raiseNcr?: { defectCategory: string; componentRef?: string | null; priority?: "LOW" | "MEDIUM" | "HIGH" } | null;
}

const KINDS = new Set(["note", "delivery", "status"]);

/** Adds new lines only (same project + kind + text is never added twice). */
export async function importProjectUpdates(items: UpdateImportItem[], actor?: Actor) {
  const tally = { added: 0, unchanged: 0, missingProjects: [] as string[], ncrsRaised: [] as string[], ncrProblems: [] as string[] };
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
        ncr: i.raiseNcr ?? null,
      };
    });
  const res = await db.projectUpdate.createMany({ data: rows.map(({ ncr: _ncr, ...r }) => r), skipDuplicates: true });
  tally.added = res.count;
  tally.unchanged = rows.length - res.count;

  // A line that reports a defect gets one NCR (never a second, even on a re-run).
  for (const r of rows.filter((x) => x.ncr && x.kind === "note")) {
    if (!actor) break;
    const line = await db.projectUpdate.findUnique({ where: { projectId_hash: { projectId: r.projectId, hash: r.hash } } });
    if (!line || line.ncrId) continue;
    const category = (NCR_DEFECT_CATEGORIES as readonly string[]).includes(r.ncr!.defectCategory) ? r.ncr!.defectCategory : "Other / requires review";
    try {
      const ncr = await raiseNcr(actor, {
        projectId: r.projectId,
        defectCategory: category,
        priority: r.ncr!.priority ?? "MEDIUM",
        componentRef: r.ncr!.componentRef ?? null,
        stageOfDetection: "Daily Management Meeting",
        description: [
          `Raised automatically from the Daily Management Meeting note of ${r.noteDate ? r.noteDate.toISOString().slice(0, 10) : "an undated entry"} (${r.source}), which reports a problem:`,
          `"${r.text}"`,
          `Quality Manager to confirm it is a non-conformance and investigate, or cancel this NCR with a reason (e.g. already covered by another NCR).`,
        ].join("\n"),
      });
      await db.projectUpdate.update({ where: { id: line.id }, data: { ncrId: ncr.id } });
      tally.ncrsRaised.push(ncr.code);
    } catch (e) {
      tally.ncrProblems.push(`${r.text.slice(0, 60)}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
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
