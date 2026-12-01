import { NextResponse } from "next/server";
import { requireApiActor } from "@/lib/auth";
import { db } from "@/lib/db";
import { AppError, publicMessage } from "@/lib/errors";
import { carDocx } from "@/lib/reports/car-docx";

export const runtime = "nodejs";

/** The NCR as a Corrective Action Report (QF 5.02) Word document. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const actor = await requireApiActor("records.view");
    const { id } = await params;
    const { buffer, filename } = await carDocx(id);
    const ncr = await db.ncr.findUnique({ where: { id }, select: { code: true } });
    await db.auditEvent.create({ data: { actorName: actor.name, actorId: actor.id, action: "ncr.car_report", entityType: "Ncr", entityId: id, summary: `${ncr?.code} Corrective Action Report downloaded` } }).catch(() => undefined);
    return new NextResponse(new Uint8Array(buffer), {
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "Content-Disposition": `attachment; filename="${filename.replace(/[^\x20-\x7e]/g, "-")}"; filename*=UTF-8''${encodeURIComponent(filename)}`,
        "Cache-Control": "no-store",
      },
    });
  } catch (err) {
    return NextResponse.json({ error: publicMessage(err) }, { status: err instanceof AppError ? err.status : 500 });
  }
}
