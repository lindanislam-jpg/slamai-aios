/** One-off import of sign-off check results during a hosted build.
 *    SIGNOFF_IMPORT_GZ (+ _GZ_2 … _GZ_9)  base64 of gzip of a JSON array of
 *        { sha256, method, status: "ok"|"gaps"|"no_block", pages, gaps, rows }
 *        (made by scripts/signoff/to-import.py from check_signoffs.py output)
 *    SIGNOFF_IMPORT_SHA256  sha256 of the uncompressed JSON; refuses if altered.
 *  Each result is stored against the pack files with the same bytes. Flags
 *  only: nothing on a pack or file is changed. Runs as the first admin. */
import { db } from "../src/lib/db";
import { importSignoffChecks, type SignoffImportItem } from "../src/lib/services/signoff";
import { actorFromUser } from "../src/lib/session";
import { readPayload } from "./payload";

async function main() {
  const items = readPayload<SignoffImportItem[]>("SIGNOFF_IMPORT");
  if (!items) return console.log("SIGNOFF_IMPORT_GZ not set — no sign-off checks imported.");
  const admin = await db.user.findFirst({ where: { role: "ADMIN", active: true }, orderBy: { createdAt: "asc" } });
  if (!admin) throw new Error("No active administrator found.");
  console.log("Sign-off check import:", JSON.stringify(await importSignoffChecks(await actorFromUser(admin), items)));
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
