import { describe, expect, it } from "vitest";
import { buildPerTesterSheets, buildTesterSummary, sheetNameFor, type SheetRow } from "../client/src/lib/sheetTools";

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

describe("buildPerTesterSheets", () => {
  it("splits rows into one group per tester, unassigned together", () => {
    const out = buildPerTesterSheets(rows([
      ["92335518204", "Ufone", "Ali", "Fahad Mustafa"],
      ["923001234567", "Jazz", "Ali", "Fahad Mustafa"],
      ["923451234567", "Telenor", "Sara", "Aqsa javed"],
      ["8801712345678", "Grameenphone", "", ""],
    ]));
    expect(out.map((g) => [g.name, g.rows.length])).toEqual([["Ali", 2], ["Sara", 1], ["Unassigned", 1]]);
    expect(out[0].rows[0].withNdc).toBe("92335518204");
  });

  it("sanitizes sheet names and numbers collisions", () => {
    const used = new Set<string>();
    expect(sheetNameFor("Ali [test]", used)).toBe("Ali  test");
    expect(sheetNameFor("A very long tester name that goes past thirty one chars", used)).toBe("A very long tester name that go");
    expect(sheetNameFor("Ali", used)).toBe("Ali");
    expect(sheetNameFor("Ali", used)).toBe("Ali 2");
    expect(sheetNameFor("", used)).toBe("Unassigned");
  });
});
