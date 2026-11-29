import type { NumberInfo } from "./phoneService";

/** One separated sheet row: number info + who it is assigned to. */
export type SheetRow = NumberInfo & { tester: string; teamLeader: string };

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
