import { gunzipSync } from "node:zlib";
import { beforeEach, describe, expect, it } from "vitest";
import { lastBackup, runBackup } from "@/lib/backup";
import { db } from "@/lib/db";
import { storage } from "@/lib/storage";
import { makeActor, resetDb } from "./helpers";

describe("daily database backup", () => {
  beforeEach(resetDb);

  it("writes every table to the file store, records it, and the copy reads back", async () => {
    await makeActor("ADMIN");
    const now = new Date("2026-12-01T02:30:00Z");
    const info = await runBackup(now);
    expect(info.tables).toBeGreaterThan(10);
    expect(info.key).toMatch(/^backups\/db-daily-\d+\.json\.gz$/);
    expect(info.monthKey).toBe("backups/db-month-2026-12.json.gz");
    const copy = JSON.parse(gunzipSync(await storage().get(info.key)).toString()) as { createdAt: string; tables: Record<string, unknown[]> };
    expect(copy.createdAt).toBe(now.toISOString());
    expect(copy.tables.User.length).toBe(await db.user.count());
    expect((await lastBackup())?.sha256).toBe(info.sha256);
    // The month's copy is kept, not overwritten, by a second backup that month.
    const again = await runBackup(new Date("2026-12-02T02:30:00Z"));
    expect(again.monthKey).toBeNull();
  });
});
