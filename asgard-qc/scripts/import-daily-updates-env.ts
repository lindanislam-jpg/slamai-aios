/** Daily Management Meeting → project updates, during a hosted build, so
 *  company notes never go into the repository.
 *    DAILY_UPDATES_GZ (+ _GZ_2 … _GZ_9)  base64 of gzip of a JSON array of
 *        { project, noteDate: "YYYY-MM-DD"|null, kind: "note"|"delivery"|"status", text, source }
 *    DAILY_UPDATES_SHA256  sha256 of the uncompressed JSON; refuses to run if altered.
 *  Lines are copied as written from the workbook (which stays the controlling
 *  record); a line already imported is skipped, nothing is changed or deleted. */
import { db } from "../src/lib/db";
import { importProjectUpdates, type UpdateImportItem } from "../src/lib/services/project-updates";
import { readPayload } from "./payload";

async function main() {
  const items = readPayload<UpdateImportItem[]>("DAILY_UPDATES");
  if (!items) return console.log("DAILY_UPDATES_GZ not set — no project updates imported.");
  const t = await importProjectUpdates(items);
  await db.auditEvent.create({ data: { actorName: "system", action: "project.daily_updates", entityType: "Project", entityId: "daily-meeting", summary: `Daily Management Meeting: ${t.added} new line(s), ${t.unchanged} already present${t.missingProjects.length ? `; not in the app: ${t.missingProjects.join(", ")}` : ""}` } });
  console.log("Daily updates import:", JSON.stringify(t));
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
