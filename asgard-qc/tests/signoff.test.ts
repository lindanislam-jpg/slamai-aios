import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { createProject } from "@/lib/services/projects";
import { uploadProjectFiles } from "@/lib/services/files";
import { importPacks, PACK_FILE_NOTE } from "@/lib/services/quality-packs";
import { clearSignoffReview, describeGaps, importSignoffChecks, reviewSignoff, signoffByFile, signoffChecks, summariseSignoffs, type SignoffImportItem } from "@/lib/services/signoff";
import { makeActor, resetDb } from "./helpers";

const sha = (s: string) => createHash("sha256").update(s).digest("hex");

async function packWithFiles(names: string[]) {
  const admin = await makeActor("ADMIN");
  const p = await createProject(admin, { name: "Skids" });
  const base = "X/2. Returned/ATS Skids";
  await importPacks(admin, [{ project: p.code, discipline: "Structural", name: "ATS Skids", stage: "RETURNED", kind: "folder", sourcePath: base }]);
  const pack = (await db.qualityPack.findFirst({ where: { projectId: p.id } }))!;
  const ids: string[] = [];
  for (const n of names) {
    const [r] = await uploadProjectFiles(admin, p.id, [{ name: n, data: Buffer.from(n) }], { category: "Handover / QC pack", unitId: null, notes: `${PACK_FILE_NOTE}${base}/${n}` });
    if (!r.ok) throw new Error("upload failed");
    await db.projectFile.update({ where: { id: r.id }, data: { qualityPackId: pack.id } });
    ids.push(r.id);
  }
  return { admin, project: p, pack, ids };
}

const item = (name: string, over: Partial<SignoffImportItem> = {}): SignoffImportItem => ({
  sha256: sha(name),
  method: "ocr-ink-v1",
  status: "ok",
  pages: 3,
  gaps: [],
  rows: [{ page: 3, role: "Factory Manager", signature: 0.05, date: null, hasDateBox: false }],
  ...over,
});

const qmGap = { page: 3, where: "Final QC Release", role: "Quality Manager", missing: "signature" as const, level: "empty" as const };

describe("sign-off check", () => {
  beforeEach(resetDb);

  it("stores results against pack files by their bytes, summarises them, and keeps a review when the result is unchanged", async () => {
    const { admin, ids } = await packWithFiles(["a.pdf", "b.pdf", "c.pdf"]);
    const r1 = await importSignoffChecks(admin, [
      item("a.pdf"),
      item("b.pdf", { status: "gaps", gaps: [qmGap] }),
      item("c.pdf", { status: "no_block", rows: [] }),
      item("not-in-app.pdf"),
      { ...item("bad.pdf"), sha256: "nope" },
    ]);
    expect(r1).toEqual({ created: 3, updated: 0, unchanged: 0, noFile: 1, failed: 1 });

    const rows = await signoffChecks();
    expect(summariseSignoffs(rows)).toEqual({ checked: 2, ok: 1, toReview: 1, confirmed: 0, falseAlarms: 0, notChecked: 1 });
    const flagged = rows.find((r) => r.status === "gaps")!;
    expect(flagged.file.id).toBe(ids[1]);
    expect(flagged.pack?.name).toBe("ATS Skids");
    expect(describeGaps(flagged.gaps)).toBe("Quality Manager signature");
    expect(describeGaps([{ ...qmGap, missing: "date", level: "unclear" }])).toBe("Quality Manager date (unclear)");
    expect((await signoffByFile(ids)).get(ids[0])?.status).toBe("ok");

    await reviewSignoff(admin, flagged.id, { outcome: "confirmed", note: "QM away" });
    expect(summariseSignoffs(await signoffChecks())).toMatchObject({ toReview: 0, confirmed: 1 });

    // same result again: review kept
    expect(await importSignoffChecks(admin, [item("b.pdf", { status: "gaps", gaps: [qmGap] })])).toMatchObject({ unchanged: 1 });
    expect((await db.signoffCheck.findUnique({ where: { id: flagged.id } }))?.reviewOutcome).toBe("confirmed");

    // different result: the old review no longer applies
    expect(await importSignoffChecks(admin, [item("b.pdf")])).toMatchObject({ updated: 1 });
    const after = await db.signoffCheck.findUnique({ where: { id: flagged.id } });
    expect(after).toMatchObject({ status: "ok", reviewOutcome: null, reviewNote: null });

    const events = await db.auditEvent.findMany({ where: { action: { startsWith: "signoff_check." } } });
    expect(events.map((e) => e.action).sort()).toEqual(["signoff_check.import", "signoff_check.import", "signoff_check.import", "signoff_check.import", "signoff_check.review"]);
  });

  it("lets a person record a verdict and undo it; read-only users cannot; a clean file cannot be reviewed; packs are never changed", async () => {
    const { admin, pack } = await packWithFiles(["a.pdf", "b.pdf"]);
    await importSignoffChecks(admin, [item("a.pdf"), item("b.pdf", { status: "gaps", gaps: [qmGap] })]);
    const before = await db.qualityPack.findUnique({ where: { id: pack.id } });
    const all = await signoffChecks();
    const ok = all.find((x) => x.status === "ok")!;
    const gap = all.find((x) => x.status === "gaps")!;

    const auditor = await makeActor("AUDITOR");
    await expect(reviewSignoff(auditor, gap.id, { outcome: "false_alarm" })).rejects.toThrow();
    await expect(reviewSignoff(admin, ok.id, { outcome: "confirmed" })).rejects.toThrow(/flagged/);
    await expect(reviewSignoff(admin, gap.id, { outcome: "approved" })).rejects.toThrow();

    await reviewSignoff(admin, gap.id, { outcome: "false_alarm", note: "Signed in pencil" });
    expect(summariseSignoffs(await signoffChecks())).toMatchObject({ toReview: 0, falseAlarms: 1 });
    await clearSignoffReview(admin, gap.id);
    expect(summariseSignoffs(await signoffChecks())).toMatchObject({ toReview: 1, falseAlarms: 0 });

    expect(await db.qualityPack.findUnique({ where: { id: pack.id } })).toEqual(before);
  });

  it("drops checks of removed files from the lists", async () => {
    const { admin, ids } = await packWithFiles(["a.pdf"]);
    await importSignoffChecks(admin, [item("a.pdf", { status: "gaps", gaps: [qmGap] })]);
    expect(await signoffChecks()).toHaveLength(1);
    await db.projectFile.update({ where: { id: ids[0] }, data: { removedAt: new Date() } });
    expect(await signoffChecks()).toHaveLength(0);
  });
});
