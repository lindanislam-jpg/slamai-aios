import { NextResponse } from "next/server";
import { runBackup } from "@/lib/backup";
import { redact } from "@/lib/monitor/checks";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

/** Daily database backup, called by Vercel Cron (vercel.json). If CRON_SECRET is set, Vercel sends it and it is required. */
export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (secret && req.headers.get("authorization") !== `Bearer ${secret}`) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  try {
    const r = await runBackup();
    console.log("database backup:", JSON.stringify({ key: r.key, monthKey: r.monthKey, bytes: r.bytes, tables: r.tables, rows: r.rows }));
    return NextResponse.json({ ok: true, key: r.key, bytes: r.bytes, tables: r.tables, rows: r.rows });
  } catch (e) {
    console.error("database backup failed", e);
    return NextResponse.json({ error: redact(e instanceof Error ? e.message : String(e)) }, { status: 500 });
  }
}
