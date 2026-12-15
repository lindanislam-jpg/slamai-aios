import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { recordEvent } from "../audit";
import { db } from "../db";
import { ValidationError } from "../errors";
import type { Actor } from "../permissions";
import { assertCan, found, transaction } from "./base";

/**
 * Sign-off gap check on returned QC pack files.
 *
 * The check itself runs outside the app (scripts/signoff/check_signoffs.py,
 * local OCR on the scanned PDF): for each "Final QC Release of Section" row it
 * measures whether there is handwriting in the signature box and the Date
 * box. The results are imported here and shown as flags for a person to look
 * at. Nothing here accepts, releases or rejects a pack, and a flag never
 * changes the pack or its files: a person records whether each flag is a real
 * gap ("confirmed") or a false alarm.
 */

export type SignoffStatus = "ok" | "gaps" | "no_block";
export type SignoffOutcome = "confirmed" | "false_alarm";

export interface SignoffGap {
  page: number;
  where: string;
  role: string;
  missing: "signature" | "date";
  /** empty: no ink at all. unclear: a line struck through, "N/A", a stray stroke or a very faint mark. */
  level?: "empty" | "unclear";
}

export interface SignoffRow {
  page: number;
  role: string;
  signature: number;
  date: number | null;
  hasDateBox: boolean;
}

export interface SignoffImportItem {
  sha256: string;
  method: string;
  status: SignoffStatus;
  pages: number;
  gaps: SignoffGap[];
  rows: SignoffRow[];
}

const gapSchema = z.object({
  page: z.number().int().min(1),
  where: z.string().max(60),
  role: z.string().max(60),
  missing: z.enum(["signature", "date"]),
  level: z.enum(["empty", "unclear"]).optional(),
});
const rowSchema = z.object({
  page: z.number().int().min(1),
  role: z.string().max(60),
  signature: z.number(),
  date: z.number().nullable(),
  hasDateBox: z.boolean(),
});
const itemSchema = z.object({
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  method: z.string().min(1).max(40),
  status: z.enum(["ok", "gaps", "no_block"]),
  pages: z.number().int().min(0),
  gaps: z.array(gapSchema).max(100),
  rows: z.array(rowSchema).max(200),
});

/** Same result as before? Then a person's review of it still stands. */
function sameResult(a: { status: string; gaps: unknown }, b: { status: string; gaps: unknown }) {
  // Postgres JSONB re-orders object keys, so compare the fields, not the stored text.
  const key = (gaps: unknown) =>
    ((gaps as SignoffGap[] | null) ?? [])
      .map((g) => [g.page, g.where, g.role, g.missing, g.level ?? ""].join("|"))
      .sort()
      .join("\n");
  return a.status === b.status && key(a.gaps) === key(b.gaps);
}

/**
 * Store check results against every live pack file with the same bytes
 * (sha256). A re-run with the same result keeps the existing review; a changed
 * result replaces it, because the review was about the old flags.
 */
export async function importSignoffChecks(actor: Actor, raw: SignoffImportItem[]) {
  const tally = { created: 0, updated: 0, unchanged: 0, noFile: 0, failed: 0 };
  for (const r of raw) {
    const parsed = itemSchema.safeParse(r);
    if (!parsed.success) {
      tally.failed++;
      continue;
    }
    const it = parsed.data;
    const files = await db.projectFile.findMany({
      where: { sha256: it.sha256, removedAt: null, qualityPackId: { not: null } },
      select: { id: true, code: true, fileName: true, signoffCheck: true },
    });
    if (!files.length) {
      tally.noFile++;
      continue;
    }
    for (const f of files) {
      const data = {
        sha256: it.sha256,
        method: it.method,
        status: it.status,
        pages: it.pages,
        gaps: it.gaps as unknown as Prisma.InputJsonValue,
        rows: it.rows as unknown as Prisma.InputJsonValue,
      };
      const before = f.signoffCheck;
      if (before && sameResult(before, it) && before.method === it.method) {
        tally.unchanged++;
        continue;
      }
      await transaction(async (tx) => {
        if (before) {
          await tx.signoffCheck.update({
            where: { id: before.id },
            data: { ...data, checkedAt: new Date(), reviewOutcome: null, reviewNote: null, reviewedByName: null, reviewedAt: null },
          });
        } else {
          await tx.signoffCheck.create({ data: { ...data, projectFileId: f.id } });
        }
        await recordEvent(tx, actor, "signoff_check.import", "ProjectFile", f.id, {
          summary: `${f.code} ${f.fileName}: sign-off check ${it.status}${it.gaps.length ? ` (${it.gaps.length} to look at)` : ""}`,
        });
      });
      if (before) tally.updated++;
      else tally.created++;
    }
  }
  return tally;
}

export interface SignoffListRow {
  id: string;
  status: SignoffStatus;
  gaps: SignoffGap[];
  pages: number;
  checkedAt: Date;
  reviewOutcome: SignoffOutcome | null;
  reviewNote: string | null;
  reviewedByName: string | null;
  reviewedAt: Date | null;
  file: { id: string; code: string; fileName: string };
  pack: { id: string; code: string; name: string; discipline: string } | null;
  project: { id: string; code: string; name: string };
}

function toRow(c: Prisma.SignoffCheckGetPayload<{ include: typeof listInclude }>): SignoffListRow {
  return {
    id: c.id,
    status: c.status as SignoffStatus,
    gaps: (c.gaps as unknown as SignoffGap[]) ?? [],
    pages: c.pages,
    checkedAt: c.checkedAt,
    reviewOutcome: (c.reviewOutcome as SignoffOutcome | null) ?? null,
    reviewNote: c.reviewNote,
    reviewedByName: c.reviewedByName,
    reviewedAt: c.reviewedAt,
    file: { id: c.projectFile.id, code: c.projectFile.code, fileName: c.projectFile.fileName },
    pack: c.projectFile.qualityPack,
    project: c.projectFile.project,
  };
}

const listInclude = {
  projectFile: {
    select: {
      id: true,
      code: true,
      fileName: true,
      project: { select: { id: true, code: true, name: true } },
      qualityPack: { select: { id: true, code: true, name: true, discipline: true } },
    },
  },
} satisfies Prisma.SignoffCheckInclude;

const projNum = (code: string) => Number(code.replace(/\D/g, "")) || 0;

/** Every check on a live file, project by project (optionally one project). */
export async function signoffChecks(projectId?: string): Promise<SignoffListRow[]> {
  const rows = await db.signoffCheck.findMany({
    where: { projectFile: { removedAt: null, ...(projectId ? { projectId } : {}) } },
    include: listInclude,
  });
  return rows
    .map(toRow)
    .sort(
      (a, b) =>
        projNum(a.project.code) - projNum(b.project.code) ||
        a.project.code.localeCompare(b.project.code) ||
        (a.pack?.name ?? "").localeCompare(b.pack?.name ?? "") ||
        a.file.fileName.localeCompare(b.file.fileName, undefined, { numeric: true }),
    );
}

export interface SignoffSummary {
  checked: number;
  ok: number;
  toReview: number;
  confirmed: number;
  falseAlarms: number;
  notChecked: number;
}

export function summariseSignoffs(rows: SignoffListRow[]): SignoffSummary {
  const s: SignoffSummary = { checked: 0, ok: 0, toReview: 0, confirmed: 0, falseAlarms: 0, notChecked: 0 };
  for (const r of rows) {
    if (r.status === "no_block") {
      s.notChecked++;
      continue;
    }
    s.checked++;
    if (r.status === "ok") s.ok++;
    else if (r.reviewOutcome === "confirmed") s.confirmed++;
    else if (r.reviewOutcome === "false_alarm") s.falseAlarms++;
    else s.toReview++;
  }
  return s;
}

/** Checks for the given files, keyed by file id (for badges next to file names). */
export async function signoffByFile(fileIds: string[]) {
  if (!fileIds.length) return new Map<string, { status: SignoffStatus; gaps: SignoffGap[]; reviewOutcome: SignoffOutcome | null }>();
  const rows = await db.signoffCheck.findMany({
    where: { projectFileId: { in: fileIds } },
    select: { projectFileId: true, status: true, gaps: true, reviewOutcome: true },
  });
  return new Map(
    rows.map((r) => [
      r.projectFileId,
      { status: r.status as SignoffStatus, gaps: (r.gaps as unknown as SignoffGap[]) ?? [], reviewOutcome: (r.reviewOutcome as SignoffOutcome | null) ?? null },
    ]),
  );
}

/** "Quality Manager signature, Factory Manager date (unclear)" */
export function describeGaps(gaps: SignoffGap[]) {
  return gaps.map((g) => `${g.role} ${g.missing}${g.level === "unclear" ? " (unclear)" : ""}`).join(", ");
}

/**
 * A person's verdict on a flag. "confirmed": the box really is empty (chase
 * the signature on paper). "false_alarm": not a gap — it is signed, or the
 * row is struck through / not applicable; the check misread it.
 * Recording it changes nothing on the pack or its files.
 */
export async function reviewSignoff(actor: Actor, id: string, raw: { outcome: string; note?: string | null }) {
  assertCan(actor, "inspection.write");
  const d = z
    .object({ outcome: z.enum(["confirmed", "false_alarm"]), note: z.string().trim().max(500).optional().nullable() })
    .parse(raw);
  return transaction(async (tx) => {
    const before = found(
      await tx.signoffCheck.findUnique({ where: { id }, include: { projectFile: { select: { id: true, code: true, fileName: true } } } }),
      "Sign-off check",
    );
    if (before.status !== "gaps") throw new ValidationError("Only a flagged file can be reviewed.");
    const row = await tx.signoffCheck.update({
      where: { id },
      data: { reviewOutcome: d.outcome, reviewNote: d.note || null, reviewedByName: actor.name, reviewedAt: new Date() },
    });
    await recordEvent(tx, actor, "signoff_check.review", "ProjectFile", before.projectFile.id, {
      summary: `${before.projectFile.code} ${before.projectFile.fileName}: sign-off flag ${d.outcome === "confirmed" ? "confirmed missing" : "marked not a gap"}${d.note ? ` — ${d.note}` : ""}`,
      before: { reviewOutcome: before.reviewOutcome },
      after: { reviewOutcome: d.outcome },
    });
    return row;
  });
}

/** Undo a verdict (back to "to look at"). */
export async function clearSignoffReview(actor: Actor, id: string) {
  assertCan(actor, "inspection.write");
  return transaction(async (tx) => {
    const before = found(
      await tx.signoffCheck.findUnique({ where: { id }, include: { projectFile: { select: { id: true, code: true, fileName: true } } } }),
      "Sign-off check",
    );
    if (!before.reviewOutcome) return before;
    const row = await tx.signoffCheck.update({
      where: { id },
      data: { reviewOutcome: null, reviewNote: null, reviewedByName: null, reviewedAt: null },
    });
    await recordEvent(tx, actor, "signoff_check.review_cleared", "ProjectFile", before.projectFile.id, {
      summary: `${before.projectFile.code} ${before.projectFile.fileName}: sign-off review cleared`,
      before: { reviewOutcome: before.reviewOutcome },
      after: { reviewOutcome: null },
    });
    return row;
  });
}
