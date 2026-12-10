import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { outstandingCertificates, weeklyReview } from "@/lib/services/weekly-review";
import { resetDb } from "./helpers";

const NOW = new Date("2026-12-10T12:00:00Z");
const ago = (d: number) => new Date(NOW.getTime() - d * 86_400_000);

describe("Thursday Quality Review", () => {
  beforeEach(resetDb);

  it("counts new, closed, open and overdue NCRs by department, overdue actions, pass rate and owed certificates — real records only", async () => {
    const p = await db.project.create({ data: { code: "AMM900", name: "Test", status: "ACTIVE" } as never });
    const ncr = (code: string, extra: object) => db.ncr.create({ data: { code, projectId: p.id, description: `${code} defect`, defectCategory: "Other / requires review", ...extra } as never });
    const n1 = await ncr("NCR-1", { raisedAt: ago(3), department: "Welding", targetDate: ago(1) });
    await ncr("NCR-2", { raisedAt: ago(30), department: "Welding" });
    await ncr("NCR-3", { raisedAt: ago(20), status: "CLOSED", closedAt: ago(2), department: "Fabrication" });
    await ncr("NCR-4", { raisedAt: ago(2), department: "Welding", isDemo: true });
    await db.correctiveAction.create({ data: { code: "CA-1", ncrId: n1.id, description: "Retrain", dueDate: ago(4), status: "OPEN" } as never });
    await db.correctiveAction.create({ data: { code: "CA-2", ncrId: n1.id, description: "Done", dueDate: ago(4), status: "COMPLETED" } as never });
    for (const [i, result] of (["PASS", "PASS", "PASS", "FAIL"] as const).entries()) await db.inspection.create({ data: { code: `I-${i}`, projectId: p.id, type: "FABRICATION", result, status: "SUBMITTED", inspectedAt: ago(1) } as never });
    await db.inspection.create({ data: { code: "I-old", projectId: p.id, type: "FABRICATION", result: "FAIL", status: "SUBMITTED", inspectedAt: ago(20) } as never });
    await db.material.create({ data: { code: "M-1", description: "Epoxy", supplier: "Acme", certStatus: "MISSING", createdAt: ago(56) } as never });
    await db.material.create({ data: { code: "M-2", description: "Plate", supplier: "Acme", certStatus: "VERIFIED" } as never });

    const r = await weeklyReview(NOW);
    expect(r.newNcrs.map((n) => n.code)).toEqual(["NCR-1"]);
    expect(r.closedNcrs).toBe(1);
    expect(r.openNcrs).toBe(2);
    expect(r.noTarget).toBe(1);
    expect(r.overdueNcrs.map((n) => [n.code, n.daysOverdue])).toEqual([["NCR-1", 1]]);
    expect(r.byDept).toEqual([{ department: "Welding", open: 2, overdue: 1, oldestDays: 30 }]);
    expect(r.overdueActions.map((a) => a.code)).toEqual(["CA-1"]);
    expect(r.inspections).toMatchObject({ pass: 3, fail: 1, decided: 4, passRate: 0.75 });
    const certs = await outstandingCertificates(NOW);
    expect(certs.map((c) => [c.code, c.daysWaiting])).toEqual([["M-1", 56]]);
  });
});
