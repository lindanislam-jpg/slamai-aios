/** SharePoint delivery dockets + MIS reports → Deliveries & MIS, during a hosted
 *  build, so company file names and links never go into the repository.
 *    DELIVERY_IMPORT_GZ (+ _GZ_2 …) / DELIVERY_IMPORT_SHA256
 *      JSON { dockets: DocketItem[], mis: MisItem[] } (services/deliveries.ts).
 *  Only file names and links are copied; the files stay in SharePoint. A file
 *  already imported is skipped; nothing is changed or deleted. */
import { db } from "../src/lib/db";
import { importDeliveries, type DocketItem, type MisItem } from "../src/lib/services/deliveries";
import { readPayload } from "./payload";

async function main() {
  const p = readPayload<{ dockets: DocketItem[]; mis: MisItem[] }>("DELIVERY_IMPORT");
  if (!p) return console.log("DELIVERY_IMPORT_GZ not set — nothing imported.");
  const r = await importDeliveries(p);
  await db.auditEvent.create({ data: { actorName: "system", action: "delivery.import", entityType: "Delivery", entityId: "sharepoint", summary: `Delivery dockets: ${r.docketsAdded} new, ${r.docketsUnchanged} already listed; MIS reports: ${r.misAdded} new, ${r.misUnchanged} already listed` } });
  console.log("Deliveries import:", JSON.stringify(r));
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
