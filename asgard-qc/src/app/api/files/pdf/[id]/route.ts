import { NextResponse } from "next/server";
import { requireApiActor } from "@/lib/auth";
import { db } from "@/lib/db";
import { recordEvent } from "@/lib/audit";
import { AppError, publicMessage } from "@/lib/errors";
import { storage } from "@/lib/storage";

export const runtime = "nodejs";

/**
 * Shows a stored PDF in the browser (and in the app's own viewer frame).
 * Only real PDFs: the name must end in .pdf and the bytes must start with
 * "%PDF-". Anything else is refused, so no other file type is ever rendered
 * in the app's origin; those stay download-only via /api/files/project-file.
 */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const actor = await requireApiActor("records.view");
    const { id } = await params;
    const f = await db.projectFile.findUnique({ where: { id } });
    if (!f || f.removedAt) return NextResponse.json({ error: "File not found." }, { status: 404 });
    if (!/\.pdf$/i.test(f.fileName)) return NextResponse.json({ error: "Only PDFs can be viewed here. Download the file instead." }, { status: 415 });
    const data = await storage().get(f.storageKey);
    if (data.subarray(0, 5).toString("latin1") !== "%PDF-") return NextResponse.json({ error: "This file is not a valid PDF. Download it instead." }, { status: 415 });
    await recordEvent(db, actor, "file.view", "ProjectFile", f.id, { summary: `${f.code} ${f.fileName} viewed` });
    const safeName = f.fileName.replace(/[^\w.\- ()]+/g, "_");
    return new NextResponse(new Uint8Array(data), {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `inline; filename="${safeName}"; filename*=UTF-8''${encodeURIComponent(f.fileName)}`,
        "X-Content-Type-Options": "nosniff",
        "X-Frame-Options": "SAMEORIGIN",
        "Content-Security-Policy": "frame-ancestors 'self'",
        "Cross-Origin-Resource-Policy": "same-origin",
        "Cache-Control": "private, no-store",
      },
    });
  } catch (err) {
    return NextResponse.json({ error: publicMessage(err) }, { status: err instanceof AppError ? err.status : 500 });
  }
}
