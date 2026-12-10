"use server";

import { run, type ActionState } from "@/lib/action";
import { reopenDelivery, resolveDelivery } from "@/lib/services/deliveries";

export async function resolveDeliveryAction(id: string, _p: ActionState, fd: FormData) {
  return run(async (actor) => {
    await resolveDelivery(actor, id, String(fd.get("kind") ?? ""), String(fd.get("note") ?? ""));
    return "Recorded.";
  }, ["/deliveries"]);
}

export async function reopenDeliveryAction(id: string, _p: ActionState, _fd: FormData) {
  return run(async (actor) => {
    await reopenDelivery(actor, id);
    return "Undone.";
  }, ["/deliveries"]);
}
