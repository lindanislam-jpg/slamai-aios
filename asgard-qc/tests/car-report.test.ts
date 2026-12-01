import JSZip from "jszip";
import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { carDocx } from "@/lib/reports/car-docx";
import { raiseNcr } from "@/lib/services/ncrs";
import { makeActor, resetDb } from "./helpers";

describe("Corrective Action Report (QF 5.02)", () => {
  beforeEach(resetDb);

  it("produces a Word document with the NCR's details in the company form layout", async () => {
    const actor = await makeActor("ADMIN");
    const p = await db.project.create({ data: { code: "AMM902", name: "Test kiosk", status: "ACTIVE" } as never });
    const n = await raiseNcr(actor, { projectId: p.id, defectCategory: "Drawing / revision", department: "Design / Engineering", componentRef: "Roof parapet PFC", description: "A PFC is missing on the roof parapet in the structural model." });
    const { buffer, filename } = await carDocx(n.id);
    expect(filename).toMatch(/^CAR NCR-\d+ – Roof parapet PFC\.docx$/);
    const xml = await (await JSZip.loadAsync(buffer)).file("word/document.xml")!.async("string");
    for (const s of ["CORRECTIVE ACTION REPORT", "Section 1: To be completed by Assigner", "Section 2: To be completed by Assignee", "Section 3: Sign-Off &amp; Closure", "AMM902", "Design / Engineering", "A PFC is missing on the roof parapet", "Must be completed and returned within 48 Hours"]) expect(xml).toContain(s);
  });
});
