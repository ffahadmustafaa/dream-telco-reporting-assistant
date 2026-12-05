import { describe, expect, it } from "vitest";
import {
  buildPortalReport,
  compactJobResult,
  dedupeReportRows,
  displayTesterName,
  expandJobResults,
  getPortalReportsConfig,
  plan3hWindow,
  pktDateOf,
  pktDaysInWindow,
  pktToday,
} from "./portalReports";
import { wnPktDayRange } from "./whitenoise";

describe("pktToday", () => {
  it("is the PKT calendar date, not the UTC date", () => {
    // 18:00 UTC = 23:00 PKT, same day.
    expect(pktToday(new Date("2026-12-05T18:00:00Z"))).toBe("2026-12-05");
    // 20:00 UTC = 01:00 PKT the next day.
    expect(pktToday(new Date("2026-12-05T20:00:00Z"))).toBe("2026-12-06");
  });
});

describe("wnPktDayRange", () => {
  it("shifts a PKT day to prev-day 19:00 UTC → day 19:00 UTC", () => {
    expect(wnPktDayRange("2026-12-05")).toEqual({ dateFrom: "2026-12-04.19.00", dateTo: "2026-12-05.19.00" });
  });
  it("handles month and year boundaries", () => {
    expect(wnPktDayRange("2026-01-01")).toEqual({ dateFrom: "2025-12-31.19.00", dateTo: "2026-01-01.19.00" });
    expect(wnPktDayRange("2026-03-01")).toEqual({ dateFrom: "2026-02-28.19.00", dateTo: "2026-03-01.19.00" });
  });
});

describe("displayTesterName", () => {
  it("capitalises the first letter", () => {
    expect(displayTesterName("khan")).toBe("Khan");
    expect(displayTesterName("Shanzy")).toBe("Shanzy");
    expect(displayTesterName("  ")).toBe("");
  });
});

describe("dedupeReportRows", () => {
  it("dedupes by digits, first-seen assignment wins", () => {
    const rows = dedupeReportRows([
      { number: "+923001234567", tester: "Shanzy", teamLeader: "Zohaib" },
      { number: "923001234567", tester: "Other", teamLeader: "Zohaib" },
      { number: "923001234568", tester: "", teamLeader: "" },
    ]);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toEqual({ number: "+923001234567", tester: "Shanzy", teamLeader: "Zohaib" });
  });
});

describe("buildPortalReport", () => {
  const rows = [
    { number: "923001", tester: "Shanzy", teamLeader: "Zohaib", total: 5, byApp: [{ app: "SHEIN", count: 3 }, { app: "TWILIO", count: 2 }] },
    { number: "923002", tester: "shanzy", teamLeader: "Zohaib", total: 2, byApp: [{ app: "SHEIN", count: 2 }] },
    { number: "923003", tester: "", teamLeader: "", total: 4, byApp: [{ app: "WorldApp", count: 4 }] },
    { number: "923004", tester: "Mehak", teamLeader: "Khan1", total: 0, byApp: [] },
  ];

  it("merges same tester across casings and keeps no-tester separate", () => {
    const report = buildPortalReport("max", "2026-12-05", "sheet.xlsx", rows);
    expect(report.portal).toBe("max");
    expect(report.date).toBe("2026-12-05");
    expect(report.period).toBe("day");
    expect(report.numbersChecked).toBe(4);
    expect(report.grandTotal).toBe(11);
    expect(report.noTesterTotal).toBe(4);
    expect(report.perTester).toEqual([
      { tester: "Shanzy", teamLeader: "Zohaib", total: 7 },
      { tester: "Mehak", teamLeader: "Khan1", total: 0 },
    ]);
  });

  it("totals per app and sorts per-number rows by total desc", () => {
    const report = buildPortalReport("max", "2026-12-05", "sheet.xlsx", rows);
    expect(report.perApp).toEqual([
      { app: "SHEIN", count: 5 },
      { app: "WorldApp", count: 4 },
      { app: "TWILIO", count: 2 },
    ]);
    expect(report.perNumber.map((r) => r.number)).toEqual(["923001", "923003", "923002", "923004"]);
  });

  it("returns an empty report for zero rows", () => {
    const report = buildPortalReport("superx", "2026-12-05", "empty.xlsx", []);
    expect(report.grandTotal).toBe(0);
    expect(report.noTesterTotal).toBe(0);
    expect(report.perTester).toEqual([]);
    expect(report.perApp).toEqual([]);
  });

  it("adds the per-tester app breakdown ONLY when asked (3h reports)", () => {
    const daily = buildPortalReport("max", "2026-12-05", "sheet.xlsx", rows);
    expect(daily.period).toBe("day");
    expect(daily.perTesterApps).toBeUndefined();
    const threeHour = buildPortalReport("max", "2026-12-05", "sheet.xlsx", rows, {
      period: "3h",
      includeTesterApps: true,
      windowStart: "2026-12-05T07:00:00.000Z",
      windowEnd: "2026-12-05T10:00:00.000Z",
    });
    expect(threeHour.period).toBe("3h");
    expect(threeHour.windowStart).toBe("2026-12-05T07:00:00.000Z");
    expect(threeHour.perTesterApps).toEqual([
      { tester: "Shanzy", apps: [{ app: "SHEIN", count: 5 }, { app: "TWILIO", count: 2 }] },
      { tester: "Mehak", apps: [] },
    ]);
  });
});

describe("3-hour window helpers", () => {
  it("plan3hWindow is the rolling [now-3h, now)", () => {
    const now = new Date("2026-12-05T10:00:00Z");
    const { windowStart, windowEnd } = plan3hWindow(now);
    expect(windowStart.toISOString()).toBe("2026-12-05T07:00:00.000Z");
    expect(windowEnd.toISOString()).toBe("2026-12-05T10:00:00.000Z");
  });

  it("pktDateOf is the PKT calendar date", () => {
    expect(pktDateOf(Date.UTC(2026, 11, 5, 18, 0, 0))).toBe("2026-12-05");
    expect(pktDateOf(Date.UTC(2026, 11, 5, 20, 0, 0))).toBe("2026-12-06");
  });

  it("pktDaysInWindow covers the PKT days a window touches", () => {
    // Window 2026-12-05 00:00 → 03:00 UTC = 05:00 → 08:00 PKT, one day.
    expect(pktDaysInWindow(Date.UTC(2026, 11, 5, 0, 0, 0), Date.UTC(2026, 11, 5, 3, 0, 0))).toEqual(["2026-12-05"]);
    // Window 2026-12-04 17:00 → 20:00 UTC = 22:00 PKT Dec 4 → 01:00 PKT Dec 5, two days.
    expect(pktDaysInWindow(Date.UTC(2026, 11, 4, 17, 0, 0), Date.UTC(2026, 11, 4, 20, 0, 0))).toEqual(["2026-12-04", "2026-12-05"]);
  });

  it("compact/expand job results round-trip", () => {
    const rows = [
      { number: "923001", tester: "Shanzy", teamLeader: "Zohaib", total: 5, byApp: [{ app: "SHEIN", count: 3 }, { app: "TWILIO", count: 2 }] },
      { number: "923002", tester: "", teamLeader: "", total: 0, byApp: [] },
    ];
    expect(expandJobResults(rows.map(compactJobResult))).toEqual(rows);
  });
});

describe("getPortalReportsConfig", () => {
  it("never exposes a secret and reports each portal separately", () => {
    const saved = {
      wnEmail: process.env.WHITENOISE_EMAIL,
      wnPassword: process.env.WHITENOISE_PASSWORD,
      bsPassword: process.env.BITSWARESOL_PASSWORD,
      sxKey: process.env.SUPERX_API_KEY,
    };
    try {
      delete process.env.WHITENOISE_EMAIL;
      delete process.env.WHITENOISE_PASSWORD;
      delete process.env.BITSWARESOL_PASSWORD;
      delete process.env.SUPERX_API_KEY;
      const config = getPortalReportsConfig();
      expect(config.whitenoise.configured).toBe(false);
      expect(config.max.configured).toBe(false);
      expect(config.superx.configured).toBe(false);
      expect(JSON.stringify(config)).not.toContain("secret");
      process.env.WHITENOISE_EMAIL = "wn@example.com";
      process.env.WHITENOISE_PASSWORD = "pw";
      expect(getPortalReportsConfig().whitenoise).toEqual({ configured: true, detail: "Configured (wn@example.com)" });
    } finally {
      for (const [key, value] of Object.entries({
        WHITENOISE_EMAIL: saved.wnEmail,
        WHITENOISE_PASSWORD: saved.wnPassword,
        BITSWARESOL_PASSWORD: saved.bsPassword,
        SUPERX_API_KEY: saved.sxKey,
      })) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });
});
