import Link from "next/link";
import { notFound } from "next/navigation";
import { PrintButton } from "@/components/PrintButton";
import { Empty, PageHeader } from "@/components/ui";
import { requirePagePermission } from "@/lib/auth";
import { db } from "@/lib/db";
import { appOrigin, qrSvg } from "@/lib/qr";

export const metadata = { title: "QR labels" };

/** One QR label per module / frame / component. Scanning it on a phone opens
 *  that unit's page (after sign-in) to record an inspection, add photos or
 *  raise an NCR. */
export default async function LabelsPage({ params }: { params: Promise<{ id: string }> }) {
  await requirePagePermission("records.view");
  const { id } = await params;
  const project = await db.project.findUnique({ where: { id }, include: { units: { orderBy: [{ type: "asc" }, { ref: "asc" }] } } });
  if (!project) notFound();
  const origin = await appOrigin();
  const labels = await Promise.all(project.units.map(async (u) => ({ ...u, svg: await qrSvg(`${origin}/u/${u.id}`) })));

  return (
    <div>
      <div className="print:hidden">
        <PageHeader
          title={`QR labels — ${project.code}`}
          subtitle="Print on A4 (or label sheets), cut out and stick one on each module / frame. Scanning a label with a phone camera opens that unit in the app to record an inspection, add photos or raise an NCR. Anyone scanning still has to sign in."
          actions={<><Link className="btn-ghost" href={`/projects/${id}`}>Back to project</Link><PrintButton label="Print labels" /></>}
        />
      </div>
      {labels.length === 0 ? (
        <Empty title="No modules or frames on this project yet">Add them on the project page first.</Empty>
      ) : (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 print:grid-cols-3 print:gap-2">
          {labels.map((u) => (
            <div key={u.id} className="break-inside-avoid rounded-lg border border-ink-600 bg-white p-3 text-center text-black">
              <div className="mx-auto w-36 [&_svg]:h-auto [&_svg]:w-full" dangerouslySetInnerHTML={{ __html: u.svg }} />
              <div className="mt-1 text-lg font-bold leading-tight">{u.ref}</div>
              <div className="text-xs">{project.code} · {u.type.toLowerCase()}</div>
              {u.description && <div className="truncate text-[10px]">{u.description}</div>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
