import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { dismissCandidate, importCandidates, listCandidates, markCandidateIssued } from "@/lib/services/nc-candidates";
import { raiseNcr } from "@/lib/services/ncrs";
import { importProjectUpdates, latestUpdates } from "@/lib/services/project-updates";
import { makeActor, resetDb } from "./helpers";

describe("Daily Management Meeting updates", () => {
  beforeEach(resetDb);

  it("adds each line once, reports unknown projects, and shows the newest first", async () => {
    await db.project.create({ data: { code: "AMM900", name: "Test kiosks", status: "ACTIVE" } as never });
    const items = [
      { project: "AMM900", noteDate: "2026-11-24", kind: "note" as const, text: "Frames welded.", source: "Daily.xlsx / AMM900" },
      { project: "amm900", noteDate: "2026-11-25", kind: "note" as const, text: "Painting started.", source: "Daily.xlsx / AMM900" },
      { project: "AMM900", noteDate: null, kind: "delivery" as const, text: "Delivery end Jan 2027", source: "Daily.xlsx / AMM900" },
      { project: "AMM999", noteDate: "2026-11-25", kind: "note" as const, text: "Not in the app.", source: "Daily.xlsx / AMM999" },
    ];
    expect(await importProjectUpdates(items)).toMatchObject({ added: 3, unchanged: 0, missingProjects: ["AMM999"], possibleNcs: 0 });
    expect((await importProjectUpdates(items)).added).toBe(0);
    const [u] = await latestUpdates();
    expect(u.project.code).toBe("AMM900");
    expect(u.notes.map((n) => n.text)).toEqual(["Painting started.", "Frames welded."]);
    expect(u.delivery?.text).toBe("Delivery end Jan 2027");
  });
});

describe("possible non-conformances from meeting notes", () => {
  beforeEach(resetDb);

  it("lists a defect note for a person to issue (no NCR is raised automatically), once; issuing or dismissing records who decided", async () => {
    const actor = await makeActor("ADMIN");
    const p = await db.project.create({ data: { code: "AMM901", name: "Test skids", status: "ACTIVE" } as never });
    const items = [
      { project: "AMM901", noteDate: "2026-11-27", kind: "note" as const, text: "Transport › Delivery: pallet with the cable ladder had come loose and the ladder was damaged.", source: "Daily.xlsx / AMM901", possibleNc: { defectCategory: "Supplier", department: "Stores / Logistics", componentRef: "Cable ladder" } },
      { project: "AMM901", noteDate: "2026-11-27", kind: "note" as const, text: "Programme › Painting starts Monday.", source: "Daily.xlsx / AMM901" },
    ];
    expect((await importProjectUpdates(items)).possibleNcs).toBe(1);
    expect((await importProjectUpdates(items)).possibleNcs).toBe(0);
    expect(await db.ncr.count({ where: { projectId: p.id } })).toBe(0);
    const [c] = await listCandidates();
    expect(c).toMatchObject({ projectId: p.id, suggestedCategory: "Supplier", suggestedDepartment: "Stores / Logistics", status: "OPEN" });

    const ncr = await raiseNcr(actor, { projectId: p.id, defectCategory: "Supplier", department: "Stores / Logistics", description: c.text });
    await markCandidateIssued(actor, c.id, ncr);
    expect(await db.ncCandidate.findUniqueOrThrow({ where: { id: c.id } })).toMatchObject({ status: "ISSUED", ncrId: ncr.id, decidedByName: actor.name });

    await importCandidates([{ meeting: "Weekly meeting", project: "AMM901", noteDate: "2026-11-26", text: "Scratch on door", source: "Weekly mins" }]);
    const open = await listCandidates();
    await expect(dismissCandidate(actor, open[0].id, "")).rejects.toThrow();
    await dismissCandidate(actor, open[0].id, "Already covered by NCR-0001");
    expect(await listCandidates()).toHaveLength(0);
  });
});
