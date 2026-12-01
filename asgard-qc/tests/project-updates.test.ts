import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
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
    expect(await importProjectUpdates(items)).toMatchObject({ added: 3, unchanged: 0, missingProjects: ["AMM999"], ncrsRaised: [] });
    expect((await importProjectUpdates(items)).added).toBe(0);
    const [u] = await latestUpdates();
    expect(u.project.code).toBe("AMM900");
    expect(u.notes.map((n) => n.text)).toEqual(["Painting started.", "Frames welded."]);
    expect(u.delivery?.text).toBe("Delivery end Jan 2027");
  });
});

describe("NCRs from meeting notes", () => {
  beforeEach(resetDb);

  it("raises one NCR for a note that reports a defect, quoting it, and never a second on a re-run", async () => {
    const actor = await makeActor("ADMIN");
    const p = await db.project.create({ data: { code: "AMM901", name: "Test skids", status: "ACTIVE" } as never });
    const items = [
      { project: "AMM901", noteDate: "2026-11-27", kind: "note" as const, text: "Transport › Delivery: pallet with the cable ladder had come loose and the ladder was damaged.", source: "Daily.xlsx / AMM901", raiseNcr: { defectCategory: "Supplier", componentRef: "Cable ladder" } },
      { project: "AMM901", noteDate: "2026-11-27", kind: "note" as const, text: "Programme › Painting starts Monday.", source: "Daily.xlsx / AMM901" },
    ];
    const first = await importProjectUpdates(items, actor);
    expect(first.ncrsRaised).toHaveLength(1);
    const ncr = await db.ncr.findFirstOrThrow({ where: { projectId: p.id } });
    expect(ncr.defectCategory).toBe("Supplier");
    expect(ncr.description).toContain("pallet with the cable ladder had come loose");
    expect(ncr.status).toBe("OPEN");
    expect((await importProjectUpdates(items, actor)).ncrsRaised).toEqual([]);
    expect(await db.ncr.count({ where: { projectId: p.id } })).toBe(1);
  });
});
