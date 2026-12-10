import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { importDeliveries, listDeliveries, normPo, reopenDelivery, resolveDelivery } from "@/lib/services/deliveries";
import { makeActor, resetDb } from "./helpers";

const url = (n: string) => `https://example.invalid/${n}`;

describe("deliveries & MIS", () => {
  beforeEach(resetDb);

  it("normalises PO numbers", () => {
    expect(normPo("PO018819")).toBe("18819");
    expect(normPo("PO 18566")).toBe("18566");
    expect(normPo(null)).toBeNull();
    expect(normPo("12")).toBeNull();
  });

  it("matches dockets to MIS by PO, flags possible matches, keeps overheads apart, and imports once", async () => {
    const p = await db.project.create({ data: { code: "AMM900", name: "Test kiosks", status: "ACTIVE" } as never });
    await db.inspection.create({ data: { code: "INS-1", projectId: p.id, type: "INCOMING_MATERIAL", componentRef: "Steel PO 018700", status: "SUBMITTED" } as never });
    const payload = {
      dockets: [
        { sourceId: "d1", fileName: "2026-11-24 DD PO018566.pdf", url: url("d1"), project: "AMM900", supplier: "Green Square", po: "PO018566", docketDate: "2026-11-24" },
        { sourceId: "d2", fileName: "2026-11-30 DD PO18861.pdf", url: url("d2"), project: "AMM900", supplier: "Kelliher", po: "PO18861", docketDate: "2026-11-30" },
        { sourceId: "d3", fileName: "2026.10.28_DD.pdf", url: url("d3"), project: "AMM900", supplier: "Actec", po: null, docketDate: "2026-10-28" },
        { sourceId: "d4", fileName: "2026-11-23 DD PO18810.pdf", url: url("d4"), project: "GEN01", supplier: "EPT", po: "PO18810", docketDate: "2026-11-23" },
        { sourceId: "d5", fileName: "2026-11-20 DD PO18700.pdf", url: url("d5"), project: "AMM900", supplier: "SB Steel", po: "PO18700", docketDate: "2026-11-20" },
        { sourceId: "bad", fileName: "x.pdf", url: "javascript:alert(1)", project: "AMM900" },
      ],
      mis: [
        { sourceId: "m1", fileName: "2026.11.24-GS-MIS-(PO18566).pdf", url: url("m1"), project: "AMM900", supplier: "Green Square", pos: ["PO18566"], reportDate: "2026-11-24" },
        { sourceId: "m2", fileName: "MIS.pdf", url: url("m2"), project: "AMM900", supplier: "Actec", pos: [], reportDate: "2026-11-10" },
      ],
    };
    expect(await importDeliveries(payload)).toMatchObject({ docketsAdded: 5, misAdded: 2, projectsNotInApp: ["GEN01"] });
    expect(await importDeliveries(payload)).toMatchObject({ docketsAdded: 0, docketsUnchanged: 5, misAdded: 0 });

    const rows = await listDeliveries(new Date("2026-12-10T12:00:00Z"));
    const by = Object.fromEntries(rows.map((r) => [r.sourceId, r]));
    expect(by.d1.state).toBe("MIS_FOUND");
    expect(by.d2.state).toBe("NO_MIS");
    expect(by.d2.daysSince).toBe(10);
    expect(by.d3.state).toBe("POSSIBLE");
    expect(by.d4.state).toBe("OVERHEAD");
    expect(by.d5.state).toBe("POSSIBLE");
    expect(by.d5.appMatches.map((a) => a.code)).toEqual(["INS-1"]);
    expect(await db.inspection.count()).toBe(1); // nothing created or changed in inspections
    // A folder code without the app's letter suffix still links to the one matching project.
    const k = await db.project.create({ data: { code: "AMM874K", name: "Kiosk", status: "ACTIVE" } as never });
    await importDeliveries({ dockets: [{ sourceId: "d9", fileName: "2026-12-01 DD PO18999.pdf", url: url("d9"), project: "AMM874", supplier: "MSS", po: "PO18999", docketDate: "2026-12-01" }], mis: [] });
    expect((await listDeliveries()).find((r) => r.sourceId === "d9")?.project?.id).toBe(k.id);
  });

  it("a person records the MIS elsewhere / not needed with a note, which a re-import keeps; it can be undone", async () => {
    const qc = await makeActor("QC_INSPECTOR");
    const viewer = await makeActor("PRODUCTION_VIEWER");
    const payload = { dockets: [{ sourceId: "d1", fileName: "2026-11-30 DD PO18861.pdf", url: url("d1"), project: "AMM900", supplier: "Kelliher", po: "PO18861", docketDate: "2026-11-30" }], mis: [] };
    await importDeliveries(payload);
    const d = await db.delivery.findFirstOrThrow();
    await expect(resolveDelivery(viewer, d.id, "DONE_ELSEWHERE", "in Teams")).rejects.toThrow();
    await expect(resolveDelivery(qc, d.id, "DONE_ELSEWHERE", " ")).rejects.toThrow(/note/);
    await resolveDelivery(qc, d.id, "DONE_ELSEWHERE", "MIS in Teams chat 1 Dec (PO typed as 18856)");
    await importDeliveries(payload);
    const [row] = await listDeliveries();
    expect(row.state).toBe("RESOLVED");
    expect(row.resolvedByName).toBe(qc.name);
    expect(await db.auditEvent.count({ where: { action: "delivery.resolve" } })).toBe(1);
    await reopenDelivery(qc, d.id);
    expect((await listDeliveries())[0].state).toBe("NO_MIS");
  });
});
