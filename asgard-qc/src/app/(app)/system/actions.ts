"use server";

import { run, type ActionState } from "@/lib/action";
import { formToObject } from "@/lib/validation";
import { sendNcrTestEmail } from "@/lib/ncr-email";
import { retryRun, runManual, updateAutomationSettings, updateMonitorSettings } from "@/lib/monitor/run";

export async function runNowAction() {
  return run(async (actor) => {
    const r = await runManual(actor);
    return { message: `${r.code} ${r.status.toLowerCase()}: ${r.passed} passed, ${r.warnings} warnings, ${r.failed} failed, ${r.notRun} not run.`, redirect: `/system/${r.id}` };
  }, ["/system", "/"]);
}

export async function retryRunAction(id: string) {
  return run(async (actor) => {
    const r = await retryRun(actor, id);
    return { message: `${r.code} ${r.status.toLowerCase()}.`, redirect: `/system/${r.id}` };
  }, ["/system", "/"]);
}

export async function saveMonitorSettingsAction(_p: ActionState, fd: FormData) {
  return run(async (actor) => {
    await updateMonitorSettings(actor, formToObject(fd));
    return "Scheduled-check settings saved.";
  }, ["/system", "/"]);
}

export async function saveAutomationSettingsAction(_p: ActionState, fd: FormData) {
  return run(async (actor) => {
    await updateAutomationSettings(actor, formToObject(fd));
    return "Automation settings saved.";
  }, ["/system", "/"]);
}

export async function sendNcrTestEmailAction() {
  return run(async (actor) => {
    if (actor.role !== "ADMIN") throw new Error("Only an administrator can send a test email.");
    const r = await sendNcrTestEmail(actor.name);
    if (!r.accepted) throw new Error(`Test email not sent: ${r.outcome}`);
    return `Test email ${r.outcome}.`;
  }, ["/system"]);
}
