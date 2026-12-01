import "server-only";
import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import { db } from "./db";
import { storage } from "./storage";

/**
 * Daily copy of every database table, kept in the app's private file store,
 * separate from the database host (Neon also keeps its own short history).
 *   backups/db-daily-<0..13>.json.gz  — rolling 14 days (each day overwrites
 *                                       the copy from two weeks before)
 *   backups/db-month-<YYYY-MM>.json.gz — the first backup of each month, kept
 * The file is { createdAt, tables: { <table>: rows[] } }; docs/BACKUP.md says
 * how to restore. Photos and documents are already in the same file store and
 * are never deleted by the app. The result is recorded in the "lastBackup"
 * setting, which the System Monitor's "Recent backup" check reads.
 */

export interface BackupInfo { at: string; key: string; monthKey: string | null; bytes: number; tables: number; rows: number; sha256: string }

export async function runBackup(now = new Date()): Promise<BackupInfo> {
  const tables = await db.$queryRaw<{ table_name: string }[]>`
    SELECT table_name FROM information_schema.tables
    WHERE table_schema = 'public' AND table_type = 'BASE TABLE' ORDER BY table_name`;
  const out: Record<string, unknown[]> = {};
  let rows = 0;
  for (const { table_name } of tables) {
    // Table names come from the database catalogue, not from user input.
    const data = await db.$queryRawUnsafe<{ rows: unknown[] | null }[]>(`SELECT json_agg(t) AS rows FROM "${table_name.replace(/"/g, '""')}" t`);
    out[table_name] = data[0]?.rows ?? [];
    rows += out[table_name].length;
  }
  const raw = Buffer.from(JSON.stringify({ createdAt: now.toISOString(), tables: out }));
  const gz = gzipSync(raw, { level: 9 });
  const sha256 = createHash("sha256").update(gz).digest("hex");
  const day = Math.floor(now.getTime() / 86_400_000);
  const key = `backups/db-daily-${day % 14}.json.gz`;
  await storage().put(key, gz, "application/gzip");

  const month = now.toISOString().slice(0, 7);
  const monthKey = `backups/db-month-${month}.json.gz`;
  const stored = !(await storage().exists(monthKey));
  if (stored) await storage().put(monthKey, gz, "application/gzip");

  const info: BackupInfo = { at: now.toISOString(), key, monthKey: stored ? monthKey : null, bytes: gz.length, tables: tables.length, rows, sha256 };
  await db.setting.upsert({ where: { key: "lastBackup" }, create: { key: "lastBackup", value: info as never }, update: { value: info as never } });
  await db.auditEvent.create({ data: { actorName: "system", action: "system.backup", entityType: "Setting", entityId: "lastBackup", summary: `Database backup: ${tables.length} tables, ${rows} rows, ${(gz.length / 1_048_576).toFixed(1)} MB → ${key}${stored ? ` and ${monthKey}` : ""}` } });
  return info;
}

export async function lastBackup(): Promise<BackupInfo | null> {
  const row = await db.setting.findUnique({ where: { key: "lastBackup" } });
  return (row?.value as BackupInfo | undefined) ?? null;
}
