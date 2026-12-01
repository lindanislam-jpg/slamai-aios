"use server";

import { run, type ActionState } from "@/lib/action";
import { dismissCandidate } from "@/lib/services/nc-candidates";

export async function dismissCandidateAction(id: string, _p: ActionState, fd: FormData) {
  return run(async (actor) => {
    await dismissCandidate(actor, id, String(fd.get("reason") ?? ""));
    return "Marked as not an NCR.";
  }, ["/ncr/meetings", "/"]);
}
