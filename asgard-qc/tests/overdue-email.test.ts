import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/lib/db";
import { emailOverdueReminder } from "@/lib/ncr-email";
import { resetDb } from "./helpers";

const ENV = { M365_TENANT_ID: "tenant", M365_CLIENT_ID: "client", M365_CLIENT_SECRET: "secret-value", M365_SENDER: "quality@example.com", NCR_EMAIL_TO: "qm@example.com", NCR_EMAIL_SINCE: "2026-01-01" };
const NOW = new Date("2026-12-09T09:00:00Z");

describe("Wednesday overdue reminder", () => {
  beforeEach(resetDb);
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("does nothing without NCR email set up", async () => {
    const f = vi.fn();
    vi.stubGlobal("fetch", f);
    expect(await emailOverdueReminder(NOW, "2026-12-09")).toBe("NCR email not configured");
    expect(f).not.toHaveBeenCalled();
  });

  it("lists overdue NCRs and actions by owner once per date, skips demo and on-time records, and reports acceptance only", async () => {
    for (const [k, v] of Object.entries(ENV)) vi.stubEnv(k, v);
    const bodies: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
      if (url.includes("/oauth2/")) return new Response(JSON.stringify({ access_token: "tok", expires_in: 3600 }), { status: 200 });
      bodies.push(String(init.body));
      return new Response(null, { status: 202 });
    }));
    const p = await db.project.create({ data: { code: "AMM900", name: "Test", status: "ACTIVE" } as never });
    const base = { projectId: p.id, defectCategory: "Other / requires review" };
    const late = await db.ncr.create({ data: { ...base, code: "NCR-1", description: "Late one", ownerName: "Pat Welder", targetDate: new Date("2026-12-01") } as never });
    await db.ncr.create({ data: { ...base, code: "NCR-2", description: "On time", ownerName: "Pat Welder", targetDate: new Date("2026-12-20") } as never });
    await db.ncr.create({ data: { ...base, code: "NCR-3", description: "Demo", targetDate: new Date("2026-12-01"), isDemo: true } as never });
    await db.correctiveAction.create({ data: { code: "CA-1", ncrId: late.id, description: "Retrain", ownerName: "Sam Lead", dueDate: new Date("2026-12-05"), status: "OPEN" } as never });

    expect(await emailOverdueReminder(NOW, "2026-12-09")).toMatch(/accepted/i);
    expect(bodies).toHaveLength(1);
    const body = bodies[0];
    expect(body).toContain("NCR NCR-1");
    expect(body).toContain("Pat Welder:");
    expect(body).toContain("Action CA-1 on NCR-1");
    expect(body).not.toContain("NCR-2");
    expect(body).not.toContain("NCR-3");
    expect(await emailOverdueReminder(NOW, "2026-12-09")).toBe("already sent for this date");
    expect(bodies).toHaveLength(1);
  });
});
