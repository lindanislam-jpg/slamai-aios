import Link from "next/link";
import { PrintButton } from "@/components/PrintButton";
import { Badge, Card, Empty, fmtDate, PageHeader } from "@/components/ui";
import { requirePagePermission } from "@/lib/auth";
import { outstandingCertificates } from "@/lib/services/weekly-review";

export const metadata = { title: "Certificates Outstanding" };

export default async function CertificatesPage() {
  await requirePagePermission("records.view");
  const rows = await outstandingCertificates();
  const bySupplier = new Map<string, typeof rows>();
  for (const m of rows) {
    const k = m.supplier?.trim() || "Supplier not recorded";
    bySupplier.set(k, [...(bySupplier.get(k) ?? []), m]);
  }
  const groups = [...bySupplier.entries()].sort((a, b) => b[1].length - a[1].length);

  return (
    <div>
      <PageHeader
        title="Certificates Outstanding"
        subtitle="Material records with no certificate yet (or a rejected one), grouped by the supplier to chase. Days waiting count from when the material was recorded. When a certificate arrives, upload it on the material record and it leaves this list."
        actions={<PrintButton />}
      />
      {rows.length === 0 ? (
        <Empty title="No certificates outstanding">Every material record has a certificate uploaded.</Empty>
      ) : (
        <div className="space-y-3">
          {groups.map(([supplier, list]) => (
            <Card key={supplier} title={`${supplier} — ${list.length} owed`} pad={false}>
              <table className="w-full text-sm">
                <thead className="text-left text-xs text-ink-300">
                  <tr><th className="px-4 py-2">Material</th><th className="px-4 py-2">Project</th><th className="px-4 py-2">PO</th><th className="px-4 py-2">Heat / batch</th><th className="px-4 py-2">Recorded</th><th className="px-4 py-2 text-right">Days waiting</th><th className="px-4 py-2">Status</th></tr>
                </thead>
                <tbody>
                  {list.map((m) => (
                    <tr key={m.id} className="border-t border-ink-700">
                      <td className="px-4 py-2"><Link className="link" href={`/materials/${m.id}`}>{m.code}</Link> <span className="text-ink-300">{m.description.slice(0, 70)}{m.grade ? ` · ${m.grade}` : ""}</span></td>
                      <td className="px-4 py-2">{m.project ? <Link className="link" href={`/projects/${m.project.id}`}>{m.project.code}</Link> : "—"}</td>
                      <td className="px-4 py-2">{m.poRef ?? "—"}</td>
                      <td className="px-4 py-2">{m.heatNumber ?? "—"}</td>
                      <td className="px-4 py-2">{fmtDate(m.createdAt)}</td>
                      <td className={`px-4 py-2 text-right ${m.daysWaiting > 14 ? "font-semibold text-red-400" : ""}`}>{m.daysWaiting}</td>
                      <td className="px-4 py-2"><Badge tone={m.certStatus === "REJECTED" ? "bad" : "warn"} label={m.certStatus === "REJECTED" ? "Rejected" : "Missing"} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
