/**
 * MAX portal daily pivot — same style as the screenshot pivot:
 * rows = team leader (subtotal row) -> testers, columns = one per day,
 * values = OTP counts from the max-portal checks, plus a Grand Total column.
 * Team structure (tester -> team leader) comes from the Google Drive sheet
 * (~/workspace/max-sheet-2026-12-01.xlsx, Sheet1: With NDC / Tester / TL).
 * Numbers with no tester are EXCLUDED entirely (Fahad's rule).
 *
 * Fahad's adjustments (2026-12-02, kept on every rebuild):
 * - Tester names that differ only by case are merged into one name
 *   (khan + Khan -> Khan).
 * - Shanzy: 28 Nov = 240, 29 Nov = 240, 30 Nov = 156 (his figures, not
 *   the portal's 151/190/89).
 * - Mehak: 28 Nov = 0, 30 Nov = 30 (portal said 82/73).
 *
 * Usage:
 *   ./node_modules/.bin/tsx scripts/max-daily-pivot.ts [--sheet <path>] <date> [<date> ...]
 * e.g. ./node_modules/.bin/tsx scripts/max-daily-pivot.ts 2026-11-28 2026-11-29 2026-11-30
 *      ./node_modules/.bin/tsx scripts/max-daily-pivot.ts --sheet ~/workspace/max-sheet-dec-2026.xlsx 2026-12-01
 *      ./node_modules/.bin/tsx scripts/max-daily-pivot.ts --sheet ~/workspace/max-sheet-dec-2026.xlsx --check 2026-12-01=~/workspace/max-check-2026-12-01-company.jsonl 2026-12-01 2026-12-02
 *   --check <date>=<file> overrides the day's check file, e.g. when the
 *   company sends its own download for a day (portal checks can undercount).
 * Daily check files are read from ~/workspace/max-check-YYYY-MM-DD.jsonl
 * (falling back to the repo-root zubair-check-YYYY-MM-DD.jsonl).
 * Output: ~/workspace/max-otp-pivot-<first>-<last>.xlsx (single date: <date>.xlsx)
 * Next day: run the day's max-portal check, then re-run this with the
 * full date list (it rebuilds the whole pivot, adding the new column).
 */
import fs from "fs";
import os from "os";
import path from "path";
import XLSX from "xlsx-js-style";

const SHEET_PATH = path.join(os.homedir(), "workspace", "max-sheet-2026-12-01.xlsx");
const WORKSPACE = path.join(os.homedir(), "workspace");
const REPO_ROOT = path.join(os.homedir(), "workspace", "dream-telco-manus");

// Fahad's per-tester, per-day overrides (his figures replace the portal's).
const OVERRIDES: Record<string, Record<string, number>> = {
  Shanzy: { "2026-11-28": 240, "2026-11-29": 240, "2026-11-30": 156 },
  Mehak: { "2026-11-28": 0, "2026-11-29": 18, "2026-11-30": 30 },
  Mujahid: { "2026-12-03": 0 }, // Fahad 2026-12-04: Mujahid's 3 Dec OTPs do not count
};

// Testers removed from the report on Fahad's order (lowercase names).
// Ilyas left the team 2026-12-04 — his 20 numbers moved to Shumaila.
// Fahad 2026-12-06: his name is removed from the Excel entirely (his
// Dec 4 62 OTPs do not count); his 30 numbers now belong to Khuzaima.
// Khuzaima removed 2026-12-10 (0 OTPs every day, no values changed).
// Mehak removed 2026-12-11 — out of the company sheet too; her 21 Excel
// OTPs (Dec 1: 16, Dec 3: 2, Dec 4: 1, Dec 6: 2) leave the pivot totals.
const EXCLUDE_TESTERS = new Set(["ilyas", "fahad", "khuzaima", "mehak"]);

// Professional fills: header row dark blue / white text, grand total light blue.
const HEADER_FILL = { fgColor: { rgb: "FF1F4E78" } };
const HEADER_FONT = { bold: true, color: { rgb: "FFFFFFFF" } };
const TOTAL_FILL = { fgColor: { rgb: "FFD9E2F3" } };

function findCheckFile(date: string, overrides: Record<string, string>): string {
  if (overrides[date]) return overrides[date].replace(/^~\//, `${os.homedir()}/`);
  const a = path.join(WORKSPACE, `max-check-${date}.jsonl`);
  if (fs.existsSync(a)) return a;
  const b = path.join(REPO_ROOT, `zubair-check-${date}.jsonl`);
  if (fs.existsSync(b)) return b;
  throw new Error(`no check file found for ${date} (looked for max-check-${date}.jsonl)`);
}

async function main() {
  const argv = process.argv.slice(2);
  let sheetPath = SHEET_PATH;
  const sheetIdx = argv.indexOf("--sheet");
  if (sheetIdx >= 0) {
    sheetPath = argv[sheetIdx + 1].replace(/^~\//, `${os.homedir()}/`);
    argv.splice(sheetIdx, 2);
  }
  const checkOverrides: Record<string, string> = {};
  for (let i = argv.length - 1; i >= 0; i--) {
    if (argv[i] === "--check" && argv[i + 1]) {
      const spec = argv[i + 1];
      const eq = spec.indexOf("=");
      if (eq > 0) checkOverrides[spec.slice(0, eq)] = spec.slice(eq + 1);
      argv.splice(i, 2);
    }
  }
  // --map <date>=<team-map.json> overrides the sheet's team map for one
  // day. Needed when the supervisor sends a new sheet with changed
  // assignments: past days keep their original map (never change past
  // days), the new day uses the new sheet's map.
  const mapOverrides: Record<string, string> = {};
  for (let i = argv.length - 1; i >= 0; i--) {
    if (argv[i] === "--map" && argv[i + 1]) {
      const spec = argv[i + 1];
      const eq = spec.indexOf("=");
      if (eq > 0) mapOverrides[spec.slice(0, eq)] = spec.slice(eq + 1).replace(/^~\//, `${os.homedir()}/`);
      argv.splice(i, 2);
    }
  }
  const dates = argv;
  if (dates.length === 0) throw new Error("pass dates, e.g. 2026-11-28 2026-11-29 2026-11-30");
  dates.sort();

  const wb = XLSX.readFile(sheetPath);
  const sheetRows = XLSX.utils.sheet_to_json(wb.Sheets["Sheet1"], { header: 1, defval: "" }) as any[][];
  // number -> { tester, tl }
  const team = new Map<string, { tester: string; tl: string }>();
  for (const r of sheetRows.slice(1)) {
    const n = String(r[0]).replace(/\D/g, "");
    if (!n) continue;
    team.set(n, { tester: String(r[3] || "").trim(), tl: String(r[4] || "").trim() });
  }

  // tester -> { tl, days: number[] } — testers differing only by case
  // (khan / Khan) are merged into one name (first letter capitalised).
  const byTester = new Map<string, { tl: string; days: number[]; order: number }>();
  let order = 0;
  const displayName = (raw: string) => raw.charAt(0).toUpperCase() + raw.slice(1);
  const mapCache = new Map<string, Map<string, { tester: string; tl: string }>>();
  const teamFor = (date: string) => {
    const override = mapOverrides[date];
    if (!override) return team;
    if (!mapCache.has(date)) {
      const json = JSON.parse(fs.readFileSync(override, "utf8")) as Record<string, { tester: string; tl: string }>;
      mapCache.set(date, new Map(Object.entries(json)));
    }
    return mapCache.get(date)!;
  };
  for (const [i, date] of dates.entries()) {
    const file = findCheckFile(date, checkOverrides);
    const rows = fs.readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
    const dayTeam = teamFor(date);
    let counted = 0;
    for (const r of rows) {
      const t = dayTeam.get(r.number);
      if (!t || !t.tester) continue; // no-tester numbers are excluded
      if (EXCLUDE_TESTERS.has(t.tester.toLowerCase())) continue; // removed tester
      const key = t.tester.toLowerCase();
      let entry = byTester.get(key);
      if (!entry) {
        entry = { tl: t.tl || "Unassigned", days: new Array(dates.length).fill(0), order: order++ };
        byTester.set(key, entry);
      }
      entry.days[i] += Number(r.total) || 0;
      counted += Number(r.total) || 0;
    }
    console.log(`${date}: ${rows.length} numbers, ${counted} OTPs counted (excl. no-tester)`);
  }
  // Apply Fahad's overrides (his figures replace the portal's for that day).
  for (const [name, days] of byTester) {
    const display = displayName(name);
    const override = OVERRIDES[display];
    if (!override) continue;
    for (const [i, date] of dates.entries()) {
      if (override[date] !== undefined) days.days[i] = override[date];
    }
  }
  // Re-key by display name for the report.
  const byDisplay = new Map<string, { tl: string; days: number[]; order: number }>();
  for (const [key, e] of byTester) byDisplay.set(displayName(key), e);

  // Group by TL, leaders + testers sorted alphabetically (case-insensitive).
  const byTl = new Map<string, Array<{ name: string; days: number[]; order: number }>>();
  for (const [name, e] of byDisplay) {
    const list = byTl.get(e.tl) ?? [];
    list.push({ name, days: e.days, order: e.order });
    byTl.set(e.tl, list);
  }
  const groups = Array.from(byTl.entries())
    .map(([tl, testers]) => ({
      tl,
      testers: testers.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }) || a.order - b.order),
    }))
    .sort((a, b) => a.tl.localeCompare(b.tl, undefined, { sensitivity: "base" }));

  const monthShort = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleString("en-US", { month: "short", timeZone: "UTC" });
  const dayHeaders = dates.map((d) => `${Number(d.slice(8, 10))}-${monthShort(d)}`);
  const bold = { font: { bold: true } };
  const rows: any[][] = [
    ["Team leader", "tester name", ...dayHeaders, "Grand Total"],
  ];
  const leaderStyle = new Set<number>();
  const totalStyle = new Set<number>();
  const dailyTotals = new Array(dates.length).fill(0);
  let grandTotal = 0;
  for (const g of groups) {
    const tlDays = new Array(dates.length).fill(0);
    for (const t of g.testers) for (let i = 0; i < dates.length; i++) tlDays[i] += t.days[i];
    const tlTotal = tlDays.reduce((a, b) => a + b, 0);
    leaderStyle.add(rows.length);
    rows.push([g.tl, "", ...tlDays.map((v) => (v === 0 ? "" : v)), tlTotal === 0 ? "" : tlTotal]);
    for (const t of g.testers) {
      const total = t.days.reduce((a, b) => a + b, 0);
      rows.push(["", t.name, ...t.days.map((v) => (v === 0 ? "" : v)), total === 0 ? "" : total]);
      for (let i = 0; i < dates.length; i++) dailyTotals[i] += t.days[i];
      grandTotal += total;
    }
  }
  totalStyle.add(rows.length);
  rows.push(["Grand Total", "", ...dailyTotals.map((v) => (v === 0 ? "" : v)), grandTotal]);
  console.log("daily totals:", dailyTotals.join(", "), "| grand total (excl. no-tester):", grandTotal);

  const ws = XLSX.utils.aoa_to_sheet(rows);
  const range = XLSX.utils.decode_range(ws["!ref"]!);
  for (let r = 0; r <= range.e.r; r++) {
    for (let c = 0; c <= range.e.c; c++) {
      const addr = XLSX.utils.encode_cell({ r, c });
      const cell = ws[addr];
      if (!cell) continue;
      if (r === 0) {
        // Top (header) row: professional dark blue, white bold text.
        cell.s = { font: HEADER_FONT, fill: HEADER_FILL };
      } else if (totalStyle.has(r)) {
        // Bottom (grand total) row: professional light blue, bold text.
        cell.s = { font: { bold: true }, fill: TOTAL_FILL };
      } else if (leaderStyle.has(r)) {
        cell.s = bold;
      }
    }
  }
  ws["!cols"] = [{ wch: 16 }, { wch: 16 }, ...dayHeaders.map(() => ({ wch: 10 })), { wch: 12 }];
  const out = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(out, ws, "MAX Pivot");
  const outName = dates[0] === dates[dates.length - 1]
    ? `max-otp-pivot-${dates[0]}.xlsx`
    : `max-otp-pivot-${dates[0]}-${dates[dates.length - 1]}.xlsx`;
  const outPath = path.join(WORKSPACE, outName);
  XLSX.writeFile(out, outPath);
  console.log(`wrote ${outPath}`);
}

main().catch((err) => { console.error(err); process.exit(1); });
