import { db } from "@/lib/db";
import { listDeliveries } from "@/lib/services/deliveries";

const DAY = 86_400_000;
const OPEN_NCR = { notIn: ["CLOSED", "CANCELLED"] as ("CLOSED" | "CANCELLED")[] };
const OPEN_ACTION = { in: ["OPEN", "IN_PROGRESS"] as ("OPEN" | "IN_PROGRESS")[] };

/** Materials whose certificate is still owed (missing or rejected), oldest first. */
export async function outstandingCertificates(now = new Date()) {
  const rows = await db.material.findMany({
    where: { certStatus: { in: ["MISSING", "REJECTED"] }, isDemo: false },
    orderBy: { createdAt: "asc" },
    take: 1000,
    select: { id: true, code: true, description: true, grade: true, supplier: true, poRef: true, heatNumber: true, certStatus: true, createdAt: true, project: { select: { id: true, code: true } } },
  });
  return rows.map((m) => ({ ...m, daysWaiting: Math.floor((now.getTime() - m.createdAt.getTime()) / DAY) }));
}

/** Everything the Thursday quality meeting goes through, from records already
 *  in the app (nothing is calculated from outside data). */
export async function weeklyReview(now = new Date()) {
  const from = new Date(now.getTime() - 7 * DAY);
  const real = { isDemo: false };
  const [openNcrs, newNcrs, closedNcrs, overdueActions, notes, inspections, certs, deliveries] = await Promise.all([
    db.ncr.findMany({
      where: { ...real, status: OPEN_NCR },
      orderBy: { raisedAt: "asc" },
      select: { id: true, code: true, department: true, ownerName: true, targetDate: true, raisedAt: true, status: true, description: true, project: { select: { id: true, code: true } } },
    }),
    db.ncr.findMany({ where: { ...real, raisedAt: { gte: from } }, orderBy: { raisedAt: "desc" }, select: { id: true, code: true, department: true, description: true, raisedAt: true, status: true, project: { select: { id: true, code: true } } } }),
    db.ncr.count({ where: { ...real, closedAt: { gte: from } } }),
    db.correctiveAction.findMany({
      where: { ...real, status: OPEN_ACTION, dueDate: { lt: now } },
      orderBy: { dueDate: "asc" },
      select: { id: true, code: true, description: true, ownerName: true, dueDate: true, ncr: { select: { id: true, code: true } } },
    }),
    db.ncCandidate.count({ where: { status: "OPEN" } }),
    db.inspection.groupBy({ by: ["result"], where: { ...real, inspectedAt: { gte: from, lte: now }, status: { not: "CANCELLED" } }, _count: { _all: true } }),
    outstandingCertificates(now),
    listDeliveries(now),
  ]);

  const overdueNcrs = openNcrs.filter((n) => n.targetDate && n.targetDate < now).map((n) => ({ ...n, daysOverdue: Math.floor((now.getTime() - n.targetDate!.getTime()) / DAY) }));
  const noTarget = openNcrs.filter((n) => !n.targetDate).length;

  const byDept = new Map<string, { department: string; open: number; overdue: number; oldestDays: number }>();
  for (const n of openNcrs) {
    const k = n.department?.trim() || "Not assigned";
    const r = byDept.get(k) ?? { department: k, open: 0, overdue: 0, oldestDays: 0 };
    r.open++;
    if (n.targetDate && n.targetDate < now) r.overdue++;
    r.oldestDays = Math.max(r.oldestDays, Math.floor((now.getTime() - n.raisedAt.getTime()) / DAY));
    byDept.set(k, r);
  }

  const count = (r: string) => inspections.find((i) => i.result === r)?._count._all ?? 0;
  const pass = count("PASS");
  const fail = count("FAIL");
  const hold = count("HOLD");
  const decided = pass + fail + hold;

  const noMis = deliveries.filter((d) => d.state === "NO_MIS" && (d.daysSince ?? 0) > 2);

  return {
    from,
    now,
    openNcrs: openNcrs.length,
    newNcrs,
    closedNcrs,
    overdueNcrs,
    noTarget,
    byDept: [...byDept.values()].sort((a, b) => b.overdue - a.overdue || b.open - a.open),
    overdueActions: overdueActions.map((a) => ({ ...a, daysOverdue: Math.floor((now.getTime() - a.dueDate!.getTime()) / DAY) })),
    notesToReview: notes,
    inspections: { pass, fail, hold, decided, passRate: decided ? pass / decided : null },
    certs,
    noMis,
  };
}
