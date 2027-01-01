/**
 * Bitswaresol SMS Gateway scraper + MT SMS analytics.
 *
 * The new company portal (smsportal.bitswaresol.com:8080) has no API, so
 * this module logs in with a plain form POST (the site is server-rendered
 * HTML) and parses the MT SMS report table, one destination number at a
 * time. Same pattern as server/whitenoise.ts.
 *
 * Credentials come ONLY from environment variables — they are never stored
 * in Firestore, never saved through the app, and never returned to the
 * client:
 *   BITSWARESOL_USERNAME (default "max")
 *   BITSWARESOL_PASSWORD (required for auto-check)
 *   BITSWARESOL_BASE_URL (default https://smsportal.bitswaresol.com:8080)
 *
 * Results are aggregated only (per-number totals, per-source counts,
 * per-MNO counts). SMS message text is never returned to the client.
 */

const BS_DEFAULT_BASE = "https://smsportal.bitswaresol.com:8080";
const BS_UA =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";

export interface BsConfig {
  username: string;
  hasPassword: boolean;
  baseUrl: string;
}

export function getBitswaresolConfig(): BsConfig {
  return {
    username: process.env.BITSWARESOL_USERNAME?.trim() || "max",
    hasPassword: Boolean(process.env.BITSWARESOL_PASSWORD?.trim()),
    baseUrl: process.env.BITSWARESOL_BASE_URL?.trim() || BS_DEFAULT_BASE,
  };
}

/** Server-only: read the portal password from the environment. */
export function getBitswaresolPassword(): string | null {
  const password = process.env.BITSWARESOL_PASSWORD?.trim();
  return password ? password : null;
}

export interface BsSmsRecord {
  source: string;
  destination: string;
  smsTime: string;
  smsOutTime: string;
  mno: string;
  status: string;
  text: string;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Normalize a phone number to digits, in international format (no "+"). */
export function normalizeBsNumber(value: string | null | undefined): string {
  let digits = String(value ?? "").replace(/\D/g, "");
  if (digits.startsWith("00")) digits = digits.slice(2);
  if (digits.startsWith("0") && digits.length === 11) digits = "92" + digits.slice(1);
  else if (digits.length === 10 && digits.startsWith("3")) digits = "92" + digits;
  return digits;
}

type CookieJar = Record<string, string>;

function collectCookies(res: Response, jar: CookieJar): void {
  for (const c of res.headers.getSetCookie?.() ?? []) {
    const [pair] = c.split(";");
    if (!pair) continue;
    const [k, ...v] = pair.split("=");
    if (k) jar[k.trim()] = v.join("=").trim();
  }
}

function cookieHeader(jar: CookieJar): string {
  return Object.entries(jar)
    .map(([k, v]) => `${k}=${v}`)
    .join("; ");
}

/** Log in to the portal and return the session cookie header value. */
export async function bitswaresolLogin(
  baseUrl: string,
  username: string,
  password: string,
): Promise<string> {
  const jar: CookieJar = {};
  const base = baseUrl.replace(/\/$/, "");

  // Prime the session with a GET first (the login page may set a cookie).
  const prime = await fetch(`${base}/login`, {
    headers: { "User-Agent": BS_UA },
    redirect: "manual",
    signal: AbortSignal.timeout(30000),
  });
  collectCookies(prime, jar);

  const res = await fetch(`${base}/api/auth/login`, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      "User-Agent": BS_UA,
      Cookie: cookieHeader(jar),
      Referer: `${base}/login`,
      Origin: base,
    },
    body: new URLSearchParams({ login: username, password }),
    redirect: "manual",
    signal: AbortSignal.timeout(30000),
  });
  collectCookies(res, jar);

  // Verify login by fetching the MT SMS report page: it must load the
  // report (200 + "MtSms Report") instead of bouncing back to /login.
  const check = await fetch(`${base}/reports/mt-sms`, {
    headers: { "User-Agent": BS_UA, Cookie: cookieHeader(jar) },
    redirect: "manual",
    signal: AbortSignal.timeout(30000),
  });
  const html = await check.text();
  const bouncedToLogin =
    check.status === 302 || check.status === 301 || html.includes("/login") && !html.includes("MtSms Report");
  if (check.status !== 200 || bouncedToLogin || !html.includes("MtSms Report")) {
    throw new Error(
      "Bitswaresol login failed. Check BITSWARESOL_USERNAME / BITSWARESOL_PASSWORD — the portal may also be rate-limiting automated logins.",
    );
  }
  return cookieHeader(jar);
}

/** Fetch one page of the MT SMS report HTML for a destination number. */
async function fetchReportPage(
  baseUrl: string,
  cookie: string,
  params: { destination: string; dateFrom: string; dateTo: string; page: number },
): Promise<string> {
  const base = baseUrl.replace(/\/$/, "");
  const q = new URLSearchParams({
    destination: params.destination,
    dateFrom: params.dateFrom,
    dateTo: params.dateTo,
    page: String(params.page),
  });
  const res = await fetch(`${base}/reports/mt-sms?${q.toString()}`, {
    headers: { "User-Agent": BS_UA, Cookie: cookie },
    redirect: "manual",
    signal: AbortSignal.timeout(30000),
  });
  if (res.status === 302 || res.status === 301) {
    throw new Error("Bitswaresol session expired mid-check. Please run the check again.");
  }
  if (res.status !== 200) {
    throw new Error(`Bitswaresol report page returned HTTP ${res.status}`);
  }
  return res.text();
}

/** Extract the "X to Y of Z" total from the page, if present. */
function parseShowingTotal(html: string): number | null {
  const m = html.match(/(\d+)\s+to\s+(\d+)\s+of\s+(\d+)/i);
  return m ? Number(m[3]) : null;
}

function cleanCell(raw: string): string {
  return raw
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Parse SMS rows from the portal's MT SMS report table.
 * Columns: Source | Destination | Sms Time | Sms Out Time | MNO | Text.
 * The message text itself is dropped — results are aggregated only.
 * Header-aware: column positions come from the header row when present,
 * otherwise the observed positional order is used. Rows with too few
 * cells (e.g. the "Please enter the required destination number."
 * empty-state row) are skipped.
 */
export function parseMtSmsTable(html: string): BsSmsRecord[] {
  const records: BsSmsRecord[] = [];
  // Column indexes from the header row when we can find one.
  let col: { source: number; destination: number; smsTime: number; smsOutTime: number; mno: number; status: number; text: number } | null = null;

  const rowMatches = html.match(/<tr[^>]*>([\s\S]*?)<\/tr>/gi) ?? [];
  for (const rowHtml of rowMatches) {
    const cellMatches = Array.from(rowHtml.matchAll(/<(?:td|th)[^>]*>([\s\S]*?)<\/(?:td|th)>/gi));
    if (cellMatches.length === 0) continue;
    const cells = cellMatches.map((m) => cleanCell(m[1] ?? ""));
    const lower = cells.map((c) => c.toLowerCase());

    // Header row? ("Source | Destination | Sms Time | Sms Out Time | MNO | Text")
    const sourceIdx = lower.findIndex((c) => c === "source");
    const destIdx = lower.findIndex((c) => c === "destination" || c === "to");
    if (sourceIdx >= 0 && destIdx >= 0) {
      const find = (...names: string[]) => lower.findIndex((c) => names.includes(c));
      col = {
        source: sourceIdx,
        destination: destIdx,
        smsTime: find("sms time", "time sent", "sent"),
        smsOutTime: find("sms out time", "out time", "time received", "received"),
        mno: find("mno", "operator", "network"),
        status: find("sms status", "status", "delivery status"),
        text: find("text", "message", "sms text"),
      };
      if (col.smsTime < 0) col.smsTime = 2;
      if (col.smsOutTime < 0) col.smsOutTime = 3;
      if (col.mno < 0) col.mno = 4;
      continue;
    }

    const c = col ?? { source: 0, destination: 1, smsTime: 2, smsOutTime: 3, mno: 4, status: -1, text: 5 };
    const maxIdx = Math.max(c.source, c.destination, c.smsTime, c.smsOutTime, c.mno);
    if (cells.length <= maxIdx) continue;
    const destination = cells[c.destination] ?? "";
    // Destinations are digits-only on this portal, so any non-numeric
    // cell here is the empty-state message or a header — skip it.
    if (!/^\d+$/.test(destination)) continue;
    records.push({
      source: cells[c.source] ?? "",
      destination,
      smsTime: cells[c.smsTime] ?? "",
      smsOutTime: cells[c.smsOutTime] ?? "",
      mno: cells[c.mno] ?? "",
      status: c.status >= 0 ? (cells[c.status] ?? "") : "",
      text: c.text >= 0 ? (cells[c.text] ?? "") : "",
    });
  }
  return records;
}

/**
 * Parse a portal Sms Time to UTC milliseconds.
 * PROVEN 2026-12-03 (live portal read in the browser + company export):
 * the HTML table shows "DD-MM-YYYY HH:MM:SS" in PKT (UTC+5) — e.g.
 * number 22248654486 shows "02-12-2026 02:32:55" while the same rows'
 * export serials are UTC 2026-12-01 21:32:55. So a displayed
 * DD-MM-YYYY time is PKT and is shifted -5h to UTC. The earlier
 * YYYY-MM-DD-as-UTC assumption was wrong (it made the UTC filter a
 * no-op: every real time failed to parse, fail-open kept everything,
 * and the 2026-12-03 UTC check returned PKT-day sums). The YYYY-MM-DD
 * form is kept only for fixtures/tests and is read as UTC.
 * Returns null when the value does not parse.
 */
export function parseSmsTimeUtc(value: string): number | null {
  const v = value.trim();
  // Real portal format: "02-12-2026 02:32:55", displayed in PKT.
  const ddmmyyyy = /^(\d{2})-(\d{2})-(\d{4})[ T](\d{2}):(\d{2})(?::(\d{2}))?/.exec(v);
  if (ddmmyyyy) {
    const utc = Date.UTC(+ddmmyyyy[3], +ddmmyyyy[2] - 1, +ddmmyyyy[1], +ddmmyyyy[4], +ddmmyyyy[5], +(ddmmyyyy[6] ?? 0));
    return utc - 5 * 60 * 60 * 1000;
  }
  const yyyymmdd = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/.exec(v);
  if (!yyyymmdd) return null;
  return Date.UTC(+yyyymmdd[1], +yyyymmdd[2] - 1, +yyyymmdd[3], +yyyymmdd[4], +yyyymmdd[5], +(yyyymmdd[6] ?? 0));
}

/**
 * Keep only the records whose Sms Time falls in the UTC calendar days
 * [dateFrom 00:00 UTC, dateTo+1 00:00 UTC). Records with an unparseable
 * time are kept (fail open — they were fetched for these dates).
 */
export function filterRecordsToUtcDays(
  records: BsSmsRecord[],
  dateFrom: string,
  dateTo: string,
): BsSmsRecord[] {
  const start = Date.parse(`${dateFrom}T00:00:00Z`);
  const end = Date.parse(`${dateTo}T00:00:00Z`) + 24 * 60 * 60 * 1000;
  return records.filter((r) => {
    const t = parseSmsTimeUtc(r.smsTime);
    return t === null || (t >= start && t < end);
  });
}

export interface BsCheckOptions {
  dateFrom: string;
  dateTo: string;
  numbers: string[];
  /**
   * When true, treat the requested range as UTC calendar days. The portal
   * filters its dates in PKT (UTC+5) — its "Dec 1" is Nov 30 19:00 UTC to
   * Dec 1 19:00 UTC — so a UTC day (05:00–05:00 PKT) straddles two portal
   * days. We fetch the overlapping portal days and keep only the records
   * inside the UTC day(s).
   */
  utcDays?: boolean;
  /**
   * When set (0–23), split the fetched records by PKT time of day:
   * the main result covers [splitHourPkt:00, 24:00) PKT and the
   * `perNumberBefore` / `smsCountBefore` fields cover
   * [00:00, splitHourPkt:00) PKT. Used for the 05:00–24:00 PKT
   * reporting day (Fahad, 2026-12-15): the 00:00–05:00 portion is
   * reported in chat text only, never added to the report/pivot.
   */
  splitHourPkt?: number;
}

/**
 * Keep only the records whose Sms Time falls in [startMs, endMs).
 * Unlike filterRecordsToUtcDays, records with an unparseable time are
 * DROPPED — for a short rolling window (e.g. 3 hours) a time we cannot
 * place must not be counted as inside the window.
 */
export function filterRecordsToWindow(records: BsSmsRecord[], startMs: number, endMs: number): BsSmsRecord[] {
  return records.filter((r) => {
    const t = parseSmsTimeUtc(r.smsTime);
    return t !== null && t >= startMs && t < endMs;
  });
}

/**
 * Split records by PKT time of day at `splitHour` (0–23): `before`
 * holds [00:00, splitHour:00) PKT, `after` holds [splitHour:00, 24:00)
 * PKT. Records with an unparseable time go to `after` (fail open, like
 * filterRecordsToUtcDays) so before + after always equals the full
 * fetched set — portal times parse in practice, so this is a no-op
 * safety net, not an expected path.
 */
export function splitRecordsByPktHour(
  records: BsSmsRecord[],
  splitHour: number,
): { before: BsSmsRecord[]; after: BsSmsRecord[] } {
  const before: BsSmsRecord[] = [];
  const after: BsSmsRecord[] = [];
  for (const r of records) {
    const t = parseSmsTimeUtc(r.smsTime);
    if (t === null) {
      after.push(r);
      continue;
    }
    const pktHour = new Date(t + 5 * 60 * 60 * 1000).getUTCHours();
    (pktHour < splitHour ? before : after).push(r);
  }
  return { before, after };
}

export interface BsCheckResult {
  perNumber: Array<{
    number: string;
    total: number;
    bySource: Array<{ app: string; count: number }>;
    byMno: Array<{ mno: string; count: number }>;
  }>;
  appUsage: Array<{ app: string; count: number }>;
  mnoUsage: Array<{ mno: string; count: number }>;
  smsCount: number;
  checkedNumbers: number;
  skippedNumbers: number;
  /** Present only when splitHourPkt was requested: the [00:00, split) PKT portion. */
  perNumberBefore?: Array<{
    number: string;
    total: number;
    bySource: Array<{ app: string; count: number }>;
    byMno: Array<{ mno: string; count: number }>;
  }>;
  smsCountBefore?: number;
}

/**
 * Aggregate fetched records against the requested numbers. Message text
 * is never part of the output — only counts per source (application)
 * and per MNO (operator).
 */
export function analyzeBsSms(
  numbers: string[],
  records: BsSmsRecord[],
): Omit<BsCheckResult, "smsCount" | "checkedNumbers" | "skippedNumbers"> {
  const byNumber = new Map<string, BsSmsRecord[]>();
  for (const r of records) {
    const key = normalizeBsNumber(r.destination);
    if (!key) continue;
    const list = byNumber.get(key) ?? [];
    list.push(r);
    byNumber.set(key, list);
  }

  const countBy = (recs: BsSmsRecord[], pick: (r: BsSmsRecord) => string) => {
    const map = new Map<string, number>();
    for (const r of recs) {
      const v = pick(r).trim() || "Unknown";
      map.set(v, (map.get(v) ?? 0) + 1);
    }
    return Array.from(map.entries())
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => b.count - a.count);
  };

  const perNumber = numbers.map((number) => {
    const recs = byNumber.get(normalizeBsNumber(number)) ?? [];
    return {
      number,
      total: recs.length,
      bySource: countBy(recs, (r) => r.source).map(({ name, count }) => ({ app: name, count })),
      byMno: countBy(recs, (r) => r.mno).map(({ name, count }) => ({ mno: name, count })),
    };
  });

  return {
    perNumber,
    appUsage: countBy(records, (r) => r.source).map(({ name, count }) => ({ app: name, count })),
    mnoUsage: countBy(records, (r) => r.mno).map(({ name, count }) => ({ mno: name, count })),
  };
}

/**
 * Paging decision for one number's report: keep fetching while the page
 * had rows and we still haven't collected THIS number's stated total.
 * NOTE (2026-12-03): the old loop compared the GLOBAL collected count
 * against the current number's total, so once a few numbers had been
 * checked, every later number stopped after page 0 (its rows capped at
 * ~one page). That is why the Dec 1 portal check showed 635 while the
 * company's own download showed 1066. `collected` here must always be
 * the count for this one number, never the global total.
 */
export function shouldFetchNextPage(
  recsLength: number,
  total: number | null,
  collectedForNumber: number,
): boolean {
  if (recsLength === 0) return false;
  if (total !== null && collectedForNumber >= total) return false;
  return true;
}

/**
 * Log in once, then fetch the raw MT SMS records for the given numbers
 * and portal date range (portal PKT days). Records are deduplicated.
 * This is the shared fetcher behind both fetchBitswaresolSms (daily
 * checks, which aggregate afterwards) and the 3-hourly job (which
 * filters the records to its rolling window first).
 */
export async function fetchBsRecords(
  username: string,
  password: string,
  opts: BsCheckOptions,
  baseUrl: string = BS_DEFAULT_BASE,
): Promise<{ records: BsSmsRecord[]; checkedNumbers: number; skippedNumbers: number }> {
  const cookie = await bitswaresolLogin(baseUrl, username, password);

  // Normalize + dedupe the requested numbers; drop anything unusable.
  const seen = new Set<string>();
  const numbers: string[] = [];
  let skipped = 0;
  for (const raw of opts.numbers) {
    const n = normalizeBsNumber(raw);
    if (n.length < 7 || n.length > 15 || seen.has(n)) {
      skipped++;
      continue;
    }
    seen.add(n);
    numbers.push(n);
  }

  const all: BsSmsRecord[] = [];
  const seenRecords = new Set<string>();
  const push = (recs: BsSmsRecord[]) => {
    for (const r of recs) {
      const key = `${normalizeBsNumber(r.destination)}|${r.smsTime}|${r.smsOutTime}|${r.source}`;
      if (seenRecords.has(key)) continue;
      seenRecords.add(key);
      all.push(r);
    }
  };

  // Per-number queries (exact match on the portal side), small
  // concurrency with a delay between requests so we don't hammer it.
  // In UTC-day mode the portal's PKT days are fetched one day past the
  // requested end, because a UTC day ends 05:00 PKT the next day.
  const fetchTo = opts.utcDays
    ? new Date(Date.parse(`${opts.dateTo}T00:00:00Z`) + 24 * 60 * 60 * 1000)
        .toISOString()
        .slice(0, 10)
    : opts.dateTo;
  const queue = [...numbers];
  const workers = Array.from({ length: 4 }, async () => {
    while (queue.length) {
      const num = queue.shift()!;
      let page = 0;
      let numCollected = 0;
      for (;;) {
        const html = await fetchReportPage(baseUrl, cookie, {
          destination: num,
          dateFrom: opts.dateFrom,
          dateTo: fetchTo,
          page,
        });
        const recs = parseMtSmsTable(html);
        const before = all.length;
        push(recs);
        // push() dedupes by destination, so the delta is this number's.
        numCollected += all.length - before;
        const total = parseShowingTotal(html);
        if (!shouldFetchNextPage(recs.length, total, numCollected)) break;
        page++;
        if (page > 50) break;
        await sleep(300);
      }
      await sleep(300);
    }
  });
  await Promise.all(workers);

  return { records: all, checkedNumbers: numbers.length, skippedNumbers: skipped };
}

/**
 * Log in once, then check each destination number against the portal's
 * MT SMS report for the date range. Returns aggregated results only.
 */
export async function fetchBitswaresolSms(
  username: string,
  password: string,
  opts: BsCheckOptions,
  baseUrl: string = BS_DEFAULT_BASE,
): Promise<BsCheckResult> {
  const { records: all, checkedNumbers, skippedNumbers } = await fetchBsRecords(username, password, opts, baseUrl);
  const numbers = Array.from(new Set(opts.numbers.map((n) => normalizeBsNumber(n)).filter(Boolean)));

  // In UTC-day mode, trim the fetched portal days down to the requested
  // UTC calendar days (05:00–05:00 PKT).
  const records = opts.utcDays
    ? filterRecordsToUtcDays(all, opts.dateFrom, opts.dateTo)
    : all;

  // Optional PKT time-of-day split (reporting day 05:00–24:00 PKT):
  // main result is [splitHour, 24:00), perNumberBefore is [00:00, splitHour).
  if (opts.splitHourPkt !== undefined) {
    const { before, after } = splitRecordsByPktHour(records, opts.splitHourPkt);
    const analysis = analyzeBsSms(numbers, after);
    const beforeAnalysis = analyzeBsSms(numbers, before);
    return {
      ...analysis,
      smsCount: after.length,
      checkedNumbers,
      skippedNumbers,
      perNumberBefore: beforeAnalysis.perNumber,
      smsCountBefore: before.length,
    };
  }

  const analysis = analyzeBsSms(numbers, records);
  return {
    ...analysis,
    smsCount: records.length,
    checkedNumbers,
    skippedNumbers,
  };
}
