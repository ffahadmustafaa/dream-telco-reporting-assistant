import { describe, expect, it } from "vitest";
import { analyzeBsSms, filterRecordsToUtcDays, filterRecordsToWindow, normalizeBsNumber, parseMtSmsTable, parseSmsTimeUtc, shouldFetchNextPage, splitRecordsByPktHour } from "./bitswaresol";

const TABLE_HTML = `
<table>
  <thead><tr><th>Source</th><th>Destination</th><th>Sms Time</th><th>Sms Out Time</th><th>MNO</th><th>Text</th></tr></thead>
  <tbody>
    <tr><td>Shopee</td><td>923001234567</td><td>2026-11-28 10:01:00</td><td>2026-11-28 10:01:05</td><td>Jazz</td><td>Your code is 123456</td></tr>
    <tr><td>Shopee</td><td>923001234567</td><td>2026-11-28 11:20:00</td><td>2026-11-28 11:20:04</td><td>Jazz</td><td>Your code is 654321</td></tr>
    <tr><td>foodpanda</td><td>923001234567</td><td>2026-11-28 12:00:00</td><td>2026-11-28 12:00:03</td><td>Telenor</td><td>Your order is on its way</td></tr>
    <tr><td>Mailchimp</td><td>8801712345678</td><td>2026-11-28 09:00:00</td><td>2026-11-28 09:00:02</td><td>Grameenphone</td><td>Welcome!</td></tr>
  </tbody>
</table>
<div>Showing 1 to 4 of 4 entries</div>
`;

const EMPTY_HTML = `
<table>
  <thead><tr><th>Source</th><th>Destination</th><th>Sms Time</th><th>Sms Out Time</th><th>MNO</th><th>Text</th></tr></thead>
  <tbody>
    <tr><td colspan="6">Please enter the required destination number.</td></tr>
  </tbody>
</table>
<div>Showing 0 to 0 of 0 entries</div>
`;

describe("normalizeBsNumber", () => {
  it("keeps international format as-is", () => {
    expect(normalizeBsNumber("+923001234567")).toBe("923001234567");
    expect(normalizeBsNumber("923001234567")).toBe("923001234567");
  });

  it("converts Pakistani 03… numbers to 92…", () => {
    expect(normalizeBsNumber("03001234567")).toBe("923001234567");
    expect(normalizeBsNumber("3001234567")).toBe("923001234567");
  });

  it("strips a 00 international prefix", () => {
    expect(normalizeBsNumber("00923001234567")).toBe("923001234567");
  });

  it("leaves other countries untouched", () => {
    expect(normalizeBsNumber("8801712345678")).toBe("8801712345678");
    expect(normalizeBsNumber("639171234567")).toBe("639171234567");
  });
});

describe("parseMtSmsTable", () => {
  it("parses rows with the observed columns and drops message text", () => {
    const rows = parseMtSmsTable(TABLE_HTML);
    expect(rows).toHaveLength(4);
    expect(rows[0]).toEqual({
      source: "Shopee",
      destination: "923001234567",
      smsTime: "2026-11-28 10:01:00",
      smsOutTime: "2026-11-28 10:01:05",
      mno: "Jazz",
    });
    // No message text anywhere in the parsed output.
    expect(JSON.stringify(rows)).not.toContain("Your code is");
    expect(JSON.stringify(rows)).not.toContain("on its way");
    expect(JSON.stringify(rows)).not.toContain("Welcome!");
  });

  it("returns no rows for the empty state", () => {
    expect(parseMtSmsTable(EMPTY_HTML)).toEqual([]);
  });

  it("returns no rows for a header-only table", () => {
    expect(
      parseMtSmsTable(
        `<table><tr><th>Source</th><th>Destination</th><th>Sms Time</th><th>Sms Out Time</th><th>MNO</th><th>Text</th></tr></table>`,
      ),
    ).toEqual([]);
  });
});

describe("shouldFetchNextPage", () => {
  it("keeps fetching while this number's total is not reached", () => {
    expect(shouldFetchNextPage(10, 17, 10)).toBe(true);
  });

  it("stops once this number's total is collected", () => {
    expect(shouldFetchNextPage(7, 17, 17)).toBe(false);
  });

  it("stops on an empty page", () => {
    expect(shouldFetchNextPage(0, 17, 5)).toBe(false);
    expect(shouldFetchNextPage(0, null, 0)).toBe(false);
  });

  it("keeps fetching when the page shows no total", () => {
    expect(shouldFetchNextPage(10, null, 10)).toBe(true);
  });

  it("does not stop early just because many rows were collected for OTHER numbers (Dec 1 regression)", () => {
    // Old code compared the global collected count to this number's
    // total, so a number with 14 rows stopped after page 0 once the
    // global count passed 14. The per-number count (10) must decide.
    expect(shouldFetchNextPage(10, 14, 10)).toBe(true);
  });
});

describe("parseSmsTimeUtc / filterRecordsToUtcDays", () => {
  it("parses the portal's real DD-MM-YYYY PKT display time to UTC", () => {
    // Real rows for 22248654486 (proven 2026-12-03): the portal shows
    // "02-12-2026 02:32:55" (PKT) for the row whose export serial is
    // UTC 2026-12-01 21:32:55.
    expect(parseSmsTimeUtc("02-12-2026 02:32:55")).toBe(Date.UTC(2026, 11, 1, 21, 32, 55));
    expect(parseSmsTimeUtc("01-12-2026 05:00:00")).toBe(Date.UTC(2026, 11, 1, 0, 0, 0));
    expect(parseSmsTimeUtc("01-12-2026 04:59:59")).toBe(Date.UTC(2026, 10, 30, 23, 59, 59));
    // YYYY-MM-DD form (fixtures only) is still read as UTC.
    expect(parseSmsTimeUtc("2026-12-01 17:44:21")).toBe(Date.UTC(2026, 11, 1, 17, 44, 21));
    expect(parseSmsTimeUtc("not a time")).toBe(null);
    expect(parseSmsTimeUtc("")).toBe(null);
  });

  it("keeps only the rows inside the requested UTC day (05:00–05:00 PKT)", () => {
    const rec = (smsTime: string) => ({ source: "WorldApp", destination: "639000000001", smsTime, smsOutTime: smsTime, mno: "Globe" });
    const rows = filterRecordsToUtcDays([
      rec("01-12-2026 04:59:00"), // PKT Dec 1 04:59 = UTC Nov 30 23:59 — rides along in the portal's Dec 1 (PKT) fetch, drop
      rec("01-12-2026 05:00:00"), // PKT Dec 1 05:00 = UTC Dec 1 00:00 — keep
      rec("02-12-2026 02:32:55"), // PKT Dec 2 02:32 = UTC Dec 1 21:32 — keep (the evening slice the PKT day misses)
      rec("02-12-2026 05:00:00"), // PKT Dec 2 05:00 = UTC Dec 2 00:00 — drop for a Dec 1 check
      rec(""), // unparseable — kept (fail open)
    ], "2026-12-01", "2026-12-01");
    expect(rows.map((r) => r.smsTime)).toEqual([
      "01-12-2026 05:00:00",
      "02-12-2026 02:32:55",
      "",
    ]);
  });

  it("does not keep the evening slice in the NEXT UTC day (A-number regression)", () => {
    // 22248654486's three rows are all UTC Dec 1 19:00–24:00, displayed
    // as PKT Dec 2 01:32–02:32. A Dec 2 UTC check must drop all of them;
    // the first (broken) UTC run kept them in both days.
    const rec = (smsTime: string) => ({ source: "WorldApp", destination: "22248654486", smsTime, smsOutTime: smsTime, mno: "MRT_60910" });
    const rows = filterRecordsToUtcDays([
      rec("02-12-2026 02:32:55"),
      rec("02-12-2026 02:31:29"),
      rec("02-12-2026 01:32:54"),
    ], "2026-12-02", "2026-12-02");
    expect(rows).toEqual([]);
    const rowsDec1 = filterRecordsToUtcDays([
      rec("02-12-2026 02:32:55"),
      rec("02-12-2026 02:31:29"),
      rec("02-12-2026 01:32:54"),
    ], "2026-12-01", "2026-12-01");
    expect(rowsDec1).toHaveLength(3);
  });
});

describe("filterRecordsToWindow", () => {
  it("keeps only records inside [start, end) and drops unparseable times", () => {
    const rec = (smsTime: string) => ({ source: "SHEIN", destination: "639000000001", smsTime, smsOutTime: smsTime, mno: "Globe" });
    // Window 2026-12-05 07:00 → 10:00 UTC. Display times are PKT (+5h).
    const start = Date.UTC(2026, 11, 5, 7, 0, 0);
    const end = Date.UTC(2026, 11, 5, 10, 0, 0);
    const rows = filterRecordsToWindow([
      rec("05-12-2026 11:59:59"), // PKT 11:59 = UTC 06:59 — just before, drop
      rec("05-12-2026 12:00:00"), // PKT 12:00 = UTC 07:00 — keep (start inclusive)
      rec("05-12-2026 14:30:00"), // PKT 14:30 = UTC 09:30 — keep
      rec("05-12-2026 15:00:00"), // PKT 15:00 = UTC 10:00 — drop (end exclusive)
      rec(""), // unparseable — dropped (unlike the UTC-day filter)
    ], start, end);
    expect(rows.map((r) => r.smsTime)).toEqual(["05-12-2026 12:00:00", "05-12-2026 14:30:00"]);
  });
});

describe("splitRecordsByPktHour", () => {
  it("splits at 05:00 PKT — before is [00:00, 05:00), after is [05:00, 24:00)", () => {
    const rec = (smsTime: string) => ({ source: "SHEIN", destination: "639000000001", smsTime, smsOutTime: smsTime, mno: "Globe" });
    // Display times are PKT. Reporting day is 05:00–24:00 PKT
    // (Fahad, 2026-12-15); 00:00–05:00 is text-only, never in the report.
    const { before, after } = splitRecordsByPktHour([
      rec("15-12-2026 00:00:00"), // PKT midnight — before
      rec("15-12-2026 04:59:59"), // just before 05:00 — before
      rec("15-12-2026 05:00:00"), // 05:00 sharp — after (start inclusive)
      rec("15-12-2026 12:30:00"), // midday — after
      rec("15-12-2026 23:59:59"), // late evening — after
      rec(""), // unparseable — after (fail open, totals still add up)
    ], 5);
    expect(before.map((r) => r.smsTime)).toEqual(["15-12-2026 00:00:00", "15-12-2026 04:59:59"]);
    expect(after.map((r) => r.smsTime)).toEqual([
      "15-12-2026 05:00:00",
      "15-12-2026 12:30:00",
      "15-12-2026 23:59:59",
      "",
    ]);
  });
});

describe("analyzeBsSms", () => {
  it("aggregates per number, per source and per MNO without message text", () => {
    const records = parseMtSmsTable(TABLE_HTML);
    const result = analyzeBsSms(["03001234567", "8801712345678", "923009999999"], records);

    expect(result.perNumber).toEqual([
      {
        number: "03001234567",
        total: 3,
        bySource: [
          { app: "Shopee", count: 2 },
          { app: "foodpanda", count: 1 },
        ],
        byMno: [
          { mno: "Jazz", count: 2 },
          { mno: "Telenor", count: 1 },
        ],
      },
      {
        number: "8801712345678",
        total: 1,
        bySource: [{ app: "Mailchimp", count: 1 }],
        byMno: [{ mno: "Grameenphone", count: 1 }],
      },
      { number: "923009999999", total: 0, bySource: [], byMno: [] },
    ]);
    expect(result.appUsage).toEqual([
      { app: "Shopee", count: 2 },
      { app: "foodpanda", count: 1 },
      { app: "Mailchimp", count: 1 },
    ]);
    expect(result.mnoUsage).toEqual([
      { mno: "Jazz", count: 2 },
      { mno: "Telenor", count: 1 },
      { mno: "Grameenphone", count: 1 },
    ]);
    expect(JSON.stringify(result)).not.toContain("Your code is");
    expect(JSON.stringify(result)).not.toContain("Welcome!");
  });
});
