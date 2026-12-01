import { NextResponse } from "next/server";
import { requireApiActor } from "@/lib/auth";
import { db } from "@/lib/db";
import { AppError, publicMessage } from "@/lib/errors";
import { storage } from "@/lib/storage";

export const runtime = "nodejs";

/** Recently served thumbnails, kept in this server instance's memory (about
 *  8 MB at most) so a list page opened again skips the file-store round trip.
 *  Only thumbnails, which never change once made; access is still checked on
 *  every request before anything is returned. */
const THUMB_CACHE_BYTES = 8 * 1_048_576;
const thumbCache = new Map<string, Buffer>();
let thumbCacheSize = 0;
function cacheThumb(key: string, data: Buffer) {
  if (data.length > 512 * 1024 || thumbCache.has(key)) return;
  thumbCache.set(key, data);
  thumbCacheSize += data.length;
  for (const [k, v] of thumbCache) {
    if (thumbCacheSize <= THUMB_CACHE_BYTES) break;
    thumbCache.delete(k);
    thumbCacheSize -= v.length;
  }
}

/** Streams evidence to signed-in users. Thumbnails need records.view; the
 *  original file needs photo.download. Withdrawn photos are only visible to
 *  reviewers. */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const thumb = new URL(req.url).searchParams.get("size") === "thumb";
    // The sign-in check and the photo lookup run together; nothing is returned until both pass.
    const [actor, photo] = await Promise.all([requireApiActor(thumb ? "records.view" : "photo.download"), db.photo.findUnique({ where: { id } })]);
    if (!photo || (photo.deletedAt && !actor.permissions.has("photo.review"))) return new NextResponse("Not found", { status: 404 });
    const key = thumb ? photo.thumbKey : photo.storageKey;
    if (!key) return new NextResponse("No preview available", { status: 404 });
    let data: Buffer;
    try {
      const cached = thumb ? thumbCache.get(key) : undefined;
      data = cached ?? (await storage().get(key));
      if (thumb && !cached) cacheThumb(key, data);
    } catch (e) {
      // Usually the file store refusing access (e.g. a storage limit reached), not a missing photo.
      console.error(`photo ${photo.code}: file store read failed —`, e instanceof Error ? e.message : e);
      return NextResponse.json({ error: "The photo store did not return this file. Check the Blob store status in Vercel (Storage)." }, { status: 503 });
    }
    const safeName = photo.originalName.replace(/[^\w.\- ]+/g, "_");
    return new NextResponse(new Uint8Array(data), {
      headers: {
        "Content-Type": thumb ? "image/jpeg" : photo.mimeType,
        "Content-Length": String(data.length),
        "Content-Disposition": thumb ? "inline" : `attachment; filename="${photo.code}-${safeName}"`,
        // A stored photo never changes, so browsers can keep it and not ask the store again.
        "Cache-Control": thumb ? "private, max-age=604800, immutable" : "private, max-age=3600",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (err) {
    return NextResponse.json({ error: publicMessage(err) }, { status: err instanceof AppError ? err.status : 500 });
  }
}
