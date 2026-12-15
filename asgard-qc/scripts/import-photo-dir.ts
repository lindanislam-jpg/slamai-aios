/** Photos extracted from SharePoint inspection reports → project photo
 *  evidence, during a hosted build. The photo files and their manifest are
 *  supplied in the deployment's source (never in the repository):
 *    <PHOTO_IMPORT_DIR, default .photo-import>/manifest.json
 *      { project?, photos: [{ project?, file, caption?, description?, category, stage?,
 *        componentRef?, inspectionType?, tags?, source }] }   (a photo's own project
 *      overrides the top-level one, so one folder can cover several projects)
 *  `source` is the report's path after "Shared Documents/". A photo is linked
 *  to the project's inspection transcribed from that report, when there is
 *  one. Captions are copied as written on the report. Every photo goes in as
 *  "Pending review" through the normal audited photo service; one already in
 *  the project (same bytes) is skipped. Nothing is changed or deleted. */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { db } from "../src/lib/db";
import { uploadPhotos } from "../src/lib/services/photos";
import { actorFromUser } from "../src/lib/session";

interface Item {
  project?: string; file: string; caption?: string | null; description?: string | null; category: string; stage?: string | null;
  componentRef?: string | null; inspectionType?: string | null; tags?: string[]; source: string;
}

/** Text pulled from PDFs can carry NUL and other control characters, which Postgres rejects. */
function clean(s: string | null | undefined): string | undefined {
  // eslint-disable-next-line no-control-regex
  return s?.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").replace(/ {2,}/g, " ").trim() || undefined;
}

async function main() {
  const dir = path.resolve(process.env.PHOTO_IMPORT_DIR ?? ".photo-import");
  const manifestPath = path.join(dir, "manifest.json");
  if (!existsSync(manifestPath)) return console.log("No photo import folder — no photos imported.");
  const m = JSON.parse(readFileSync(manifestPath, "utf8")) as { project?: string; photos: Item[] };
  const admin = await db.user.findFirst({ where: { role: "ADMIN", active: true }, orderBy: { createdAt: "asc" } });
  if (!admin) throw new Error("No active administrator found.");
  const actor = await actorFromUser(admin);

  const projectIds = new Map<string, string | null>();
  const inspectionFor = new Map<string, string | null>();
  const tally = { added: 0, alreadyThere: 0, linked: 0, failed: 0, noProject: 0 };
  const perProject: Record<string, number> = {};
  for (const p of m.photos) {
    const code = (p.project ?? m.project ?? "").toUpperCase();
    if (!projectIds.has(code)) {
      const row = code ? await db.project.findUnique({ where: { code }, select: { id: true } }) : null;
      projectIds.set(code, row?.id ?? null);
      if (!row) console.log(`Photo import: project ${code || "(none)"} not found — its photos are skipped.`);
    }
    const projectId = projectIds.get(code);
    if (!projectId) {
      tally.noProject++;
      continue;
    }
    const key = `${projectId}|${p.source}`;
    if (!inspectionFor.has(key)) {
      const insp = await db.inspection.findFirst({
        where: { projectId, comments: { contains: `Source: SharePoint ${p.source}` } },
        select: { id: true },
      });
      inspectionFor.set(key, insp?.id ?? null);
    }
    const inspectionId = inspectionFor.get(key) ?? null;
    const file = path.join(dir, path.basename(p.file));
    const [r] = await uploadPhotos(actor, projectId, [{ name: path.basename(p.file), data: readFileSync(file) }], {
      category: p.category,
      stage: p.stage ?? null,
      componentRef: p.componentRef ?? null,
      inspectionType: p.inspectionType ?? null,
      inspectionId,
      caption: clean(p.caption) ?? null,
      description: [clean(p.description), `Source: SharePoint ${p.source}`].filter(Boolean).join("\n"),
      tags: p.tags ?? [],
    });
    if (r.ok) {
      tally.added++;
      perProject[code] = (perProject[code] ?? 0) + 1;
      if (inspectionId) tally.linked++;
    } else if (/Already uploaded/.test(r.error)) tally.alreadyThere++;
    else {
      tally.failed++;
      console.log(`Photo import: ${p.file} not imported — ${r.error}`);
    }
  }
  await db.auditEvent.create({
    data: { actorName: "system", action: "photo.import", entityType: "Project", entityId: "sharepoint-reports", summary: `Report photos imported: ${tally.added} new (${tally.linked} linked to inspections), ${tally.alreadyThere} already there, ${tally.failed} failed` },
  });
  console.log("Photo import:", JSON.stringify(tally), JSON.stringify(perProject));
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
