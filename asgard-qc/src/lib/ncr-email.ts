import "server-only";
import { db } from "./db";

/**
 * Emails each new NCR to the quality team, whichever way it was created
 * (raised by a person, raised automatically from a failed inspection, or
 * imported). Configured only by server environment variables, so no names or
 * addresses live in the code:
 *   NCR_EMAIL_TO     comma-separated To addresses
 *   NCR_EMAIL_CC     comma-separated CC addresses (optional)
 *   NCR_EMAIL_SINCE  ISO date/time; only NCRs created from then are emailed,
 *                    so switching it on never mails the existing backlog
 * plus Microsoft 365 email itself (see email.ts). Each NCR is claimed before
 * sending, so two runs at once never mail it twice; if Microsoft 365 does not
 * accept the message the claim is released and the next run tries again. The
 * outcome is written to the audit trail, and "accepted" is never reported as
 * "delivered".
 */

const list = (v: string | undefined) => (v ?? "").split(",").map((s) => s.trim()).filter(Boolean);

export function ncrEmailConfig() {
  const to = list(process.env.NCR_EMAIL_TO);
  const cc = list(process.env.NCR_EMAIL_CC);
  const sinceRaw = process.env.NCR_EMAIL_SINCE?.trim();
  const since = sinceRaw ? new Date(sinceRaw) : null;
  return { to, cc, since: since && !Number.isNaN(since.getTime()) ? since : null };
}

let lastRun = 0;

/** For page loads: at most every 5 minutes per server instance. */
export async function maybeEmailNewNcrs() {
  if (Date.now() - lastRun < 5 * 60_000) return null;
  lastRun = Date.now();
  return emailNewNcrs();
}

export async function emailNewNcrs(limit = 20) {
  const cfg = ncrEmailConfig();
  if (!cfg.to.length || !cfg.since) return { sent: 0, skipped: "NCR email not configured" };
  const { emailStatus, sendMail } = await import("./email");
  if (!emailStatus().configured) return { sent: 0, skipped: "Microsoft 365 email not configured" };

  const due = await db.ncr.findMany({
    where: { emailNotifiedAt: null, createdAt: { gte: cfg.since } },
    orderBy: { createdAt: "asc" },
    take: limit,
    include: { project: { select: { code: true, name: true } }, inspection: { select: { code: true } } },
  });
  const base = process.env.APP_URL?.trim() || (process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}` : "");
  let sent = 0;
  for (const n of due) {
    const claimed = await db.ncr.updateMany({ where: { id: n.id, emailNotifiedAt: null }, data: { emailNotifiedAt: new Date() } });
    if (claimed.count !== 1) continue;
    const paper = n.relatedCodes.find((c) => /^NCR-\d{1,3}$/i.test(c));
    const subject = `New NCR ${n.code}${paper ? ` (${paper})` : ""} – ${n.project.code} – ${n.defectCategory}`;
    const text = [
      `A new non-conformance report has been recorded in the Asgard QC app.`,
      ``,
      `NCR: ${n.code}${paper ? ` (paper ${paper})` : ""}`,
      `Project: ${n.project.code} ${n.project.name}`,
      `Category: ${n.defectCategory}`,
      `Priority: ${n.priority}`,
      `Status: ${n.status}`,
      `Raised: ${n.raisedAt.toISOString().slice(0, 10)} by ${n.raisedByName}`,
      n.inspection ? `From inspection: ${n.inspection.code}` : null,
      n.componentRef ? `Component: ${n.componentRef}` : null,
      ``,
      n.description.slice(0, 2000),
      ``,
      base ? `Open it: ${base}/ncr/${n.id}` : null,
      ``,
      `Automatic notice from the Asgard QC app. It records the NCR only; it approves, closes or dispositions nothing.`,
    ].filter((l) => l !== null).join("\n");
    const r = await sendMail(cfg.to, subject, text, cfg.cc);
    if (!r.accepted) await db.ncr.update({ where: { id: n.id }, data: { emailNotifiedAt: null } });
    else sent++;
    await db.auditEvent.create({
      data: { actorName: "system", action: "ncr.email", entityType: "Ncr", entityId: n.id, summary: `${n.code} email to ${cfg.to.length} + cc ${cfg.cc.length}: ${r.outcome}` },
    });
  }
  return { sent, due: due.length };
}

/** A test message to the NCR recipients, so the set-up can be checked before a real NCR. */
export async function sendNcrTestEmail(actorName: string) {
  const cfg = ncrEmailConfig();
  if (!cfg.to.length) return { accepted: false, outcome: "NCR_EMAIL_TO not set — nothing sent" };
  const { sendMail } = await import("./email");
  const r = await sendMail(cfg.to, "Asgard QC – test email (NCR notifications)", [
    "This is a test from the Asgard QC app.",
    "",
    "If you received it, new NCRs will be emailed to these addresses automatically.",
    `To: ${cfg.to.join(", ")}`,
    cfg.cc.length ? `CC: ${cfg.cc.join(", ")}` : null,
    `Sent at the request of ${actorName}.`,
  ].filter((l) => l !== null).join("\n"), cfg.cc);
  await db.auditEvent.create({ data: { actorName, action: "ncr.email_test", entityType: "Setting", entityId: "ncrEmail", summary: `Test NCR email: ${r.outcome}` } });
  return r;
}

/** Monday's open-NCR list for the NCR recipients: oldest first, so nothing
 *  quietly ages. Sent with the weekly summary; only when NCR email is set up. */
export async function emailOpenNcrSummary(now: Date, weekTo: string) {
  const cfg = ncrEmailConfig();
  if (!cfg.to.length) return "NCR email not configured";
  const { emailStatus, sendMail } = await import("./email");
  if (!emailStatus().configured) return "Microsoft 365 email not configured";
  const open = await db.ncr.findMany({
    where: { status: { notIn: ["CLOSED", "CANCELLED"] } },
    orderBy: { raisedAt: "asc" },
    select: { code: true, relatedCodes: true, status: true, priority: true, defectCategory: true, raisedAt: true, targetDate: true, project: { select: { code: true } } },
  });
  const days = (d: Date) => Math.floor((now.getTime() - d.getTime()) / 86_400_000);
  const overdue = open.filter((n) => n.targetDate && n.targetDate < now);
  const byProject = new Map<string, number>();
  for (const n of open) byProject.set(n.project.code, (byProject.get(n.project.code) ?? 0) + 1);
  const base = process.env.APP_URL?.trim() || (process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}` : "");
  const text = [
    `Open NCRs — week to ${weekTo}`,
    ``,
    `${open.length} open, ${overdue.length} past their target date.`,
    `By project: ${[...byProject].sort((a, b) => b[1] - a[1]).map(([p, c]) => `${p} ${c}`).join(", ") || "none"}`,
    ``,
    `Oldest first:`,
    ...open.slice(0, 40).map((n) => {
      const paper = n.relatedCodes.find((c) => /^NCR-\d{1,3}$/i.test(c));
      return `- ${n.code}${paper ? ` (${paper})` : ""} · ${n.project.code} · ${n.defectCategory} · ${n.priority} · ${n.status.replace(/_/g, " ").toLowerCase()} · open ${days(n.raisedAt)} days${n.targetDate && n.targetDate < now ? " · OVERDUE" : ""}`;
    }),
    open.length > 40 ? `…and ${open.length - 40} more.` : null,
    ``,
    base ? `All open NCRs: ${base}/ncr` : null,
    ``,
    `Automatic weekly list from the Asgard QC app. It approves, closes or dispositions nothing.`,
  ].filter((l) => l !== null).join("\n");
  const r = await sendMail(cfg.to, `Asgard QC – open NCRs (${open.length}) – week to ${weekTo}`, text, cfg.cc);
  await db.auditEvent.create({ data: { actorName: "system", action: "ncr.weekly_email", entityType: "Report", entityId: weekTo, summary: `Open NCR list (${open.length}): ${r.outcome}` } });
  return r.outcome;
}

/** Wednesday 09:00 (the day before the Thursday quality meeting): overdue NCRs
 *  and corrective actions, grouped by who owns them, to the NCR recipients.
 *  Sent once per date (re-runs are skipped); only when NCR email is set up;
 *  nothing is sent when nothing is overdue. */
export async function emailOverdueReminder(now: Date, date: string) {
  const cfg = ncrEmailConfig();
  if (!cfg.to.length) return "NCR email not configured";
  const { emailStatus, sendMail } = await import("./email");
  if (!emailStatus().configured) return "Microsoft 365 email not configured";
  if (await db.auditEvent.findFirst({ where: { action: "ncr.overdue_email", entityId: date }, select: { id: true } })) return "already sent for this date";
  const [ncrs, actions] = await Promise.all([
    db.ncr.findMany({
      where: { isDemo: false, status: { notIn: ["CLOSED", "CANCELLED"] }, targetDate: { lt: now } },
      orderBy: { targetDate: "asc" },
      select: { id: true, code: true, relatedCodes: true, ownerName: true, department: true, targetDate: true, description: true, project: { select: { code: true } } },
    }),
    db.correctiveAction.findMany({
      where: { isDemo: false, status: { in: ["OPEN", "IN_PROGRESS"] }, dueDate: { lt: now } },
      orderBy: { dueDate: "asc" },
      select: { code: true, ownerName: true, dueDate: true, description: true, ncr: { select: { code: true } } },
    }),
  ]);
  if (!ncrs.length && !actions.length) {
    await db.auditEvent.create({ data: { actorName: "system", action: "ncr.overdue_email", entityType: "Report", entityId: date, summary: "Nothing overdue — no reminder sent" } });
    return "nothing overdue";
  }
  const days = (d: Date) => Math.floor((now.getTime() - d.getTime()) / 86_400_000);
  const who = (owner: string | null, dept?: string | null) => owner?.trim() || (dept?.trim() ? `${dept} (no owner named)` : "No owner named");
  const groups = new Map<string, string[]>();
  for (const n of ncrs) {
    const paper = n.relatedCodes.find((c) => /^NCR-\d{1,3}$/i.test(c));
    const k = who(n.ownerName, n.department);
    groups.set(k, [...(groups.get(k) ?? []), `- NCR ${n.code}${paper ? ` (${paper})` : ""} · ${n.project.code} · target ${n.targetDate!.toISOString().slice(0, 10)} · ${days(n.targetDate!)} days overdue — ${n.description.slice(0, 100)}`]);
  }
  for (const a of actions) {
    const k = who(a.ownerName);
    groups.set(k, [...(groups.get(k) ?? []), `- Action ${a.code}${a.ncr ? ` on ${a.ncr.code}` : ""} · due ${a.dueDate!.toISOString().slice(0, 10)} · ${days(a.dueDate!)} days overdue — ${a.description.slice(0, 100)}`]);
  }
  const base = process.env.APP_URL?.trim() || (process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}` : "");
  const text = [
    `Overdue before Thursday's quality meeting: ${ncrs.length} NCR(s) past their target date, ${actions.length} corrective action(s) past their due date.`,
    ``,
    ...[...groups].sort((a, b) => b[1].length - a[1].length).flatMap(([k, lines]) => [`${k}:`, ...lines, ``]),
    base ? `Thursday Quality Review: ${base}/weekly` : null,
    ``,
    `Automatic reminder from the Asgard QC app. It approves, closes or dispositions nothing.`,
  ].filter((l) => l !== null).join("\n");
  const r = await sendMail(cfg.to, `Asgard QC – overdue NCRs (${ncrs.length}) and actions (${actions.length})`, text, cfg.cc);
  await db.auditEvent.create({ data: { actorName: "system", action: "ncr.overdue_email", entityType: "Report", entityId: date, summary: `Overdue reminder (${ncrs.length} NCRs, ${actions.length} actions): ${r.outcome}` } });
  return r.outcome;
}
