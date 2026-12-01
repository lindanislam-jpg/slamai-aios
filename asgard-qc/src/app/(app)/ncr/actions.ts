"use server";

import type { ActionStatus, InspectionResult, NcrStatus } from "@prisma/client";
import { run, type ActionState } from "@/lib/action";
import { formToObject } from "@/lib/validation";
import { markCandidateIssued } from "@/lib/services/nc-candidates";
import { addAction, closeNcr, moveNcr, raiseNcr, recordEffectiveness, updateActionStatus, updateNcr } from "@/lib/services/ncrs";

export async function raiseNcrAction(_p: ActionState, fd: FormData) {
  return run(async (actor) => {
    const candidateId = (fd.get("candidateId") as string | null) || null;
    fd.delete("candidateId");
    const n = await raiseNcr(actor, formToObject(fd) as Parameters<typeof raiseNcr>[1]);
    if (candidateId) await markCandidateIssued(actor, candidateId, n);
    return { message: `${n.code} ${candidateId ? "issued" : "raised"}${n.department ? ` to ${n.department}` : ""}.`, redirect: `/ncr/${n.id}${candidateId ? "?issued=1" : ""}` };
  }, ["/ncr", "/ncr/meetings", "/"]);
}

export async function updateNcrAction(id: string, _p: ActionState, fd: FormData) {
  return run(async (actor) => {
    await updateNcr(actor, id, formToObject(fd));
    return "Investigation saved.";
  }, [`/ncr/${id}`]);
}

export async function moveNcrAction(id: string, _p: ActionState, fd: FormData) {
  return run(async (actor) => {
    const to = String(fd.get("to")) as NcrStatus;
    const r = await moveNcr(actor, id, to, (fd.get("note") as string) || null);
    return `Moved to ${to.replace(/_/g, " ").toLowerCase()}.${r.reinspection ? ` Re-inspection ${r.reinspection.code} was planned automatically.` : ""}`;
  }, [`/ncr/${id}`, "/ncr"]);
}

export async function addActionAction(ncrId: string, _p: ActionState, fd: FormData) {
  return run(async (actor) => {
    const a = await addAction(actor, { ...formToObject(fd), ncrId } as Parameters<typeof addAction>[1]);
    return `${a.code} added.`;
  }, [`/ncr/${ncrId}`]);
}

export async function actionStatusAction(ncrId: string, actionId: string, _p: ActionState, fd: FormData) {
  return run(async (actor) => {
    const status = String(fd.get("status")) as ActionStatus;
    await updateActionStatus(actor, actionId, status, (fd.get("note") as string) || null);
    return `Action ${status.toLowerCase().replace(/_/g, " ")}.`;
  }, [`/ncr/${ncrId}`]);
}

export async function closeNcrAction(id: string, _p: ActionState, fd: FormData) {
  return run(async (actor) => {
    await closeNcr(actor, id, {
      verificationNotes: String(fd.get("verificationNotes") ?? ""),
      reinspectionResult: String(fd.get("reinspectionResult") ?? "") as InspectionResult,
    });
    return "NCR closed.";
  }, [`/ncr/${id}`, "/ncr"]);
}

export async function impactAction(id: string, _p: ActionState, fd: FormData) {
  return run(async (actor) => {
    await updateNcr(actor, id, formToObject(fd));
    return "Impact assessment saved.";
  }, [`/ncr/${id}`]);
}

export async function effectivenessAction(id: string, _p: ActionState, fd: FormData) {
  return run(async (actor) => {
    const status = String(fd.get("effectiveness")) === "NOT_EFFECTIVE" ? "NOT_EFFECTIVE" : "EFFECTIVE";
    await recordEffectiveness(actor, id, status, String(fd.get("notes") ?? ""));
    return status === "EFFECTIVE" ? "Recorded as effective." : "Recorded as not effective — NCR reopened.";
  }, [`/ncr/${id}`, "/ncr"]);
}

/** Form action: raise an NCR for every inspection that recorded a problem and has none. */
export async function raiseNcrsForFailsAction() {
  const { requireApiActor } = await import("@/lib/auth");
  const { raiseNcrsForFailedInspections } = await import("@/lib/automation");
  const { revalidatePath } = await import("next/cache");
  const { redirect } = await import("next/navigation");
  const actor = await requireApiActor();
  const r = await raiseNcrsForFailedInspections(actor);
  for (const p of ["/ncr", "/", "/incoming", "/inspections"]) revalidatePath(p);
  redirect(`/ncr?status=OPEN_ALL&raised=${r.raised.length}`);
}
