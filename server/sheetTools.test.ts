import { describe, expect, it } from "vitest";
import { buildTesterSummary, type SheetRow } from "../client/src/lib/sheetTools";

function rows(list: Array<[string, string, string, string]>): SheetRow[] {
  return list.map(([withNdc, service, tester, teamLeader]) => ({
    withNdc,
    withoutNdc: withNdc.slice(2),
    country: "Pakistan",
    countryCode: "92",
    service,
    tester,
    teamLeader,
  }));
}

describe("buildTesterSummary", () => {
  it("groups by tester with per-service counts", () => {
    const out = buildTesterSummary(rows([
      ["92335518204", "Ufone", "Ali", "Fahad Mustafa"],
      ["923001234567", "Jazz", "Ali", "Fahad Mustafa"],
      ["923331234567", "Ufone", "Ali", "Fahad Mustafa"],
      ["923451234567", "Telenor", "Sara", "Aqsa javed"],
    ]));
    expect(out).toEqual([
      { Tester: "Ali", "Team Leader": "Fahad Mustafa", "Total numbers": 3, Ufone: 2, Jazz: 1, Telenor: 0 },
      { Tester: "Sara", "Team Leader": "Aqsa javed", "Total numbers": 1, Ufone: 0, Jazz: 0, Telenor: 1 },
    ]);
  });

  it("puts rows with no tester under Unassigned", () => {
    const out = buildTesterSummary(rows([
      ["92335518204", "Ufone", "", ""],
      ["923001234567", "Jazz", "Ali", ""],
    ]));
    expect(out[0].Tester).toBe("Unassigned");
    expect(out[0]["Total numbers"]).toBe(1);
    expect(out[1].Tester).toBe("Ali");
  });

  it("joins several team leaders for one tester", () => {
    const out = buildTesterSummary(rows([
      ["92335518204", "Ufone", "Ali", "Fahad Mustafa"],
      ["923001234567", "Jazz", "Ali", "Aqsa javed"],
    ]));
    expect(out[0]["Team Leader"]).toBe("Fahad Mustafa, Aqsa javed");
  });

  it("returns an empty list for an empty sheet", () => {
    expect(buildTesterSummary([])).toEqual([]);
  });
});
