/** One-off: give app NCRs their paper CAR/NCR number from the RG006 register.
 *    NCR_PAPER_REFS  "NCR-0150=NCR-49,NCR-0151=NCR-50"  (app code = paper number)
 *  The paper number is added to the NCR's related codes (nothing else changes),
 *  through the audited NCR service as the first administrator. A number already
 *  present is skipped, so a re-run changes nothing. */
import { db } from "../src/lib/db";
import { updateNcr } from "../src/lib/services/ncrs";
import { actorFromUser } from "../src/lib/session";

async function main() {
  const raw = process.env.NCR_PAPER_REFS?.trim();
  if (!raw) return console.log("NCR_PAPER_REFS not set — no paper numbers linked.");
  const admin = await db.user.findFirst({ where: { role: "ADMIN", active: true }, orderBy: { createdAt: "asc" } });
  if (!admin) throw new Error("No active administrator found.");
  const actor = await actorFromUser(admin);
  for (const pair of raw.split(",").map((s) => s.trim()).filter(Boolean)) {
    const [code, paper] = pair.split("=").map((s) => s.trim().toUpperCase());
    if (!/^NCR-\d{4}$/.test(code) || !/^NCR-\d{1,3}$/.test(paper)) throw new Error(`Bad pair "${pair}" (expected NCR-0150=NCR-49).`);
    const n = await db.ncr.findUnique({ where: { code } });
    if (!n) { console.log(`${code}: not found`); continue; }
    if (n.relatedCodes.includes(paper)) { console.log(`${code}: already ${paper}`); continue; }
    const clash = await db.ncr.findFirst({ where: { relatedCodes: { has: paper }, NOT: { id: n.id } }, select: { code: true } });
    if (clash) { console.log(`${code}: ${paper} is already on ${clash.code} — not linked`); continue; }
    if (!["OPEN", "CONTAINED", "INVESTIGATING", "ACTION_IN_PROGRESS", "AWAITING_VERIFICATION"].includes(n.status)) { console.log(`${code}: ${n.status.toLowerCase()} — not changed`); continue; }
    await updateNcr(actor, n.id, { relatedCodes: [...n.relatedCodes, paper] });
    console.log(`${code} ↔ ${paper}`);
  }
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
