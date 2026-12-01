/**
 * Monthly pivot report (tester x day), in the style of the screenshot pivot:
 * rows = team leader (subtotal row) -> testers, columns = 1..N of the month,
 * values = sum of daily_performance quantity, plus a Grand Total column.
 *
 * Usage:
 *   ./node_modules/.bin/tsx scripts/monthly-pivot-report.ts [YYYY-MM]
 * Defaults to the previous month. Output: ~/workspace/dream-telco-YYYY-MM.xlsx
 * Validates daily grand totals against the known Nov 2026 screenshot when
 * the month is 2026-11.
 */
import "dotenv/config";
import fs from "fs";
import os from "os";
import path from "path";
import XLSX from "xlsx-js-style";
import {
  listPerformanceByDateRange,
  listTeamLeaders,
  listTesters,
} from "../server/db";

const NOV_2026_DAILY_TOTALS = [
  10862, 10019, 10205, 11094, 10272, 4716, 2556, 3377, 3104, 6837, 5920,
  10389, 12077, 7071, 7298, 6468, 6091, 5512, 5413, 4620, 5129, 5538,
  5247, 5525, 4550, 4498, 4728, 4514, 5018, 5079,
];

async function main() {
  const arg = process.argv[2];
  const now = new Date();
  const ym = arg ?? `${now.getUTCFullYear()}-${String(now.getUTCMonth()).padStart(2, "0")}`; // previous month (getUTCMonth is 0-based; current month - 1)
  const [year, month] = ym.split("-").map(Number);
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const from = new Date(Date.UTC(year, month - 1, 1));
  const to = new Date(Date.UTC(year, month, 1));

  const [performance, leaders, testers] = await Promise.all([
    listPerformanceByDateRange(from, to),
    listTeamLeaders(),
    listTesters(),
  ]);
  console.log(`performance rows: ${performance.length}, leaders: ${leaders.length}, testers: ${testers.length}`);

  const leadersById = new Map(leaders.map((l) => [l.id, l]));
  const testersById = new Map(testers.map((t) => [t.id, t]));

  // testerId -> { leaderId, name, days: number[] }
  const byTester = new Map<number, { leaderId: number; name: string; days: number[] }>();
  for (const row of performance) {
    const tester = testersById.get(row.testerId);
    if (!tester) continue;
    const day = new Date(row.businessDate).getUTCDate();
    if (day < 1 || day > daysInMonth) continue;
    let entry = byTester.get(row.testerId);
    if (!entry) {
      entry = { leaderId: tester.teamLeaderId, name: tester.name, days: new Array(daysInMonth).fill(0) };
      byTester.set(row.testerId, entry);
    }
    entry.days[day - 1] += Number(row.quantity) || 0;
  }

  // Group testers by leader id, leaders sorted by name, testers by name.
  const byLeader = new Map<number, Array<{ name: string; days: number[] }>>();
  for (const entry of byTester.values()) {
    const list = byLeader.get(entry.leaderId) ?? [];
    list.push({ name: entry.name, days: entry.days });
    byLeader.set(entry.leaderId, list);
  }
  const leaderGroups = Array.from(byLeader.entries())
    .map(([leaderId, list]) => ({
      leaderName: leadersById.get(leaderId)?.name ?? "Unassigned",
      testers: list.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" })),
    }))
    .sort((a, b) => a.leaderName.localeCompare(b.leaderName, undefined, { sensitivity: "base" }));

  const dayHeaders = Array.from({ length: daysInMonth }, (_, i) => `${i + 1}-${new Date(Date.UTC(year, month - 1, 1)).toLocaleString("en-US", { month: "short", timeZone: "UTC" })}`);
  const bold = { font: { bold: true } };
  const headerRow = ["Sum of Count", "Column Labels", ...dayHeaders, "Grand Total"];
  const rows: any[][] = [headerRow, ["Row Labels", "", ...new Array(daysInMonth).fill(""), ""]];
  const dailyTotals = new Array(daysInMonth).fill(0);
  let grandTotal = 0;
  const leaderStyleRows = new Set<number>();
  const totalStyleRows = new Set<number>();

  for (const group of leaderGroups) {
    const leaderDays = new Array(daysInMonth).fill(0);
    for (const t of group.testers) for (let d = 0; d < daysInMonth; d++) leaderDays[d] += t.days[d];
    const leaderTotal = leaderDays.reduce((a, b) => a + b, 0);
    leaderStyleRows.add(rows.length);
    rows.push([group.leaderName, "", ...leaderDays.map((v) => (v === 0 ? "" : v)), leaderTotal === 0 ? "" : leaderTotal]);
    for (const t of group.testers) {
      const total = t.days.reduce((a, b) => a + b, 0);
      rows.push(["", t.name, ...t.days.map((v) => (v === 0 ? "" : v)), total === 0 ? "" : total]);
      for (let d = 0; d < daysInMonth; d++) dailyTotals[d] += t.days[d];
      grandTotal += total;
    }
  }
  totalStyleRows.add(rows.length);
  rows.push(["Grand Total", "", ...dailyTotals.map((v) => (v === 0 ? "" : v)), grandTotal]);

  // Validation against the Nov 2026 screenshot daily totals.
  if (ym === "2026-11") {
    const mismatches = dailyTotals.map((v, i) => ({ day: i + 1, mine: v, shot: NOV_2026_DAILY_TOTALS[i] })).filter((m) => m.mine !== m.shot);
    console.log(`daily grand-total check vs screenshot: ${mismatches.length === 0 ? "ALL 30 DAYS MATCH" : JSON.stringify(mismatches)}`);
    console.log(`grand total mine=${grandTotal} screenshot=193727`);
  } else {
    console.log(`daily totals: ${dailyTotals.join(", ")}`);
    console.log(`grand total: ${grandTotal}`);
  }

  const ws = XLSX.utils.aoa_to_sheet(rows);
  const range = XLSX.utils.decode_range(ws["!ref"]!);
  for (let r = 0; r <= range.e.r; r++) {
    for (let c = 0; c <= range.e.c; c++) {
      const addr = XLSX.utils.encode_cell({ r, c });
      const cell = ws[addr];
      if (!cell) continue;
      if (r === 0 || leaderStyleRows.has(r) || totalStyleRows.has(r)) cell.s = bold;
    }
  }
  ws["!cols"] = [{ wch: 16 }, { wch: 16 }, ...dayHeaders.map(() => ({ wch: 8 })), { wch: 12 }];
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, "Monthly Pivot");
  const outPath = path.join(os.homedir(), "workspace", `dream-telco-${ym}.xlsx`);
  XLSX.writeFile(wb, outPath);
  console.log(`wrote ${outPath} (${leaderGroups.length} leaders, ${byTester.size} testers)`);
}

main().catch((err) => { console.error(err); process.exit(1); });
