/** One-off during a hosted build: issue NCRs for meeting notes that the
 *  administrator has decided to issue (the same as pressing "Issue NCR" on
 *  Meeting Non-conformances), raised in their name.
 *    ISSUE_MEETING_NCS  JSON array of
 *      { contains: "words from the note", project?: "AMM770", department?, detectedBy?, severity?: "MINOR"|"MAJOR"|"CRITICAL" }
 *  Each entry must match exactly one open note, or nothing is issued for it.
 *  A note that is already issued or dismissed is never touched, so re-running changes nothing. */
import { db } from "../src/lib/db";
import { markCandidateIssued, NCR_DEPARTMENTS } from "../src/lib/services/nc-candidates";
import { raiseNcr } from "../src/lib/services/ncrs";
import { actorFromUser } from "../src/lib/session";

interface Entry {
  contains: string;
  project?: string;
  department?: string;
  detectedBy?: string;
  severity?: "MINOR" | "MAJOR" | "CRITICAL";
}

async function main() {
  const raw = process.env.ISSUE_MEETING_NCS?.trim();
  if (!raw) return console.log("ISSUE_MEETING_NCS not set — no meeting notes issued.");
  const entries = JSON.parse(raw) as Entry[];
  const admin = await db.user.findFirst({ where: { role: "ADMIN", active: true }, orderBy: { createdAt: "asc" } });
  if (!admin) throw new Error("No active administrator found.");
  const actor = await actorFromUser(admin);

  for (const e of entries) {
    if (!e.contains || e.contains.trim().length < 12) {
      console.log(`  skipped: match text too short ("${e.contains ?? ""}")`);
      continue;
    }
    const notes = await db.ncCandidate.findMany({
      where: {
        status: "OPEN",
        text: { contains: e.contains.trim() },
        ...(e.project ? { projectCode: e.project.trim().toUpperCase() } : {}),
      },
    });
    if (notes.length !== 1) {
      console.log(`  skipped: ${notes.length} open notes match "${e.contains}"`);
      continue;
    }
    const note = notes[0];
    if (!note.projectId) {
      console.log(`  skipped: note is not linked to a project in the app ("${note.text.slice(0, 80)}")`);
      continue;
    }
    const department = e.department ?? note.suggestedDepartment ?? undefined;
    if (department && !(NCR_DEPARTMENTS as readonly string[]).includes(department)) {
      console.log(`  skipped: unknown department "${department}"`);
      continue;
    }
    const day = note.noteDate?.toISOString().slice(0, 10);
    const ncr = await raiseNcr(actor, {
      projectId: note.projectId,
      defectCategory: note.suggestedCategory ?? "Other / requires review",
      department,
      severity: e.severity,
      componentRef: note.componentRef ?? undefined,
      stageOfDetection: note.meeting === "Weekly meeting" ? "Weekly Thursday meeting" : "Morning whiteboard (Daily Management Meeting)",
      detectedBy: e.detectedBy,
      priority: "MEDIUM",
      description: `${note.text}\n\nNoted in the ${note.meeting.toLowerCase()}${day ? ` on ${day}` : ""} (${note.source}).`,
    });
    await markCandidateIssued(actor, note.id, ncr);
    console.log(`  ${ncr.code} issued to ${department ?? "(no department)"} ← "${note.text.slice(0, 80)}"`);
  }
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
