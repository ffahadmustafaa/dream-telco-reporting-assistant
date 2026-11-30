import type { NumberInfo } from "./phoneService";

/** One separated sheet row: number info + who it is assigned to.
 * sms* are filled in when the sheet's numbers were checked on the portal
 * (and are saved with the sheet so the results survive a reload). */
export type SheetRow = NumberInfo & {
  tester: string;
  teamLeader: string;
  smsTotal?: number;
  smsSources?: string;
  smsMno?: string;
};

/**
 * Pivot the separated sheet into one row per tester (rows with no tester
 * go under "Unassigned"), with one count column per service present.
 */
export function buildTesterSummary(rows: SheetRow[]): Array<Record<string, string | number>> {
  const services: string[] = [];
  for (const r of rows) {
    if (!services.includes(r.service)) services.push(r.service);
  }
  const groups = new Map<string, { teamLeaders: Set<string>; total: number; byService: Map<string, number> }>();
  for (const r of rows) {
    const name = r.tester.trim() || "Unassigned";
    let g = groups.get(name);
    if (!g) {
      g = { teamLeaders: new Set(), total: 0, byService: new Map() };
      groups.set(name, g);
    }
    if (r.teamLeader.trim()) g.teamLeaders.add(r.teamLeader.trim());
    g.total += 1;
    g.byService.set(r.service, (g.byService.get(r.service) ?? 0) + 1);
  }
  return Array.from(groups.entries()).map(([tester, g]) => {
    const row: Record<string, string | number> = {
      Tester: tester,
      "Team Leader": Array.from(g.teamLeaders).join(", ") || "—",
      "Total numbers": g.total,
    };
    for (const s of services) row[s] = g.byService.get(s) ?? 0;
    return row;
  });
}

/** Sanitize a name for use as an Excel sheet name (max 31 chars, no []:*?/\).
 * Appends a number when the name is already used. */
export function sheetNameFor(name: string, used: Set<string>): string {
  let base = name.replace(/[[\]:*?/\\]/g, " ").trim() || "Unassigned";
  base = base.slice(0, 31).trim() || "Unassigned";
  let out = base;
  let n = 2;
  while (used.has(out)) {
    out = `${base.slice(0, 28).trim()} ${n}`.slice(0, 31);
    n += 1;
  }
  used.add(out);
  return out;
}

/** Split rows into one group per tester ("Unassigned" for empty tester),
 * each group named with its Excel-safe sheet name. */
export function buildPerTesterSheets(rows: SheetRow[]): Array<{ name: string; rows: SheetRow[] }> {
  const groups = new Map<string, SheetRow[]>();
  for (const r of rows) {
    const name = r.tester.trim() || "Unassigned";
    const g = groups.get(name) ?? [];
    g.push(r);
    groups.set(name, g);
  }
  const used = new Set<string>();
  return Array.from(groups.entries()).map(([name, g]) => ({ name: sheetNameFor(name, used), rows: g }));
}
