import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/lib/db";
import { importProjectUpdates, latestUpdates } from "@/lib/services/project-updates";
import { resetDb } from "./helpers";

describe("Daily Management Meeting updates", () => {
  beforeEach(resetDb);

  it("adds each line once, reports unknown projects, and shows the newest first", async () => {
    await db.project.create({ data: { code: "AMM900", name: "Test kiosks", status: "ACTIVE" } as never });
    const items = [
      { project: "AMM900", noteDate: "2026-11-24", kind: "note" as const, text: "Frames welded.", source: "Daily.xlsx / AMM900" },
      { project: "amm900", noteDate: "2026-11-25", kind: "note" as const, text: "Painting started.", source: "Daily.xlsx / AMM900" },
      { project: "AMM900", noteDate: null, kind: "delivery" as const, text: "Delivery end Jan 2027", source: "Daily.xlsx / AMM900" },
      { project: "AMM999", noteDate: "2026-11-25", kind: "note" as const, text: "Not in the app.", source: "Daily.xlsx / AMM999" },
    ];
    expect(await importProjectUpdates(items)).toEqual({ added: 3, unchanged: 0, missingProjects: ["AMM999"] });
    expect((await importProjectUpdates(items)).added).toBe(0);
    const [u] = await latestUpdates();
    expect(u.project.code).toBe("AMM900");
    expect(u.notes.map((n) => n.text)).toEqual(["Painting started.", "Frames welded."]);
    expect(u.delivery?.text).toBe("Delivery end Jan 2027");
  });
});
