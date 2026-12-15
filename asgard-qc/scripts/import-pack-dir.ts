/** Quality-pack files from SharePoint → the app, during a hosted build. The
 *  files and their manifest are supplied in the deployment's source (never in
 *  the repository):
 *    <PACK_IMPORT_DIR, default .pack-import>/manifest.json
 *      { packs: PackImportItem[],                       // see services/quality-packs.ts
 *        files: [{ project, packSourcePath, file, sourcePath }] }
 *  `packs` makes sure each pack (usually a folder in "<n>. <Discipline>
 *  Inspections/1. Issued|2. Returned") is listed; a re-run only adds what is new.
 *  Each file (`file` = name inside the import folder) is stored as a project
 *  file in the "Handover / QC pack" category and attached to the pack whose
 *  SharePoint path is `packSourcePath`. Its own SharePoint path is kept in the
 *  file's notes ("SharePoint: …") so the app can show the folder layout. A file
 *  already in the project (same bytes) is not stored twice, only linked. Runs as
 *  the first admin through the normal audited services; nothing is deleted. */
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { recordEvent } from "../src/lib/audit";
import { db } from "../src/lib/db";
import { uploadProjectFiles } from "../src/lib/services/files";
import { importPacks, PACK_FILE_NOTE, type PackImportItem } from "../src/lib/services/quality-packs";
import { actorFromUser } from "../src/lib/session";

interface FileItem { project: string; packSourcePath: string; file: string; sourcePath: string }

async function main() {
  const dir = path.resolve(process.env.PACK_IMPORT_DIR ?? ".pack-import");
  const manifestPath = path.join(dir, "manifest.json");
  if (!existsSync(manifestPath)) return console.log("No pack import folder — no pack files imported.");
  const m = JSON.parse(readFileSync(manifestPath, "utf8")) as { packs?: PackImportItem[]; files?: FileItem[] };
  const admin = await db.user.findFirst({ where: { role: "ADMIN", active: true }, orderBy: { createdAt: "asc" } });
  if (!admin) throw new Error("No active administrator found.");
  const actor = await actorFromUser(admin);
  if (m.packs?.length) console.log("Quality pack import:", JSON.stringify(await importPacks(actor, m.packs)));

  const tally = { added: 0, linked: 0, alreadyThere: 0, failed: 0, noPack: 0 };
  const packs = new Map<string, { id: string; code: string; projectId: string } | null>();
  for (const f of m.files ?? []) {
    try {
      const code = f.project.toUpperCase();
      const key = `${code}|${f.packSourcePath}`;
      if (!packs.has(key)) {
        const p = await db.qualityPack.findFirst({ where: { project: { code }, sourcePath: f.packSourcePath }, select: { id: true, code: true, projectId: true } });
        packs.set(key, p);
        if (!p) console.log(`Pack ${code} ${f.packSourcePath}: not found — its files are skipped.`);
      }
      const pack = packs.get(key);
      if (!pack) { tally.noPack++; continue; }
      const data = readFileSync(path.join(dir, f.file));
      const sha256 = createHash("sha256").update(data).digest("hex");
      let file = await db.projectFile.findFirst({ where: { projectId: pack.projectId, sha256, removedAt: null }, select: { id: true, code: true, fileName: true, qualityPackId: true } });
      if (!file) {
        const name = path.posix.basename(f.sourcePath);
        const [res] = await uploadProjectFiles(actor, pack.projectId, [{ name, data }], { category: "Handover / QC pack", notes: `${PACK_FILE_NOTE}${f.sourcePath}` });
        if (!res.ok) { tally.failed++; console.log(`Pack file ${name}: not imported — ${res.error}`); continue; }
        file = { id: res.id, code: res.code, fileName: name, qualityPackId: null };
        tally.added++;
      }
      if (file.qualityPackId === pack.id) { tally.alreadyThere++; continue; }
      if (file.qualityPackId) { tally.failed++; console.log(`Pack file ${file.fileName}: already belongs to another pack — left as it is.`); continue; }
      const linkedFile = file;
      await db.$transaction(async (tx) => {
        await tx.projectFile.update({ where: { id: linkedFile.id }, data: { qualityPackId: pack.id } });
        await recordEvent(tx, actor, "quality_pack.attach_file", "QualityPack", pack.id, { summary: `${pack.code}: ${linkedFile.fileName} (${linkedFile.code}) attached from SharePoint` });
      });
      tally.linked++;
    } catch (e) {
      tally.failed++;
      console.log(`Pack file ${f.sourcePath}: not imported —`, e instanceof Error ? e.message : e);
    }
  }
  console.log("Pack files import:", JSON.stringify(tally));
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
