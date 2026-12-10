import { Camera, ClipboardCheck, TriangleAlert } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Badge, Card, fmtDate } from "@/components/ui";
import { requirePagePermission } from "@/lib/auth";
import { db } from "@/lib/db";
import { INSPECTION_TYPE_LABELS } from "@/lib/domain/constants";

export const metadata = { title: "Module / frame" };

/** Landing page for a scanned QR label: big buttons for the three things
 *  people do on the shop floor, plus the unit's recent history. */
export default async function UnitScanPage({ params }: { params: Promise<{ id: string }> }) {
  const actor = await requirePagePermission("records.view");
  const { id } = await params;
  const u = await db.unit.findUnique({
    where: { id },
    include: {
      project: { select: { id: true, code: true, name: true } },
      inspections: { where: { status: { not: "CANCELLED" } }, orderBy: [{ inspectedAt: { sort: "desc", nulls: "last" } }, { createdAt: "desc" }], take: 8, select: { id: true, code: true, type: true, result: true, inspectedAt: true, createdAt: true } },
      ncrs: { where: { status: { notIn: ["CLOSED", "CANCELLED"] } }, orderBy: { raisedAt: "desc" }, select: { id: true, code: true, description: true, raisedAt: true } },
      _count: { select: { photos: { where: { deletedAt: null } } } },
    },
  });
  if (!u) notFound();
  const q = `projectId=${u.project.id}&unitId=${u.id}`;
  const canInspect = actor.permissions.has("inspection.write") || actor.permissions.has("fabrication.write");
  const tone = (r: string) => (r === "PASS" ? "ok" : r === "FAIL" ? "bad" : r === "HOLD" ? "warn" : "neutral");

  return (
    <div className="mx-auto max-w-xl space-y-4">
      <div>
        <div className="text-xs text-ink-300"><Link className="link" href={`/projects/${u.project.id}`}>{u.project.code}</Link> · {u.project.name}</div>
        <h1 className="text-2xl font-bold text-ink-100">{u.ref}</h1>
        <div className="text-sm text-ink-300">{u.type.toLowerCase()}{u.stage ? ` · stage: ${u.stage}` : ""}{u.drawingRef ? ` · drawing ${u.drawingRef}${u.revision ? ` rev ${u.revision}` : ""}` : ""}</div>
        {u.description && <p className="mt-1 text-sm text-ink-100">{u.description}</p>}
      </div>

      <div className="grid gap-2">
        {canInspect && <Link className="btn-primary justify-center py-3 text-base" href={`/inspections/new?${q}`}><ClipboardCheck className="h-5 w-5" />Record inspection</Link>}
        {actor.permissions.has("photo.upload") && <Link className="btn-secondary justify-center py-3 text-base" href={`/photos?upload=1&${q}`}><Camera className="h-5 w-5" />Add photos</Link>}
        {actor.permissions.has("ncr.raise") && <Link className="btn-secondary justify-center py-3 text-base" href={`/ncr/new?${q}`}><TriangleAlert className="h-5 w-5" />Raise NCR</Link>}
      </div>

      {u.ncrs.length > 0 && (
        <Card title={`Open NCRs (${u.ncrs.length})`}>
          <ul className="space-y-1.5 text-sm">
            {u.ncrs.map((n) => <li key={n.id}><Link className="link font-semibold" href={`/ncr/${n.id}`}>{n.code}</Link> · {fmtDate(n.raisedAt)}<div className="text-xs text-ink-300">{n.description.slice(0, 120)}</div></li>)}
          </ul>
        </Card>
      )}

      <Card title="Recent inspections">
        {u.inspections.length === 0 ? <p className="text-sm text-ink-300">None recorded for this unit yet.</p> : (
          <ul className="space-y-1.5 text-sm">
            {u.inspections.map((i) => (
              <li key={i.id} className="flex items-center justify-between gap-2">
                <span><Link className="link" href={`/inspections/${i.id}`}>{i.code}</Link> · {INSPECTION_TYPE_LABELS[i.type] ?? i.type} · {fmtDate(i.inspectedAt ?? i.createdAt)}</span>
                <Badge tone={tone(i.result)} label={i.result.toLowerCase()} />
              </li>
            ))}
          </ul>
        )}
      </Card>
      <p className="text-xs text-ink-300">{u._count.photos} photo(s) on record · <Link className="link" href={`/photos?unitId=${u.id}&projectId=${u.project.id}`}>view</Link></p>
    </div>
  );
}
