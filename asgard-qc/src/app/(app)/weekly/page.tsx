import Link from "next/link";
import { PrintButton } from "@/components/PrintButton";
import { Card, Empty, fmtDate, PageHeader, pct, Stat } from "@/components/ui";
import { requirePagePermission } from "@/lib/auth";
import { weeklyReview } from "@/lib/services/weekly-review";
import { packChase } from "@/lib/services/quality-packs";
import { describeGaps, signoffChecks, summariseSignoffs } from "@/lib/services/signoff";

export const metadata = { title: "Thursday Quality Review" };

const clip = (s: string, n = 110) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

export default async function WeeklyReviewPage() {
  await requirePagePermission("records.view");
  const [r, chase, signoffs] = await Promise.all([weeklyReview(), packChase(), signoffChecks()]);
  const so = summariseSignoffs(signoffs);
  const signoffOpen = signoffs.filter((c) => c.status === "gaps" && c.reviewOutcome !== "false_alarm");
  const packsOut = chase.filter((c) => c.status === "out");
  const outByProject = [...packsOut.reduce((m, c) => m.set(c.project.code, { ...c.project, n: (m.get(c.project.code)?.n ?? 0) + 1 }), new Map<string, { id: string; code: string; name: string; n: number }>()).values()].sort((a, b) => b.n - a.n);

  return (
    <div className="space-y-5">
      <PageHeader
        title="Thursday Quality Review"
        subtitle={<>The last 7 days ({fmtDate(r.from)} – {fmtDate(r.now)}) and everything still open, from the records in this app. Print it or put it on the screen at the Thursday meeting.</>}
        actions={<PrintButton />}
      />

      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="New NCRs (7 days)" value={r.newNcrs.length} href="/ncr" />
        <Stat label="NCRs closed (7 days)" value={r.closedNcrs} tone={r.closedNcrs ? "ok" : undefined} />
        <Stat label="Open NCRs" value={r.openNcrs} sub={r.noTarget ? `${r.noTarget} with no target date` : undefined} tone={r.noTarget ? "warn" : undefined} href="/ncr?status=OPEN_ALL" />
        <Stat label="Overdue NCRs" value={r.overdueNcrs.length} tone={r.overdueNcrs.length ? "bad" : "ok"} href="/ncr?overdue=1" />
        <Stat label="Overdue corrective actions" value={r.overdueActions.length} tone={r.overdueActions.length ? "bad" : "ok"} />
        <Stat label="Meeting notes to review" value={r.notesToReview} tone={r.notesToReview ? "warn" : "ok"} href="/ncr/meetings" />
        <Stat label="Deliveries with no MIS (>2 days)" value={r.noMis.length} tone={r.noMis.length ? "warn" : "ok"} href="/deliveries" />
        <Stat label="Certificates outstanding" value={r.certs.length} tone={r.certs.length ? "warn" : "ok"} href="/certificates" />
        <Stat label="Quality packs not back" value={packsOut.length} tone={packsOut.length ? "warn" : "ok"} href="/quality-packs?chase=1" />
        <Stat label="Sign-off gaps" value={signoffOpen.length} tone={signoffOpen.length ? "warn" : "ok"} href="/quality-packs?signoff=1" sub={so.checked ? `${so.toReview} to look at · ${so.confirmed} confirmed` : undefined} />
      </div>

      <Card title="Inspections in the last 7 days">
        {r.inspections.decided === 0 ? (
          <p className="text-sm text-ink-300">No inspections with a result were recorded in the app in the last 7 days.</p>
        ) : (
          <p className="text-sm text-ink-100">
            {r.inspections.pass} passed, {r.inspections.fail} failed, {r.inspections.hold} on hold — first-time pass rate <strong>{pct(r.inspections.passRate)}</strong> of {r.inspections.decided} with a result.
          </p>
        )}
      </Card>

      <Card title="Open NCRs by department" pad={false}>
        {r.byDept.length === 0 ? (
          <div className="p-4"><Empty title="No open NCRs" /></div>
        ) : (
          <table className="w-full text-sm">
            <thead className="text-left text-xs text-ink-300">
              <tr><th className="px-4 py-2">Department</th><th className="px-4 py-2 text-right">Open</th><th className="px-4 py-2 text-right">Overdue</th><th className="px-4 py-2 text-right">Oldest (days)</th></tr>
            </thead>
            <tbody>
              {r.byDept.map((d) => (
                <tr key={d.department} className="border-t border-ink-700">
                  <td className="px-4 py-2">{d.department}</td>
                  <td className="px-4 py-2 text-right">{d.open}</td>
                  <td className={`px-4 py-2 text-right ${d.overdue ? "font-semibold text-red-400" : ""}`}>{d.overdue}</td>
                  <td className="px-4 py-2 text-right">{d.oldestDays}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>

      <Card title={`Overdue NCRs (${r.overdueNcrs.length})`}>
        {r.overdueNcrs.length === 0 ? <p className="text-sm text-ink-300">None past their target date.</p> : (
          <ul className="space-y-1.5 text-sm">
            {r.overdueNcrs.map((n) => (
              <li key={n.id}>
                <Link className="link font-semibold" href={`/ncr/${n.id}`}>{n.code}</Link> · {n.project.code} · {n.department ?? "no department"} · {n.ownerName ?? "no owner"} · target {fmtDate(n.targetDate)} · <span className="text-red-400">{n.daysOverdue} days overdue</span>
                <div className="text-xs text-ink-300">{clip(n.description)}</div>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card title={`Overdue corrective actions (${r.overdueActions.length})`}>
        {r.overdueActions.length === 0 ? <p className="text-sm text-ink-300">None past their due date.</p> : (
          <ul className="space-y-1.5 text-sm">
            {r.overdueActions.map((a) => (
              <li key={a.id}>
                {a.ncr ? <Link className="link font-semibold" href={`/ncr/${a.ncr.id}`}>{a.ncr.code}</Link> : <span className="font-semibold">{a.code}</span>} · {a.ownerName ?? "no owner"} · due {fmtDate(a.dueDate)} · <span className="text-red-400">{a.daysOverdue} days overdue</span>
                <div className="text-xs text-ink-300">{clip(a.description)}</div>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card title={`New NCRs this week (${r.newNcrs.length})`}>
        {r.newNcrs.length === 0 ? <p className="text-sm text-ink-300">No NCRs raised in the last 7 days.</p> : (
          <ul className="space-y-1.5 text-sm">
            {r.newNcrs.map((n) => (
              <li key={n.id}>
                <Link className="link font-semibold" href={`/ncr/${n.id}`}>{n.code}</Link> · {n.project.code} · {n.department ?? "no department"} · raised {fmtDate(n.raisedAt)}
                <div className="text-xs text-ink-300">{clip(n.description)}</div>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card title={`Deliveries with no MIS found (${r.noMis.length})`} actions={<Link className="link text-sm print:hidden" href="/deliveries">Open list</Link>}>
        {r.noMis.length === 0 ? <p className="text-sm text-ink-300">Every delivery older than 2 days has an MIS or a recorded decision.</p> : (
          <ul className="space-y-1 text-sm">
            {r.noMis.slice(0, 15).map((d) => (
              <li key={d.id}>{d.poRef ? `PO ${d.poRef}` : d.fileName} · {d.supplier ?? "—"} · {d.project?.code ?? d.projectCode ?? "—"} · docket {fmtDate(d.docketDate)} · {d.daysSince} days</li>
            ))}
            {r.noMis.length > 15 && <li className="text-ink-300">… and {r.noMis.length - 15} more</li>}
          </ul>
        )}
      </Card>

      <Card title={`Certificates outstanding (${r.certs.length})`} actions={<Link className="link text-sm print:hidden" href="/certificates">Open list</Link>}>
        {r.certs.length === 0 ? <p className="text-sm text-ink-300">No material records are waiting for a certificate.</p> : (
          <ul className="space-y-1 text-sm">
            {r.certs.slice(0, 15).map((m) => (
              <li key={m.id}>{m.code} · {m.description.slice(0, 60)} · {m.supplier ?? "supplier not recorded"} · {m.daysWaiting} days</li>
            ))}
            {r.certs.length > 15 && <li className="text-ink-300">… and {r.certs.length - 15} more</li>}
          </ul>
        )}
      </Card>

      <Card title={`Quality packs not back yet (${packsOut.length})`} actions={<Link className="link text-sm print:hidden" href="/quality-packs?chase=1">Open chase list</Link>}>
        {outByProject.length === 0 ? <p className="text-sm text-ink-300">Every issued pack has a returned pack for the same unit, or is a reference file.</p> : (
          <>
            <ul className="space-y-1 text-sm">
              {outByProject.map((p) => (
                <li key={p.code}><Link className="link print:no-underline" href={`/quality-packs?chase=1&projectId=${p.id}`}>{p.code}</Link> · {p.name} · <span className="font-semibold">{p.n}</span> not back</li>
              ))}
            </ul>
            <p className="mt-2 text-xs text-ink-400">Issued packs with no returned pack for the same unit, matched by name; weld maps, templates and images are left out.</p>
          </>
        )}
      </Card>

      <Card title={`Sign-off gaps in returned packs (${signoffOpen.length})`} actions={<Link className="link text-sm print:hidden" href="/quality-packs?signoff=1">Open sign-off check</Link>}>
        {so.checked === 0 ? <p className="text-sm text-ink-300">The sign-off check has not run yet.</p> : signoffOpen.length === 0 ? <p className="text-sm text-ink-300">Every checked returned pack file has its Final QC Release signatures and dates ({so.checked} files).</p> : (
          <>
            <ul className="space-y-1 text-sm">
              {signoffOpen.slice(0, 20).map((c) => (
                <li key={c.id}>
                  <span className="text-ink-300">{c.project.code}</span> · {c.pack ? <Link className="link print:no-underline" href={`/quality-packs?packId=${c.pack.id}&file=${c.file.id}&page=${c.gaps[0]?.page ?? 1}#viewer`}>{c.file.fileName}</Link> : c.file.fileName} · <span className="text-warn-400">{describeGaps(c.gaps)}</span>{c.reviewOutcome === "confirmed" ? <span className="font-semibold"> — confirmed missing</span> : <span className="text-ink-400"> — to look at</span>}
                </li>
              ))}
              {signoffOpen.length > 20 && <li className="text-ink-300">… and {signoffOpen.length - 20} more</li>}
            </ul>
            <p className="mt-2 text-xs text-ink-400">Final QC Release signature or Date boxes that look empty or unclear on the scan. A pointer for a person to check, not a decision.</p>
          </>
        )}
      </Card>
    </div>
  );
}
