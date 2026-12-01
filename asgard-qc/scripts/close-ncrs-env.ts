/** One-off NCR closure during a hosted build, for NCRs a quality person has
 *  confirmed as fixed, so their names and statements never go into the repository.
 *    NCR_CLOSE_CONFIRM  JSON array of { ref, confirmedBy, date }:
 *        ref          the app code (NCR-0138) or the paper number (NCR-42)
 *        confirmedBy  the person who confirmed the fix (written on every record)
 *        date         YYYY-MM-DD the confirmation was given
 *  Each NCR goes through the app's own workflow (investigate → action →
 *  awaiting verification → close) as that person's account when they have one
 *  with "Verify and close NCRs", otherwise as the first administrator, and every
 *  step is in the audit trail. Nothing is invented: a root cause or disposition
 *  already recorded is kept; where none was recorded the NCR says so. The fix
 *  wording on the original inspection report ("Fixed", "Fully painted" …) is
 *  quoted as evidence. A re-inspection the workflow plans automatically is
 *  cancelled with the reason, since the fix was confirmed directly. Closed NCRs
 *  are skipped, so a re-run changes nothing. */
import type { NcrStatus } from "@prisma/client";
import { db } from "../src/lib/db";
import { cancelInspection } from "../src/lib/services/inspections";
import { closeNcr, moveNcr, updateNcr } from "../src/lib/services/ncrs";
import { actorFromUser } from "../src/lib/session";

interface Confirm { ref: string; confirmedBy: string; date: string }

const FIX_WORDS = /\b(fixed|fully painted|repaired|rectified|corrected|filled|re-?welded|replaced|now ok)\b/i;
const PATH: NcrStatus[] = ["INVESTIGATING", "ACTION_IN_PROGRESS", "AWAITING_VERIFICATION"];

async function main() {
  const raw = process.env.NCR_CLOSE_CONFIRM?.trim();
  if (!raw) return console.log("NCR_CLOSE_CONFIRM not set — no NCRs closed.");
  const list = JSON.parse(raw) as Confirm[];
  const admin = await db.user.findFirst({ where: { role: "ADMIN", active: true }, orderBy: { createdAt: "asc" } });
  if (!admin) throw new Error("No active administrator found.");
  const tally = { closed: 0, skipped: 0, failed: 0 };

  for (const c of list) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(c.date) || !c.confirmedBy?.trim()) throw new Error(`Bad entry for ${c.ref}: needs confirmedBy and date YYYY-MM-DD.`);
    try {
      const ncr = await db.ncr.findFirst({
        where: { OR: [{ code: c.ref }, { relatedCodes: { has: c.ref } }] },
        include: { inspection: { include: { items: { orderBy: { order: "asc" } } } } },
      });
      if (!ncr) throw new Error("not found");
      if (ncr.status === "CLOSED" || ncr.status === "CANCELLED") {
        tally.skipped++;
        continue;
      }
      const person = await db.user.findFirst({ where: { active: true, name: { equals: c.confirmedBy.trim(), mode: "insensitive" } } });
      const personActor = person ? await actorFromUser(person) : null;
      const actor = personActor?.permissions.has("ncr.close") ? personActor : await actorFromUser(admin);

      const fixes = (ncr.inspection?.items ?? [])
        .map((i) => [i.actual, i.notes].filter((t): t is string => !!t && FIX_WORDS.test(t)).map((t) => `${i.description}: "${t.trim()}"`))
        .flat();
      const statement = `Confirmed fixed by ${c.confirmedBy} on ${c.date}.`;

      await updateNcr(actor, ncr.id, {
        rootCause: ncr.rootCause ?? "Not recorded on the original inspection report.",
        disposition: ncr.disposition ?? `Rectified — ${statement}`,
      });
      let status: NcrStatus = ncr.status;
      for (const to of PATH) {
        if (PATH.indexOf(to) < PATH.indexOf(status as NcrStatus) || status === to) continue;
        const moved = await moveNcr(actor, ncr.id, to, statement);
        status = to;
        if (moved.reinspection) await cancelInspection(actor, moved.reinspection.id, `Not needed: ${ncr.code} fix ${statement[0].toLowerCase()}${statement.slice(1)}`);
      }
      await closeNcr(actor, ncr.id, {
        verificationNotes: [
          statement,
          fixes.length ? `Evidence on the original report (${ncr.inspection?.code}): ${fixes.join("; ")}` : "No separate re-inspection record; closed on this confirmation.",
        ].join("\n").slice(0, 4000),
        reinspectionResult: "PASS",
      });
      tally.closed++;
      console.log(`  ${ncr.code}${c.ref !== ncr.code ? ` (${c.ref})` : ""} closed${fixes.length ? " — fix wording quoted from the report" : ""}`);
    } catch (e) {
      tally.failed++;
      console.log(`  ${c.ref}: not closed —`, e instanceof Error ? e.message : e);
    }
  }
  console.log("NCR closures:", JSON.stringify(tally));
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
