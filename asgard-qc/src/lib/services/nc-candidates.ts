import { createHash } from "node:crypto";
import { recordEvent } from "@/lib/audit";
import { db } from "@/lib/db";
import { NCR_DEFECT_CATEGORIES } from "@/lib/domain/constants";
import { ValidationError } from "@/lib/errors";
import type { Actor } from "@/lib/permissions";
import { assertCan, transaction } from "@/lib/services/base";

/** Departments an NCR can be issued to (shown as suggestions; free text is allowed). */
export const NCR_DEPARTMENTS = [
  "Fabrication",
  "Welding",
  "Painting / Coating",
  "Electrical",
  "Mechanical",
  "Design / Engineering",
  "Procurement / Purchasing",
  "Stores / Logistics",
  "Projects",
  "Quality",
  "Subcontractor",
  "Supplier",
] as const;

export interface CandidateItem {
  meeting: "Daily meeting" | "Weekly meeting";
  /** Project code as written (AMM770, AMM874K …); may be empty for general items */
  project?: string | null;
  noteDate?: string | null;
  text: string;
  source: string;
  suggestedCategory?: string | null;
  suggestedDepartment?: string | null;
  componentRef?: string | null;
}

const day = (s: string | null | undefined) => (s && /^\d{4}-\d{2}-\d{2}$/.test(s) ? new Date(`${s}T12:00:00Z`) : null);
const hashOf = (i: CandidateItem) => createHash("sha256").update([i.meeting, (i.project ?? "").toUpperCase(), i.noteDate ?? "", i.text.trim()].join("\n")).digest("hex");

/** Adds possible non-conformances from meeting notes; the same note is never added twice. */
export async function importCandidates(items: CandidateItem[]) {
  const codes = [...new Set(items.map((i) => (i.project ?? "").trim().toUpperCase()).filter(Boolean))];
  const projects = await db.project.findMany({ where: { code: { in: codes } }, select: { id: true, code: true } });
  const byCode = new Map(projects.map((p) => [p.code, p.id]));
  const categories = NCR_DEFECT_CATEGORIES as readonly string[];
  const rows = items
    .filter((i) => i.text?.trim())
    .map((i) => {
      const code = (i.project ?? "").trim().toUpperCase();
      return {
        meeting: i.meeting === "Weekly meeting" ? "Weekly meeting" : "Daily meeting",
        projectId: byCode.get(code) ?? null,
        projectCode: code || null,
        source: i.source.slice(0, 300),
        noteDate: day(i.noteDate),
        text: i.text.trim().slice(0, 2000),
        suggestedCategory: i.suggestedCategory && categories.includes(i.suggestedCategory) ? i.suggestedCategory : "Other / requires review",
        suggestedDepartment: i.suggestedDepartment?.slice(0, 120) ?? null,
        componentRef: i.componentRef?.slice(0, 200) ?? null,
        hash: hashOf(i),
      };
    });
  const res = await db.ncCandidate.createMany({ data: rows, skipDuplicates: true });
  return { added: res.count, unchanged: rows.length - res.count };
}

export async function listCandidates(status: "OPEN" | "ISSUED" | "DISMISSED" | "ALL" = "OPEN") {
  return db.ncCandidate.findMany({
    where: status === "ALL" ? {} : { status },
    orderBy: [{ noteDate: { sort: "desc", nulls: "last" } }, { createdAt: "desc" }],
    take: 500,
    include: { project: { select: { id: true, code: true, name: true } } },
  });
}

export async function candidateCounts() {
  const rows = await db.ncCandidate.groupBy({ by: ["status"], _count: { _all: true } });
  return Object.fromEntries(rows.map((r) => [r.status, r._count._all])) as Record<string, number>;
}

/** After a person issues an NCR from a candidate, link the two. */
export async function markCandidateIssued(actor: Actor, candidateId: string, ncr: { id: string; code: string }) {
  await transaction(async (tx) => {
    const c = await tx.ncCandidate.findUnique({ where: { id: candidateId } });
    if (!c || c.status !== "OPEN") return;
    await tx.ncCandidate.update({ where: { id: candidateId }, data: { status: "ISSUED", ncrId: ncr.id, decidedByName: actor.name, decidedAt: new Date() } });
    await recordEvent(tx, actor, "nc_candidate.issue", "Ncr", ncr.id, { summary: `${ncr.code} issued from a ${c.meeting.toLowerCase()} note (${c.noteDate?.toISOString().slice(0, 10) ?? "undated"})` });
  });
}

/** Not a non-conformance (or already covered): recorded with the reason. */
export async function dismissCandidate(actor: Actor, id: string, reason: string) {
  assertCan(actor, "ncr.raise");
  if (!reason?.trim()) throw new ValidationError("Give a reason, e.g. \"already covered by NCR-0132\" or \"not a defect\".");
  await transaction(async (tx) => {
    const c = await tx.ncCandidate.findUnique({ where: { id } });
    if (!c) throw new ValidationError("Not found.");
    if (c.status !== "OPEN") throw new ValidationError("Already decided.");
    await tx.ncCandidate.update({ where: { id }, data: { status: "DISMISSED", dismissReason: reason.trim().slice(0, 500), decidedByName: actor.name, decidedAt: new Date() } });
    await recordEvent(tx, actor, "nc_candidate.dismiss", "Project", c.projectId ?? "none", { summary: `Meeting note not issued as NCR: ${reason.trim().slice(0, 200)} — "${c.text.slice(0, 120)}"` });
  });
}
