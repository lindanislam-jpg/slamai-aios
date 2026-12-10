import { recordEvent } from "@/lib/audit";
import { db } from "@/lib/db";
import { ValidationError } from "@/lib/errors";
import type { Actor } from "@/lib/permissions";
import { assertCan, transaction } from "@/lib/services/base";

/** A delivery docket file found in SharePoint (file name and link only). */
export interface DocketItem {
  sourceId: string;
  fileName: string;
  url: string;
  project?: string | null;
  supplier?: string | null;
  /** As written: "PO018819", "18819" … */
  po?: string | null;
  docketDate?: string | null;
  overhead?: boolean;
}

/** A Material Inspection Sheet (MIS) report file found in SharePoint. */
export interface MisItem {
  sourceId: string;
  fileName: string;
  url: string;
  project?: string | null;
  supplier?: string | null;
  pos?: string[];
  reportDate?: string | null;
}

/** "PO018819" / "PO 18819" / "018819" → "18819"; null when there is no number. */
export function normPo(s: string | null | undefined): string | null {
  const d = (s ?? "").replace(/\D/g, "").replace(/^0+/, "");
  return d.length >= 4 ? d : null;
}

const day = (s: string | null | undefined) => (s && /^\d{4}-\d{2}-\d{2}$/.test(s) ? new Date(`${s}T12:00:00Z`) : null);
const folderKey = (project?: string | null, supplier?: string | null) => {
  const p = (project ?? "").trim().toUpperCase();
  const s = (supplier ?? "").toLowerCase().replace(/[^a-z]/g, "");
  return p && s ? `${p}|${s}` : null;
};

/** Adds docket and MIS files not seen before. Never changes or removes a row
 *  already there (so a person's "done elsewhere / not needed" is kept). */
export async function importDeliveries(input: { dockets: DocketItem[]; mis: MisItem[] }) {
  const codes = [...new Set(input.dockets.map((d) => (d.project ?? "").trim().toUpperCase()).filter(Boolean))];
  const projects = await db.project.findMany({ where: { code: { in: codes } }, select: { id: true, code: true } });
  const byCode = new Map(projects.map((p) => [p.code, p.id]));
  const dockets = input.dockets
    .filter((d) => d.sourceId && d.fileName && /^https:\/\//.test(d.url))
    .map((d) => {
      const code = (d.project ?? "").trim().toUpperCase() || null;
      return {
        sourceId: d.sourceId.slice(0, 200),
        projectId: code ? byCode.get(code) ?? null : null,
        projectCode: code,
        supplier: d.supplier?.trim().slice(0, 120) || null,
        poRef: normPo(d.po),
        docketDate: day(d.docketDate),
        fileName: d.fileName.slice(0, 300),
        url: d.url.slice(0, 1000),
        folderKey: folderKey(code, d.supplier),
        overhead: Boolean(d.overhead) || code === "GEN01",
      };
    });
  const mis = input.mis
    .filter((m) => m.sourceId && m.fileName && /^https:\/\//.test(m.url))
    .map((m) => ({
      sourceId: m.sourceId.slice(0, 200),
      projectCode: (m.project ?? "").trim().toUpperCase() || null,
      supplier: m.supplier?.trim().slice(0, 120) || null,
      poRefs: [...new Set((m.pos ?? []).map(normPo).filter((p): p is string => !!p))],
      reportDate: day(m.reportDate),
      fileName: m.fileName.slice(0, 300),
      url: m.url.slice(0, 1000),
      folderKey: folderKey(m.project, m.supplier),
    }));
  const d = await db.delivery.createMany({ data: dockets, skipDuplicates: true });
  const r = await db.misReport.createMany({ data: mis, skipDuplicates: true });
  return { docketsAdded: d.count, docketsUnchanged: dockets.length - d.count, misAdded: r.count, misUnchanged: mis.length - r.count, projectsNotInApp: codes.filter((c) => !byCode.has(c)) };
}

export type DeliveryState = "MIS_FOUND" | "POSSIBLE" | "NO_MIS" | "RESOLVED" | "OVERHEAD";

/** Every delivery with what paperwork was found for it. Matching is by PO
 *  number; an MIS filed in the same supplier folder (without a PO, or any MIS
 *  when the docket has no PO), or an app
 *  incoming inspection that mentions the PO, is shown as "possible" for a
 *  person to confirm. */
export async function listDeliveries(now = new Date()) {
  const [rows, reports, incoming] = await Promise.all([
    db.delivery.findMany({ orderBy: [{ docketDate: { sort: "desc", nulls: "last" } }, { fileName: "asc" }], take: 2000, include: { project: { select: { id: true, code: true, name: true } } } }),
    db.misReport.findMany({ select: { id: true, fileName: true, url: true, poRefs: true, reportDate: true, folderKey: true } }),
    db.inspection.findMany({ where: { type: "INCOMING_MATERIAL", status: { not: "CANCELLED" } }, select: { id: true, code: true, componentRef: true, comments: true } }),
  ]);
  const byPo = new Map<string, typeof reports>();
  for (const m of reports) for (const p of m.poRefs) byPo.set(p, [...(byPo.get(p) ?? []), m]);
  const noPoByFolder = new Map<string, typeof reports>();
  const allByFolder = new Map<string, typeof reports>();
  for (const m of reports) {
    if (!m.folderKey) continue;
    allByFolder.set(m.folderKey, [...(allByFolder.get(m.folderKey) ?? []), m]);
    if (!m.poRefs.length) noPoByFolder.set(m.folderKey, [...(noPoByFolder.get(m.folderKey) ?? []), m]);
  }
  const appText = incoming.map((i) => ({ id: i.id, code: i.code, digits: `${i.componentRef ?? ""} ${i.comments ?? ""}`.replace(/\D+/g, " ") }));

  // A folder named "AMM874" may be the app project "AMM874K": link it when exactly one app project starts with the code.
  const unlinked = [...new Set(rows.filter((d) => !d.project && d.projectCode && d.projectCode !== "GEN01").map((d) => d.projectCode!))];
  const near = unlinked.length ? await db.project.findMany({ where: { OR: unlinked.map((c) => ({ code: { startsWith: c } })) }, select: { id: true, code: true, name: true } }) : [];
  const nearBy = new Map<string, (typeof near)[number]>();
  for (const c of unlinked) {
    const hits = near.filter((p) => p.code.startsWith(c) && /^[A-Z]?$/.test(p.code.slice(c.length)));
    if (hits.length === 1) nearBy.set(c, hits[0]);
  }

  return rows.map((d0) => {
    const d = { ...d0, project: d0.project ?? (d0.projectCode ? nearBy.get(d0.projectCode) ?? null : null) };
    const mis = d.poRef ? byPo.get(d.poRef) ?? [] : [];
    // A docket with a PO: only an MIS without a PO in the same folder may be it.
    // A docket without a PO: any MIS in the same supplier folder may be it.
    const possibleMis = !mis.length && d.folderKey ? (d.poRef ? noPoByFolder : allByFolder).get(d.folderKey) ?? [] : [];
    const appMatches = !mis.length && d.poRef ? appText.filter((a) => ` ${a.digits.replace(/\b0+(\d)/g, "$1")} `.includes(` ${d.poRef} `)).slice(0, 3) : [];
    const state: DeliveryState = d.resolution ? "RESOLVED" : mis.length ? "MIS_FOUND" : d.overhead ? "OVERHEAD" : possibleMis.length || appMatches.length ? "POSSIBLE" : "NO_MIS";
    const daysSince = d.docketDate ? Math.max(0, Math.floor((now.getTime() - d.docketDate.getTime()) / 86_400_000)) : null;
    return { ...d, state, mis, possibleMis, appMatches, daysSince };
  });
}

export function deliveryCounts(rows: { state: DeliveryState }[]) {
  const c: Record<DeliveryState, number> = { MIS_FOUND: 0, POSSIBLE: 0, NO_MIS: 0, RESOLVED: 0, OVERHEAD: 0 };
  for (const r of rows) c[r.state]++;
  return c;
}

export const RESOLUTIONS = { DONE_ELSEWHERE: "MIS done (filed elsewhere / on paper)", NOT_NEEDED: "MIS not needed" } as const;

/** A person records that the MIS exists elsewhere, or is not needed, with a note. */
export async function resolveDelivery(actor: Actor, id: string, kind: string, note: string) {
  assertCan(actor, "inspection.write");
  if (!(kind in RESOLUTIONS)) throw new ValidationError("Choose what happened.");
  if (!note?.trim()) throw new ValidationError("Add a short note, e.g. \"MIS in Teams chat 24 Nov\" or \"consumables, no inspection required\".");
  await transaction(async (tx) => {
    const d = await tx.delivery.findUnique({ where: { id } });
    if (!d) throw new ValidationError("Not found.");
    if (d.resolution) throw new ValidationError("Already recorded.");
    await tx.delivery.update({ where: { id }, data: { resolution: kind, resolutionNote: note.trim().slice(0, 500), resolvedByName: actor.name, resolvedAt: new Date() } });
    await recordEvent(tx, actor, "delivery.resolve", "Delivery", id, { summary: `${d.fileName}: ${RESOLUTIONS[kind as keyof typeof RESOLUTIONS]} — ${note.trim().slice(0, 200)}` });
  });
}

/** Undo a person's decision (e.g. recorded on the wrong docket). */
export async function reopenDelivery(actor: Actor, id: string) {
  assertCan(actor, "inspection.write");
  await transaction(async (tx) => {
    const d = await tx.delivery.findUnique({ where: { id } });
    if (!d?.resolution) throw new ValidationError("Nothing to undo.");
    await tx.delivery.update({ where: { id }, data: { resolution: null, resolutionNote: null, resolvedByName: null, resolvedAt: null } });
    await recordEvent(tx, actor, "delivery.reopen", "Delivery", id, { summary: `${d.fileName}: decision undone (was: ${d.resolutionNote ?? ""})` });
  });
}
