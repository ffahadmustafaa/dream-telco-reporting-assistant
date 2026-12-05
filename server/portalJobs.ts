/**
 * Automatic 3-hourly portal reports — cron entry point.
 *
 * Vercel cron (vercel.json) hits /api/scheduled/portal3h every 10
 * minutes. Each hit advances every portal's 3-hourly job by as many
 * 50-number chunks as fit in the time budget (see tick3h in
 * server/portalReports.ts) and starts a new 3-hour window when the
 * last one ended at least 3 hours ago. A full sheet (~2600 numbers)
 * finishes over a few ticks; progress lives in Firestore, so nothing
 * is lost between invocations.
 *
 * Auth mirrors scheduledDailyReport: the Vercel cron secret (Bearer
 * REPORT_CRON_SECRET / CRON_SECRET), or an admin session for a manual
 * hit. The same tick is also exposed as the super-admin-only tRPC
 * mutation portalReports.run3hTick (the "Run 3-hourly check now"
 * button on the Portal Reports page).
 */
import type { Request, Response } from "express";
import { authenticateRequest } from "./_core/session";
import { isDbConfigured } from "./db";
import { tick3h } from "./portalReports";

export async function scheduledPortal3hTick(req: Request, res: Response) {
  try {
    const cronSecret = process.env.REPORT_CRON_SECRET ?? process.env.CRON_SECRET;
    const authHeader = req.headers.authorization ?? "";
    let actor = "vercel-cron";
    if (cronSecret && authHeader === `Bearer ${cronSecret}`) {
      actor = "vercel-cron";
    } else {
      // Fallback: an authenticated admin session may trigger the tick manually.
      const user = await authenticateRequest(req);
      const role = user.accountRole;
      if (role !== "super_admin" && role !== "hq_admin" && role !== "admin" && user.role !== "admin") {
        return res.status(403).json({ error: "admin-only" });
      }
      actor = `manual:${user.id}`;
    }
    if (!isDbConfigured()) return res.status(503).json({ ok: false, error: "Database is unavailable" });
    const results = await tick3h();
    return res.json({ ok: true, actor, at: new Date().toISOString(), results });
  } catch (error) {
    return res.status(500).json({ ok: false, error: error instanceof Error ? error.message : String(error) });
  }
}
