/**
 * Portal Reports — shared logic for the super-admin-only daily OTP
 * reports from the three portals (Whitenoise, MAX/Bitswaresol, SuperX).
 *
 * Flow: the admin uploads a numbers sheet on the Portal Reports page,
 * assigns tester / team leader per number, and presses "Make today's
 * report from portal". The server checks every number on that portal
 * for TODAY (the PKT day) and saves one report record per (portal,
 * date, period) — see savePortalReport in server/db.ts for the
 * re-check rule: re-checking the same day replaces only that day's
 * report, past days are never touched.
 *
 * `period` is "day" for now; the record is designed so hourly reports
 * can be added later (period "hour") without changing the shape.
 * No cron or hourly job is built in this phase.
 *
 * Message text is never returned or stored — only counts per number,
 * per tester, and per application.
 */

import { analyzeBsSms, fetchBitswaresolSms, fetchBsRecords, filterRecordsToWindow, getBitswaresolConfig, getBitswaresolPassword, normalizeBsNumber } from "./bitswaresol";
import { deletePortalReport, getPortalActiveSheet, getPortalReport, getPortalReportJob, insertPortalReportJob, listPortalReportJobs, listPortalReports, savePortalActiveSheet, savePortalReport, updatePortalReportJob, type PortalActiveSheet, type PortalReport, type PortalReportJob, type PortalReportNumberRow } from "./db";
import { analyzeSxSms, fetchSuperxRecords, fetchSuperxSms, getSuperxApiKey, getSuperxConfig, normalizeSxNumber } from "./superx";
import { analyzeOtp, fetchWhitenoiseSms, parseWnTimeUtc, wnPktDayRange, wnRangeEnd, wnRangeStart } from "./whitenoise";

export type PortalId = PortalReport["portal"];

export const PORTALS: Array<{ id: PortalId; label: string }> = [
  { id: "whitenoise", label: "Whitenoise" },
  { id: "max", label: "MAX (Bitswaresol)" },
  { id: "superx", label: "SuperX" },
];

/** Today's date in PKT (UTC+5, no DST) as YYYY-MM-DD. The server runs on UTC, so a plain toISOString would be a day off after 19:00 UTC. */
export function pktToday(now = new Date()): string {
  return new Date(now.getTime() + 5 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

/** Display form of a tester name: trimmed, first letter capitalised. Used to merge "khan" and "Khan" into one tester, as in the chat reports. */
export function displayTesterName(name: string): string {
  const trimmed = name.trim();
  return trimmed ? trimmed[0]!.toUpperCase() + trimmed.slice(1) : trimmed;
}

export interface ReportInputRow {
  number: string;
  tester: string;
  teamLeader: string;
}

/** Dedupe input rows by normalized number (first-seen assignment wins). */
export function dedupeReportRows(rows: ReportInputRow[]): ReportInputRow[] {
  const seen = new Set<string>();
  const out: ReportInputRow[] = [];
  for (const r of rows) {
    const key = r.number.replace(/\D/g, "");
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(r);
  }
  return out;
}

/**
 * Build a report record from per-number check results. Pure function.
 * Tester totals merge case-insensitively ("khan" + "Khan" = "Khan");
 * numbers with no tester go to noTesterTotal (never shown as a tester
 * row — the chat reports keep them in text only, same rule here).
 * grandTotal counts every SMS, including no-tester numbers.
 *
 * `includeTesterApps` adds the per-tester application breakdown
 * (each tester's apps with counts). That breakdown belongs ONLY in the
 * automatic 3-hourly report — the daily report must never include it,
 * so the daily path does not pass this option.
 */
export function buildPortalReport(
  portal: PortalId,
  date: string,
  sheetName: string,
  rows: PortalReportNumberRow[],
  opts?: { period?: "day" | "3h"; includeTesterApps?: boolean; windowStart?: string; windowEnd?: string },
): Omit<PortalReport, "id" | "createdAt" | "updatedAt"> {
  const perTesterMap = new Map<string, { tester: string; teamLeader: string; total: number }>();
  const perTesterAppsMap = new Map<string, { tester: string; apps: Map<string, number> }>();
  const perAppMap = new Map<string, number>();
  let noTesterTotal = 0;
  let grandTotal = 0;

  for (const r of rows) {
    grandTotal += r.total;
    for (const a of r.byApp) {
      perAppMap.set(a.app, (perAppMap.get(a.app) ?? 0) + a.count);
    }
    const tester = r.tester.trim();
    if (!tester) {
      noTesterTotal += r.total;
      continue;
    }
    const key = tester.toLowerCase();
    const existing = perTesterMap.get(key);
    if (existing) {
      existing.total += r.total;
      if (!existing.teamLeader && r.teamLeader.trim()) existing.teamLeader = r.teamLeader.trim();
    } else {
      perTesterMap.set(key, { tester: displayTesterName(tester), teamLeader: r.teamLeader.trim(), total: r.total });
    }
    if (opts?.includeTesterApps) {
      let apps = perTesterAppsMap.get(key);
      if (!apps) {
        apps = { tester: displayTesterName(tester), apps: new Map() };
        perTesterAppsMap.set(key, apps);
      }
      for (const a of r.byApp) apps.apps.set(a.app, (apps.apps.get(a.app) ?? 0) + a.count);
    }
  }

  const perNumber = [...rows].sort((a, b) => b.total - a.total || a.number.localeCompare(b.number));
  const period = opts?.period ?? "day";
  return {
    portal,
    date,
    period,
    ...(period === "3h" ? { windowStart: opts?.windowStart, windowEnd: opts?.windowEnd } : {}),
    sheetName,
    numbersChecked: rows.length,
    perTester: Array.from(perTesterMap.values()).sort((a, b) => b.total - a.total || a.tester.localeCompare(b.tester)),
    ...(opts?.includeTesterApps
      ? {
          perTesterApps: Array.from(perTesterAppsMap.values())
            .map(({ tester, apps }) => ({
              tester,
              apps: Array.from(apps.entries())
                .map(([app, count]) => ({ app, count }))
                .sort((a, b) => b.count - a.count),
            }))
            .sort((a, b) => {
              const ta = perTesterMap.get(a.tester.toLowerCase())?.total ?? 0;
              const tb = perTesterMap.get(b.tester.toLowerCase())?.total ?? 0;
              return tb - ta || a.tester.localeCompare(b.tester);
            }),
        }
      : {}),
    perApp: Array.from(perAppMap.entries())
      .map(([app, count]) => ({ app, count }))
      .sort((a, b) => b.count - a.count),
    noTesterTotal,
    grandTotal,
    perNumber,
  };
}

/** Config status per portal, for the page's "Configured / Not configured" badges. Never includes a secret. */
export function getPortalReportsConfig(): Record<PortalId, { configured: boolean; detail: string }> {
  const max = getBitswaresolConfig();
  const superx = getSuperxConfig();
  const wnEmail = process.env.WHITENOISE_EMAIL?.trim();
  const wnPassword = process.env.WHITENOISE_PASSWORD?.trim();
  return {
    whitenoise: {
      configured: Boolean(wnEmail && wnPassword),
      detail: wnEmail ? `Configured (${wnEmail})` : "Not configured",
    },
    max: {
      configured: max.hasPassword,
      detail: max.hasPassword ? `Configured (${max.username})` : "Not configured",
    },
    superx: {
      configured: superx.hasApiKey,
      detail: superx.hasApiKey ? `Configured (${superx.baseUrl})` : "Not configured",
    },
  };
}

export interface PortalCheckRun {
  rows: PortalReportNumberRow[];
  checkedNumbers: number;
  skippedNumbers: number;
}

/**
 * Check one PKT day on one portal for the given numbers and return
 * per-number rows with tester/team-leader assignments attached.
 *
 * Whitenoise credentials come from WHITENOISE_EMAIL /
 * WHITENOISE_PASSWORD env vars only (the portal's own page keeps its
 * older Firestore-stored credentials untouched — that storage is a
 * separate known issue, not reused here).
 */
export async function runPortalCheck(
  portal: PortalId,
  date: string,
  inputRows: ReportInputRow[],
): Promise<PortalCheckRun> {
  const rows = dedupeReportRows(inputRows);
  if (portal === "max") {
    const config = getBitswaresolConfig();
    const password = getBitswaresolPassword();
    if (!password) {
      throw new Error("Bitswaresol password is not configured. Add BITSWARESOL_PASSWORD in Vercel → Settings → Environment Variables (Production), then redeploy.");
    }
    const result = await fetchBitswaresolSms(
      config.username,
      password,
      { dateFrom: date, dateTo: date, numbers: rows.map((r) => r.number) },
      config.baseUrl,
    );
    const byNumber = new Map(result.perNumber.map((p) => [normalizeBsNumber(p.number), p]));
    return {
      rows: rows.map((r) => {
        const found = byNumber.get(normalizeBsNumber(r.number));
        return {
          number: r.number.replace(/\D/g, ""),
          tester: r.tester,
          teamLeader: r.teamLeader,
          total: found?.total ?? 0,
          byApp: (found?.bySource ?? []).map((a) => ({ app: a.app, count: a.count })),
        };
      }),
      checkedNumbers: result.checkedNumbers,
      skippedNumbers: result.skippedNumbers,
    };
  }

  if (portal === "whitenoise") {
    const email = process.env.WHITENOISE_EMAIL?.trim();
    const password = process.env.WHITENOISE_PASSWORD?.trim();
    if (!email || !password) {
      throw new Error("Whitenoise credentials are not configured. Add WHITENOISE_EMAIL and WHITENOISE_PASSWORD in Vercel → Settings → Environment Variables (Production), then redeploy.");
    }
    const range = wnPktDayRange(date);
    const sms = await fetchWhitenoiseSms(email, password, {
      dateFrom: range.dateFrom,
      dateTo: range.dateTo,
      numbers: rows.map((r) => r.number),
    });
    const analysis = analyzeOtp(
      rows.map((r) => ({ tester: r.tester, teamLeader: r.teamLeader, number: r.number })),
      sms,
    );
    return {
      rows: analysis.perNumber.map((p) => ({
        number: p.number.replace(/\D/g, ""),
        tester: p.tester,
        teamLeader: p.teamLeader,
        total: p.total,
        byApp: p.byApp,
      })),
      checkedNumbers: rows.length,
      skippedNumbers: 0,
    };
  }

  // superx
  const apiKey = getSuperxApiKey();
  if (!apiKey) {
    throw new Error("SuperX API key is not configured. Add SUPERX_API_KEY in Vercel → Settings → Environment Variables (Production), then redeploy.");
  }
  const config = getSuperxConfig();
  const result = await fetchSuperxSms(apiKey, rows.map((r) => r.number), date, config.baseUrl);
  const byNumber = new Map(result.perNumber.map((p) => [normalizeSxNumber(p.number), p]));
  return {
    rows: rows.map((r) => {
      const found = byNumber.get(normalizeSxNumber(r.number));
      return {
        number: r.number.replace(/\D/g, ""),
        tester: r.tester,
        teamLeader: r.teamLeader,
        total: found?.total ?? 0,
        byApp: (found?.bySource ?? []).map((a) => ({ app: a.app, count: a.count })),
      };
    }),
    checkedNumbers: result.checkedNumbers,
    skippedNumbers: result.skippedNumbers,
  };
}

export { deletePortalReport, getPortalReport, listPortalReports, savePortalReport };
export type { PortalReport, PortalReportNumberRow };

// ---------------------------------------------------------------------------
// Automatic 3-hourly reports
//
// Every 3 hours, each portal's ACTIVE sheet (the latest sheet the admin
// uploaded, or used for a daily report) is checked for the last 3 hours
// — a rolling window from the run time, filtered by each SMS row's own
// timestamp. The report answers "is the team actually working": per
// tester their OTP total in the window, and under each tester the
// applications they used with counts. That per-tester application
// breakdown exists ONLY in 3h reports (buildPortalReport with
// includeTesterApps); the daily report never includes it.
//
// A full sheet (~2600 numbers) takes ~6-7 minutes through a portal,
// which does not fit in a single serverless invocation. The ticker
// (Vercel cron, every 10 minutes — see server/portalJobs.ts) therefore
// processes each run in small chunks and stores progress in Firestore
// (portal_report_jobs); every tick resumes where the last one stopped.
// One tick advances each portal's job while its time budget lasts.
// ---------------------------------------------------------------------------

export const THREE_HOURS_MS = 3 * 60 * 60 * 1000;
export const CHUNK_SIZE = 50;

/** PKT date (YYYY-MM-DD) of an epoch-ms timestamp. */
export function pktDateOf(timeMs: number): string {
  return new Date(timeMs + 5 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

/** The rolling 3-hour window ending at `now`: [now-3h, now). */
export function plan3hWindow(now = new Date()): { windowStart: Date; windowEnd: Date } {
  return { windowStart: new Date(now.getTime() - THREE_HOURS_MS), windowEnd: now };
}

/** PKT calendar dates (YYYY-MM-DD) overlapped by [startMs, endMs) — the portal days a windowed fetch must cover. */
export function pktDaysInWindow(startMs: number, endMs: number): string[] {
  const days: string[] = [];
  const startDay = pktDateOf(startMs);
  const endDay = pktDateOf(endMs - 1);
  let d = startDay;
  while (d <= endDay) {
    days.push(d);
    d = new Date(Date.parse(`${d}T00:00:00Z`) + 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  }
  return days;
}

/** One compact job result row: [number, tester, teamLeader, total, "APP xN, APP xN"]. */
export function compactJobResult(row: PortalReportNumberRow): string[] {
  return [
    row.number,
    row.tester,
    row.teamLeader,
    String(row.total),
    row.byApp.map((a) => `${a.app} x${a.count}`).join(", "),
  ];
}

export function expandJobResults(results: string[][]): PortalReportNumberRow[] {
  return results.map(([number, tester, teamLeader, total, apps]) => ({
    number: number ?? "",
    tester: tester ?? "",
    teamLeader: teamLeader ?? "",
    total: Number(total ?? 0) || 0,
    byApp: String(apps ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
      .map((s) => {
        const m = /^(.*) x(\d+)$/.exec(s);
        return m ? { app: m[1]!, count: Number(m[2]) } : { app: s, count: 0 };
      })
      .filter((a) => a.count > 0),
  }));
}

/**
 * Fetch one chunk of numbers on one portal for a 3-hour window and
 * return per-number rows, window-filtered by each record's own
 * timestamp. Records whose timestamp cannot be placed in the window
 * are dropped (they cannot be proven to be inside it).
 * Throws the same "not configured" errors as the daily check when the
 * portal has no credentials.
 */
export async function fetch3hChunk(
  portal: PortalId,
  rows: ReportInputRow[],
  startMs: number,
  endMs: number,
): Promise<PortalReportNumberRow[]> {
  const numbers = rows.map((r) => r.number);
  const byAssignment = new Map(rows.map((r) => [r.number.replace(/\D/g, ""), r]));
  const attach = (
    perNumber: Array<{ number: string; total: number; bySource: Array<{ app: string; count: number }> }>,
  ): PortalReportNumberRow[] =>
    perNumber.map((p) => {
      const a = byAssignment.get(p.number.replace(/\D/g, ""));
      return {
        number: p.number.replace(/\D/g, ""),
        tester: a?.tester ?? "",
        teamLeader: a?.teamLeader ?? "",
        total: p.total,
        byApp: p.bySource.map((s) => ({ app: s.app, count: s.count })),
      };
    });

  if (portal === "max") {
    const config = getBitswaresolConfig();
    const password = getBitswaresolPassword();
    if (!password) {
      throw new Error("Bitswaresol password is not configured. Add BITSWARESOL_PASSWORD in Vercel → Settings → Environment Variables (Production), then redeploy.");
    }
    const days = pktDaysInWindow(startMs, endMs);
    const { records } = await fetchBsRecords(
      config.username,
      password,
      { dateFrom: days[0]!, dateTo: days[days.length - 1]!, numbers },
      config.baseUrl,
    );
    const inWindow = filterRecordsToWindow(records, startMs, endMs);
    const clean = Array.from(new Set(numbers.map((n) => normalizeBsNumber(n)).filter(Boolean)));
    return attach(analyzeBsSms(clean, inWindow).perNumber);
  }

  if (portal === "whitenoise") {
    const email = process.env.WHITENOISE_EMAIL?.trim();
    const password = process.env.WHITENOISE_PASSWORD?.trim();
    if (!email || !password) {
      throw new Error("Whitenoise credentials are not configured. Add WHITENOISE_EMAIL and WHITENOISE_PASSWORD in Vercel → Settings → Environment Variables (Production), then redeploy.");
    }
    const from = new Date(startMs).toISOString().slice(0, 10);
    const to = new Date(endMs).toISOString().slice(0, 10);
    const sms = await fetchWhitenoiseSms(email, password, {
      dateFrom: wnRangeStart(from),
      dateTo: wnRangeEnd(to),
      numbers,
    });
    const inWindow = sms.filter((r) => {
      const t = parseWnTimeUtc(r.timeReceived) ?? parseWnTimeUtc(r.timeSent);
      return t !== null && t >= startMs && t < endMs;
    });
    const analysis = analyzeOtp(
      rows.map((r) => ({ tester: r.tester, teamLeader: r.teamLeader, number: r.number })),
      inWindow,
    );
    return analysis.perNumber.map((p) => ({
      number: p.number.replace(/\D/g, ""),
      tester: p.tester,
      teamLeader: p.teamLeader,
      total: p.total,
      byApp: p.byApp,
    }));
  }

  // superx
  const apiKey = getSuperxApiKey();
  if (!apiKey) {
    throw new Error("SuperX API key is not configured. Add SUPERX_API_KEY in Vercel → Settings → Environment Variables (Production), then redeploy.");
  }
  const config = getSuperxConfig();
  const { records } = await fetchSuperxRecords(apiKey, numbers, config.baseUrl);
  const inWindow = records.filter((r) => r.timeMs !== null && r.timeMs >= startMs && r.timeMs < endMs);
  const clean = Array.from(new Set(numbers.map((n) => normalizeSxNumber(n)).filter(Boolean)));
  return attach(analyzeSxSms(clean, inWindow).perNumber);
}

/** Start a 3-hour run for a portal from its active sheet. */
export async function start3hJob(portal: PortalId, sheet: PortalActiveSheet, now = new Date()): Promise<PortalReportJob> {
  const { windowStart, windowEnd } = plan3hWindow(now);
  const rows = dedupeReportRows(sheet.rows);
  return insertPortalReportJob({
    portal,
    date: pktDateOf(windowEnd.getTime()),
    period: "3h",
    windowStart: windowStart.toISOString(),
    windowEnd: windowEnd.toISOString(),
    sheetName: sheet.sheetName,
    sheetRows: rows,
    totalNumbers: rows.length,
    processedNumbers: 0,
    status: "running",
    results: [],
  });
}

/**
 * Process the next chunk of one running job (default 50 numbers). When
 * the last chunk finishes, the 3h report is built (with the per-tester
 * application breakdown) and saved, and the job is marked done. A
 * fetch failure marks the job failed with the error message — the next
 * window starts a fresh job instead of retrying this one forever.
 */
export async function process3hChunk(
  jobId: number,
  chunkSize = CHUNK_SIZE,
): Promise<{ job: PortalReportJob; report?: PortalReport }> {
  const job = await getPortalReportJob(jobId);
  if (!job) throw new Error("3-hour job not found");
  if (job.status !== "running") return { job };
  const rows = job.sheetRows.slice(job.processedNumbers, job.processedNumbers + chunkSize);
  const startMs = Date.parse(job.windowStart);
  const endMs = Date.parse(job.windowEnd);
  let chunk: PortalReportNumberRow[];
  try {
    chunk = await fetch3hChunk(job.portal, rows, startMs, endMs);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await updatePortalReportJob(job.id, { status: "failed", error: message });
    return { job: { ...job, status: "failed", error: message } };
  }
  const results = [...job.results, ...chunk.map(compactJobResult)];
  const processedNumbers = job.processedNumbers + rows.length;
  if (processedNumbers >= job.totalNumbers) {
    const reportRows = expandJobResults(results);
    const built = buildPortalReport(job.portal, job.date, job.sheetName, reportRows, {
      period: "3h",
      includeTesterApps: true,
      windowStart: job.windowStart,
      windowEnd: job.windowEnd,
    });
    const saved = await savePortalReport(built);
    await updatePortalReportJob(job.id, { status: "done", processedNumbers, results, reportId: saved.id });
    return { job: { ...job, status: "done", processedNumbers, results, reportId: saved.id }, report: saved };
  }
  await updatePortalReportJob(job.id, { processedNumbers, results });
  return { job: { ...job, processedNumbers, results } };
}

export interface Tick3hResult {
  portal: PortalId;
  action: "skipped-no-sheet" | "started" | "advanced" | "done" | "failed" | "waiting";
  jobId?: number;
  processedNumbers?: number;
  totalNumbers?: number;
  reportId?: number;
  windowStart?: string;
  windowEnd?: string;
  error?: string;
}

/**
 * One ticker pass (called by the Vercel cron every 10 minutes and by
 * the admin's manual "run now"). For each portal with an active sheet:
 * resume its running job, or start a new 3-hour window when the last
 * window ended at least 3 hours ago (windows tile without gaps: a new
 * window starts where the last one ended). Processes chunks until the
 * time budget (default 120s) runs out — the next tick resumes.
 * Portals without an active sheet are skipped.
 */
export async function tick3h(now = new Date(), budgetMs = 120_000): Promise<Tick3hResult[]> {
  const deadline = Date.now() + budgetMs;
  const results: Tick3hResult[] = [];
  for (const { id: portal } of PORTALS) {
    if (Date.now() >= deadline && results.length > 0) {
      results.push({ portal, action: "waiting" });
      continue;
    }
    const sheet = await getPortalActiveSheet(portal);
    if (!sheet || !sheet.rows.length) {
      results.push({ portal, action: "skipped-no-sheet" });
      continue;
    }
    const jobs = await listPortalReportJobs(portal);
    let job = jobs.find((j) => j.status === "running");
    let started = false;
    if (!job) {
      const latest = jobs[0]; // newest first (id desc)
      const due = !latest || now.getTime() - Date.parse(latest.windowEnd) >= THREE_HOURS_MS;
      if (!due) {
        results.push({ portal, action: "waiting", jobId: latest?.id, windowStart: latest?.windowStart, windowEnd: latest?.windowEnd });
        continue;
      }
      try {
        job = await start3hJob(portal, sheet, now);
        started = true;
      } catch (error) {
        results.push({ portal, action: "failed", error: error instanceof Error ? error.message : String(error) });
        continue;
      }
    }
    let reportId: number | undefined;
    while (Date.now() < deadline) {
      const out = await process3hChunk(job.id);
      job = out.job;
      if (out.report) {
        reportId = out.report.id;
        break;
      }
      if (job.status !== "running") break;
    }
    if (job.status === "done") {
      results.push({ portal, action: "done", jobId: job.id, processedNumbers: job.processedNumbers, totalNumbers: job.totalNumbers, reportId, windowStart: job.windowStart, windowEnd: job.windowEnd });
    } else if (job.status === "failed") {
      results.push({ portal, action: "failed", jobId: job.id, processedNumbers: job.processedNumbers, totalNumbers: job.totalNumbers, error: job.error, windowStart: job.windowStart, windowEnd: job.windowEnd });
    } else {
      results.push({ portal, action: started ? "started" : "advanced", jobId: job.id, processedNumbers: job.processedNumbers, totalNumbers: job.totalNumbers, windowStart: job.windowStart, windowEnd: job.windowEnd });
    }
  }
  return results;
}

export interface Portal3hStatus {
  portal: PortalId;
  hasActiveSheet: boolean;
  sheetName: string;
  rowCount: number;
  updatedAt: string | null;
  runningJob: { id: number; processedNumbers: number; totalNumbers: number; windowStart: string; windowEnd: string } | null;
  lastJob: { id: number; status: string; windowStart: string; windowEnd: string; reportId?: number } | null;
}

/** Per-portal 3h status for the admin page: active sheet + running/latest job. */
export async function get3hStatus(): Promise<Portal3hStatus[]> {
  const out: Portal3hStatus[] = [];
  for (const { id: portal } of PORTALS) {
    const sheet = await getPortalActiveSheet(portal);
    const jobs = await listPortalReportJobs(portal);
    const running = jobs.find((j) => j.status === "running");
    const last = jobs[0];
    out.push({
      portal,
      hasActiveSheet: Boolean(sheet?.rows.length),
      sheetName: sheet?.sheetName ?? "",
      rowCount: sheet?.rows.length ?? 0,
      updatedAt: sheet ? sheet.updatedAt.toISOString() : null,
      runningJob: running
        ? { id: running.id, processedNumbers: running.processedNumbers, totalNumbers: running.totalNumbers, windowStart: running.windowStart, windowEnd: running.windowEnd }
        : null,
      lastJob: last
        ? { id: last.id, status: last.status, windowStart: last.windowStart, windowEnd: last.windowEnd, reportId: last.reportId }
        : null,
    });
  }
  return out;
}

export { getPortalActiveSheet, listPortalReportJobs, savePortalActiveSheet };
