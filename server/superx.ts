/**
 * SuperX portal ("Info-site") SMS checker.
 *
 * The SuperX portal is a React app at http://63.178.68.201 with a small
 * JSON API. It is account-scoped and single-number only — there is no
 * bulk endpoint — so a check loops over numbers one at a time, the same
 * way the Bitswaresol and Whitenoise scrapers do.
 *
 * API facts (VERIFIED live 2026-12-05, by Fahad's own check — the key
 * itself was never shared with this code):
 *   login = POST /v1/auth/login with { login, api_key } → 200
 *     {"ok":true,"api_client_id":37,"nickname":"KMT14","role":"user",...}
 *   per-request auth = X-API-Key header
 *   per-number = GET /v1/sms/last-30-sms?number=<number> (the query
 *     parameter is `number` — anything else answers 422 "Field required")
 *   an unregistered number answers HTTP 404
 *     {"detail":"Phone number is not registered for this account"} —
 *     that means 0 SMS for the number, not an error.
 *   last-30-sms has no date filter, so "today" (or a 3-hour window) is
 *   filtered here by the record timestamp, in PKT.
 *
 * Credentials come ONLY from environment variables — they are never
 * stored in Firestore, never saved through the app, and never returned
 * to the client:
 *   SUPERX_API_KEY (required for any check)
 *   SUPERX_BASE_URL (default http://63.178.68.201)
 *   SUPERX_LOGIN (default KMT14 — the account nickname for /v1/auth/login)
 *
 * The response shape is still parsed flexibly (array, or an object with
 * data/sms/messages/items/results), and each record's source,
 * destination and timestamp are read from several candidate field
 * names — the exact record field names were not part of the verified
 * check, so a shape mismatch surfaces as 0 records, never as invented
 * data.
 * Message text is never returned — only counts per source app.
 */

const SX_DEFAULT_BASE = "http://63.178.68.201";
const SX_UA =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";

export interface SxConfig {
  hasApiKey: boolean;
  baseUrl: string;
  /** Account nickname for /v1/auth/login (not a secret). */
  login: string;
}

export function getSuperxConfig(): SxConfig {
  return {
    hasApiKey: Boolean(process.env.SUPERX_API_KEY?.trim()),
    baseUrl: process.env.SUPERX_BASE_URL?.trim() || SX_DEFAULT_BASE,
    login: process.env.SUPERX_LOGIN?.trim() || "KMT14",
  };
}

/** Server-only: read the SuperX API key from the environment. */
export function getSuperxApiKey(): string | null {
  const key = process.env.SUPERX_API_KEY?.trim();
  return key ? key : null;
}

export interface SxSmsRecord {
  source: string;
  destination: string;
  /** Epoch milliseconds, or null when the record carries no usable time. */
  timeMs: number | null;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Normalize a phone number to digits only for matching. */
export function normalizeSxNumber(value: string | null | undefined): string {
  return String(value ?? "").replace(/\D/g, "");
}

/**
 * Parse one record's timestamp to epoch milliseconds. Accepts epoch
 * seconds, epoch milliseconds, and ISO/date strings. Returns null when
 * the value is missing or unparseable.
 */
export function parseSxTime(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  if (typeof value === "number" && Number.isFinite(value)) {
    // Epoch seconds (< 1e12) vs milliseconds.
    return value < 1e12 ? value * 1000 : value;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (/^\d+$/.test(trimmed)) return parseSxTime(Number(trimmed));
    const parsed = Date.parse(trimmed);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

/** True when the epoch-ms timestamp falls on the given PKT calendar day (YYYY-MM-DD). PKT is UTC+5 with no DST. */
export function isInPktDay(timeMs: number, date: string): boolean {
  return new Date(timeMs + 5 * 60 * 60 * 1000).toISOString().slice(0, 10) === date;
}

const TIME_FIELDS = ["time", "sms_time", "created_at", "date", "timestamp", "sent_at", "time_sent", "received_at"];
const SOURCE_FIELDS = ["source", "service", "app", "sender", "from"];
const DEST_FIELDS = ["destination", "phone", "number", "msisdn", "to", "mobile"];
const LIST_FIELDS = ["data", "sms", "messages", "items", "results", "records"];

/**
 * Pull the record list out of a SuperX response. Accepts a bare array or
 * an object carrying the list under data/sms/messages/items/results/
 * records. Anything else yields an empty list.
 */
export function extractSxList(payload: unknown): unknown[] {
  if (Array.isArray(payload)) return payload;
  if (payload && typeof payload === "object") {
    for (const field of LIST_FIELDS) {
      const list = (payload as Record<string, unknown>)[field];
      if (Array.isArray(list)) return list;
    }
  }
  return [];
}

function pickField(record: Record<string, unknown>, fields: string[]): unknown {
  for (const f of fields) {
    const v = record[f];
    if (v !== null && v !== undefined && v !== "") return v;
  }
  return undefined;
}

/** Normalize one raw SuperX record. Returns null when it has no destination. */
export function normalizeSxRecord(raw: unknown): SxSmsRecord | null {
  if (!raw || typeof raw !== "object") return null;
  const rec = raw as Record<string, unknown>;
  const destination = normalizeSxNumber(pickField(rec, DEST_FIELDS) as string | undefined);
  if (!destination) return null;
  const source = String(pickField(rec, SOURCE_FIELDS) ?? "Unknown").trim() || "Unknown";
  return { source, destination, timeMs: parseSxTime(pickField(rec, TIME_FIELDS)) };
}

/**
 * Parse a SuperX /v1/sms/last-30-sms response into records for one
 * number, keeping only the records that belong to the given PKT day.
 * A record with NO timestamp at all is kept (fail open — the endpoint
 * only returns recent messages); a record whose timestamp parses to a
 * different day is dropped.
 */
export function parseSuperxSms(payload: unknown, date: string): SxSmsRecord[] {
  const records: SxSmsRecord[] = [];
  for (const raw of extractSxList(payload)) {
    const rec = normalizeSxRecord(raw);
    if (!rec) continue;
    if (rec.timeMs !== null && !isInPktDay(rec.timeMs, date)) continue;
    records.push(rec);
  }
  return records;
}

export interface SxCheckResult {
  perNumber: Array<{
    number: string;
    total: number;
    bySource: Array<{ app: string; count: number }>;
  }>;
  appUsage: Array<{ app: string; count: number }>;
  smsCount: number;
  checkedNumbers: number;
  skippedNumbers: number;
}

/** Aggregate fetched records against the requested numbers (counts only). */
export function analyzeSxSms(numbers: string[], records: SxSmsRecord[]): Omit<SxCheckResult, "smsCount" | "checkedNumbers" | "skippedNumbers"> {
  const byNumber = new Map<string, SxSmsRecord[]>();
  for (const r of records) {
    const key = normalizeSxNumber(r.destination);
    if (!key) continue;
    const list = byNumber.get(key) ?? [];
    list.push(r);
    byNumber.set(key, list);
  }
  const countBy = (recs: SxSmsRecord[]) => {
    const map = new Map<string, number>();
    for (const r of recs) {
      const v = r.source.trim() || "Unknown";
      map.set(v, (map.get(v) ?? 0) + 1);
    }
    return Array.from(map.entries())
      .map(([app, count]) => ({ app, count }))
      .sort((a, b) => b.count - a.count);
  };
  return {
    perNumber: numbers.map((number) => {
      const recs = byNumber.get(normalizeSxNumber(number)) ?? [];
      return { number, total: recs.length, bySource: countBy(recs) };
    }),
    appUsage: countBy(records),
  };
}

/**
 * Fetch the last 30 SMS for each number from SuperX, with no date
 * filter. Single-number endpoint only — one request per number, small
 * concurrency, with a delay so the portal is not hammered.
 * A 404 for a number means "not registered for this account" — that
 * number simply has 0 SMS (verified 2026-12-05), it is not an error.
 * A 422 means the query parameter was wrong (the portal requires
 * `number`); a 401/403 means the API key was rejected.
 */
export async function fetchSuperxRecords(
  apiKey: string,
  numbers: string[],
  baseUrl: string = SX_DEFAULT_BASE,
): Promise<{ records: SxSmsRecord[]; checkedNumbers: number; skippedNumbers: number }> {
  const base = baseUrl.replace(/\/$/, "");

  // Normalize + dedupe the requested numbers; drop anything unusable.
  const seen = new Set<string>();
  const clean: string[] = [];
  let skipped = 0;
  for (const raw of numbers) {
    const n = normalizeSxNumber(raw);
    if (n.length < 7 || n.length > 15 || seen.has(n)) {
      skipped++;
      continue;
    }
    seen.add(n);
    clean.push(n);
  }

  const all: SxSmsRecord[] = [];
  const seenRecords = new Set<string>();
  const queue = [...clean];
  const workers = Array.from({ length: 4 }, async () => {
    while (queue.length) {
      const num = queue.shift()!;
      const res = await fetch(
        `${base}/v1/sms/last-30-sms?${new URLSearchParams({ number: num }).toString()}`,
        { headers: { "User-Agent": SX_UA, "X-API-Key": apiKey }, signal: AbortSignal.timeout(30000) },
      );
      if (res.status === 401 || res.status === 403) {
        throw new Error("SuperX rejected the API key (HTTP 401/403). Check SUPERX_API_KEY.");
      }
      if (res.status === 404) {
        // "Phone number is not registered for this account" — 0 SMS.
        await sleep(300);
        continue;
      }
      if (res.status === 422) {
        throw new Error(
          "SuperX answered 422 'Field required' — the `number` query parameter was not accepted. Confirm the parameter against the portal.",
        );
      }
      if (res.status !== 200) {
        throw new Error(`SuperX last-30-sms returned HTTP ${res.status}`);
      }
      let payload: unknown;
      try {
        payload = await res.json();
      } catch {
        throw new Error("SuperX returned a response that is not JSON — the endpoint may have changed.");
      }
      for (const rec of parseSuperxSmsAll(payload)) {
        const key = `${rec.destination}|${rec.source}|${rec.timeMs ?? ""}`;
        if (seenRecords.has(key)) continue;
        seenRecords.add(key);
        all.push(rec);
      }
      await sleep(300);
    }
  });
  await Promise.all(workers);
  return { records: all, checkedNumbers: clean.length, skippedNumbers: skipped };
}

/**
 * Parse a SuperX /v1/sms/last-30-sms response into records with no
 * date filter. See parseSuperxSms for the day-filtered version.
 */
export function parseSuperxSmsAll(payload: unknown): SxSmsRecord[] {
  const records: SxSmsRecord[] = [];
  for (const raw of extractSxList(payload)) {
    const rec = normalizeSxRecord(raw);
    if (rec) records.push(rec);
  }
  return records;
}

/**
 * Fetch the last 30 SMS for each number from SuperX and keep today's
 * (PKT day) records.
 */
export async function fetchSuperxSms(
  apiKey: string,
  numbers: string[],
  date: string,
  baseUrl: string = SX_DEFAULT_BASE,
): Promise<SxCheckResult> {
  const { records, checkedNumbers, skippedNumbers } = await fetchSuperxRecords(apiKey, numbers, baseUrl);
  const today = records.filter((r) => r.timeMs === null || isInPktDay(r.timeMs, date));
  const analysis = analyzeSxSms(
    numbers.map((n) => normalizeSxNumber(n)).filter((n, i, a) => n && a.indexOf(n) === i),
    today,
  );
  return { ...analysis, smsCount: today.length, checkedNumbers, skippedNumbers };
}
