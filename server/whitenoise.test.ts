import { describe, expect, it } from "vitest";
import { parseWnTimeUtc } from "./whitenoise";

describe("parseWnTimeUtc", () => {
  it("parses portal timestamps as UTC", () => {
    expect(parseWnTimeUtc("2026-11-30 09:55:10")).toBe(Date.UTC(2026, 10, 30, 9, 55, 10));
    expect(parseWnTimeUtc("2026-11-29 23:51:24")).toBe(Date.UTC(2026, 10, 29, 23, 51, 24));
  });
  it("accepts a T separator and missing seconds", () => {
    expect(parseWnTimeUtc("2026-11-30T09:55:10")).toBe(Date.UTC(2026, 10, 30, 9, 55, 10));
    expect(parseWnTimeUtc("2026-11-30 09:55")).toBe(Date.UTC(2026, 10, 30, 9, 55, 0));
  });
  it("returns null for garbage", () => {
    expect(parseWnTimeUtc("")).toBeNull();
    expect(parseWnTimeUtc("not a time")).toBeNull();
    expect(parseWnTimeUtc("30-11-2026 09:55:10")).toBeNull();
  });
});
