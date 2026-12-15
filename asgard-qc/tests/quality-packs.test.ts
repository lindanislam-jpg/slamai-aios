import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { createProject } from "@/lib/services/projects";
import { uploadProjectFiles } from "@/lib/services/files";
import { attachFilesToPacks, disciplineName, importPacks, listPacks, markPackReturned, packCounts, packsFromFiles, packTargets, recordPack } from "@/lib/services/quality-packs";
import { makeActor, resetDb } from "./helpers";

describe("quality packs", () => {
  beforeEach(resetDb);

  it("names disciplines from the SharePoint folder names", () => {
    expect(disciplineName("2. Structural Inspections")).toBe("Structural");
    expect(disciplineName("5. Electrical Inspections")).toBe("Electrical");
    expect(disciplineName("Painting")).toBe("Painting");
  });

  it("imports the SharePoint listing once, refreshes file lists, never invents dates, and counts returned vs issued", async () => {
    const admin = await makeActor("ADMIN");
    const p = await createProject(admin, { name: "Skids", code: "AMM602" });
    const base = { project: "amm602", discipline: "Structural" };
    const items = [
      { ...base, stage: "RETURNED" as const, name: "Admin Skid", kind: "folder" as const, fileCount: 2, files: ["a.pdf", "b.xlsx"], sourcePath: "X/2. Returned/Admin Skid" },
      { ...base, stage: "ISSUED" as const, name: "Number 1 Paint QC Pack.pdf", kind: "file" as const, sourcePath: "X/1. Issued/Number 1 Paint QC Pack.pdf" },
      { ...base, project: "AMM999", stage: "ISSUED" as const, name: "x", kind: "file" as const, sourcePath: "Y/x" },
    ];
    const r1 = await importPacks(admin, items);
    expect(r1).toMatchObject({ created: 2, failed: 1, missingProjects: ["AMM999"] });
    const r2 = await importPacks(admin, [{ ...items[0], fileCount: 3, files: ["a.pdf", "b.xlsx", "c.pdf"] }, items[1]]);
    expect(r2).toMatchObject({ created: 0, updated: 1, unchanged: 1 });
    const rows = await listPacks({ projectId: p.id });
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => r.returnedAt === null && r.issuedAt === null)).toBe(true);
    expect((await listPacks({ stage: "RETURNED" }))[0]).toMatchObject({ name: "Admin Skid", fileCount: 3 });
    expect(await packCounts()).toMatchObject([{ returned: 1, issued: 1, byDiscipline: { Structural: { returned: 1, issued: 1 } } }]);
    expect(await packCounts({ stage: "RETURNED" })).toMatchObject([{ returned: 1, issued: 0 }]);
  });

  it("records a pack by hand and marks an issued pack returned, with an audit trail; viewers cannot", async () => {
    const qc = await makeActor("QC_INSPECTOR", "Inspector One");
    const p = await createProject(await makeActor("ADMIN"), { name: "Kiosk" });
    const pk = await recordPack(qc, { projectId: p.id, discipline: "Electrical", name: "Kiosk 3 electrical pack", stage: "ISSUED", date: "2026-11-01" });
    expect(pk).toMatchObject({ code: expect.stringMatching(/^QP-/), stage: "ISSUED", createdByName: "Inspector One" });
    const back = await markPackReturned(qc, pk.id, { date: "2026-11-10", returnedByName: "Shop floor" });
    expect(back).toMatchObject({ stage: "RETURNED", returnedByName: "Shop floor" });
    expect(back.returnedAt?.toISOString().slice(0, 10)).toBe("2026-11-10");
    await expect(markPackReturned(qc, pk.id, {})).rejects.toThrow(/already returned/);
    expect(await db.auditEvent.count({ where: { entityId: pk.id } })).toBe(2);
    await expect(recordPack(await makeActor("AUDITOR"), { projectId: p.id, discipline: "Electrical", name: "x", stage: "ISSUED" })).rejects.toThrow();
  });

  it("turns uploaded PDFs into packs named after the file, linked for download, once", async () => {
    const qm = await makeActor("QUALITY_MANAGER");
    const p = await createProject(qm, { name: "Skids" });
    const up = await uploadProjectFiles(qm, p.id, [{ name: "Skid No 4 Paint QC Pack.pdf", data: Buffer.from("%PDF-1.4 test pack 4") }, { name: "Skid No 5.pdf", data: Buffer.from("%PDF-1.4 test pack 5") }], { category: "Handover / QC pack", unitId: null, notes: null });
    const codes = up.flatMap((u) => (u.ok ? [u.code] : []));
    expect(codes).toHaveLength(2);
    const r = await packsFromFiles(qm, { projectId: p.id, discipline: "Structural", stage: "RETURNED", date: "2026-11-12", fileCodes: [...codes, "PF-9999"] });
    expect(r.created).toHaveLength(2);
    expect(r.skipped).toEqual(["PF-9999 (file not found on this project)"]);
    const rows = await listPacks({ projectId: p.id, stage: "RETURNED" });
    expect(rows.map((x) => x.name).sort()).toEqual(["Skid No 4 Paint QC Pack", "Skid No 5"]);
    expect(rows[0].projectFile?.fileName).toMatch(/\.pdf$/);
    expect(rows[0].returnedAt?.toISOString().slice(0, 10)).toBe("2026-11-12");
    expect((await packsFromFiles(qm, { projectId: p.id, discipline: "Structural", stage: "RETURNED", fileCodes: codes })).created).toHaveLength(0);
  });

  it("links uploaded files to the pack they came from, once, and only on the pack's own project", async () => {
    const qm = await makeActor("QUALITY_MANAGER");
    const p = await createProject(qm, { name: "Skids", code: "AMM602" });
    const other = await createProject(qm, { name: "Other", code: "AMM999" });
    await importPacks(qm, [{ project: "AMM602", discipline: "Structural", stage: "RETURNED", name: "Admin Skid", kind: "folder", fileCount: 2, files: [], sourcePath: "X/2. Returned/Admin Skid" }]);
    const [pack] = await packTargets(p.id);
    expect(pack).toMatchObject({ name: "Admin Skid", files: 0, job: "AMM602" });
    const up = await uploadProjectFiles(qm, p.id, [{ name: "Skid A.pdf", data: Buffer.from("%PDF a") }, { name: "Skid B.pdf", data: Buffer.from("%PDF b") }], { category: "Handover / QC pack", unitId: null, notes: null });
    const wrong = await uploadProjectFiles(qm, other.id, [{ name: "Elsewhere.pdf", data: Buffer.from("%PDF c") }], { category: "Handover / QC pack", unitId: null, notes: null });
    const codes = up.flatMap((u) => (u.ok ? [u.code] : []));
    const wrongCode = wrong.flatMap((u) => (u.ok ? [u.code] : []))[0];
    const r = await attachFilesToPacks(qm, [...codes.map((c) => ({ packId: pack.id, fileCode: c })), { packId: pack.id, fileCode: wrongCode }]);
    expect(r).toMatchObject({ linked: 2, already: 0 });
    expect(r.problems).toHaveLength(1);
    expect((await attachFilesToPacks(qm, [{ packId: pack.id, fileCode: codes[0] }])).already).toBe(1);
    expect((await packTargets(p.id))[0].files).toBe(2);
    expect((await listPacks({ projectId: p.id }))[0].attachedFiles.map((f) => f.fileName)).toEqual(["Skid A.pdf", "Skid B.pdf"]);
    await expect(attachFilesToPacks(await makeActor("AUDITOR"), [])).rejects.toThrow();
  });
});

describe("pack folders", () => {
  beforeEach(resetDb);
  it("groups a pack's SharePoint files by sub-folder and lists files not yet in the app", async () => {
    const { PACK_FILE_NOTE, packWithFiles, packProjectFolders, packGroupFolders, packsInGroup } = await import("@/lib/services/quality-packs");
    const admin = await makeActor("ADMIN");
    const p = await createProject(admin, { name: "Skids" });
    const base = "Proj/2. Returned/ATS Skids";
    await importPacks(admin, [{ project: p.code, discipline: "Structural", name: "ATS Skids", stage: "RETURNED", kind: "folder", sourcePath: base, files: ["Painting/a.pdf", "Structural/b.pdf", "c.pdf", "Painting/missing.pdf"] }]);
    const pack = (await db.qualityPack.findFirst({ where: { projectId: p.id } }))!;
    for (const rel of ["Painting/a.pdf", "Structural/b.pdf", "c.pdf"]) {
      const [r] = await uploadProjectFiles(admin, p.id, [{ name: rel.split("/").pop()!, data: Buffer.from(rel) }], { category: "Handover / QC pack", unitId: null, notes: `${PACK_FILE_NOTE}${base}/${rel}` });
      if (!r.ok) throw new Error("upload failed");
      await db.projectFile.update({ where: { id: r.id }, data: { qualityPackId: pack.id } });
    }
    const d = (await packWithFiles(pack.id))!;
    expect(d.folders.map((f) => [f.folder, f.files.map((x) => x.fileName)])).toEqual([["", ["c.pdf"]], ["Painting", ["a.pdf"]], ["Structural", ["b.pdf"]]]);
    expect(d.notInApp).toEqual(["Painting/missing.pdf"]);
    const proj = await packProjectFolders();
    expect(proj[0]).toMatchObject({ returned: 1, files: 3 });
    expect(await packGroupFolders(p.id)).toEqual([expect.objectContaining({ discipline: "Structural", stage: "RETURNED", packs: 1, files: 3 })]);
    expect((await packsInGroup(p.id, "Structural", "RETURNED")).map((x) => x.name)).toEqual(["ATS Skids"]);
  });
});

describe("chase list", () => {
  beforeEach(resetDb);
  it("splits issued packs into not back / probably back / reference, per project", async () => {
    const { packChase, chaseCounts } = await import("@/lib/services/quality-packs");
    const admin = await makeActor("ADMIN");
    const p = await createProject(admin, { name: "Skids" });
    const other = await createProject(admin, { name: "Other" });
    const b = "X/2. Structural Inspections";
    await importPacks(admin, [
      { project: p.code, discipline: "Structural", stage: "RETURNED", name: "ATS Skids", kind: "folder", sourcePath: `${b}/2. Returned/ATS Skids`, files: ["Structural QC Packs/Skid No 1.pdf"] },
      { project: p.code, discipline: "Structural", stage: "ISSUED", name: "Number 1.pdf", kind: "file", sourcePath: `${b}/1. Issued/Number 1.pdf` },
      { project: p.code, discipline: "Structural", stage: "ISSUED", name: "Number 2.pdf", kind: "file", sourcePath: `${b}/1. Issued/Number 2.pdf` },
      { project: p.code, discipline: "Structural", stage: "ISSUED", name: "Number 1 to 20 Weld Map.pdf", kind: "file", sourcePath: `${b}/1. Issued/Number 1 to 20 Weld Map.pdf` },
      // same name in another project with nothing returned stays out
      { project: other.code, discipline: "Structural", stage: "ISSUED", name: "Number 1.pdf", kind: "file", sourcePath: `Y/1. Issued/Number 1.pdf` },
    ]);
    const rows = await packChase();
    const s = (code: string, name: string) => rows.find((r) => r.project.code === code && r.name === name)?.status;
    expect(s(p.code, "Number 1.pdf")).toBe("back");
    expect(rows.find((r) => r.project.code === p.code && r.name === "Number 1.pdf")?.matchedWith).toBe("ATS Skids › Structural QC Packs › Skid No 1.pdf");
    expect(s(p.code, "Number 2.pdf")).toBe("out");
    expect(s(p.code, "Number 1 to 20 Weld Map.pdf")).toBe("reference");
    expect(s(other.code, "Number 1.pdf")).toBe("out");
    expect(chaseCounts(rows).get(p.id)).toEqual({ out: 1, back: 1, reference: 1 });
    expect(await packChase(other.id)).toHaveLength(1);
  });
});
