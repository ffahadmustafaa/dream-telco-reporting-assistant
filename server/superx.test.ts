import { describe, expect, it, vi } from "vitest";
import {
  analyzeSxSms,
  extractSxList,
  getSuperxConfig,
  isInPktDay,
  normalizeSxRecord,
  parseSuperxSms,
  parseSxTime,
} from "./superx";

const DATE = "2026-12-05"; // PKT day = 2026-12-04T19:00:00Z .. 2026-12-05T19:00:00Z

describe("parseSxTime", () => {
  it("parses ISO strings", () => {
    expect(parseSxTime("2026-12-05T10:00:00Z")).toBe(Date.UTC(2026, 11, 5, 10, 0, 0));
  });
  it("parses epoch seconds and milliseconds", () => {
    const ms = Date.UTC(2026, 11, 5, 10, 0, 0);
    expect(parseSxTime(ms / 1000)).toBe(ms);
    expect(parseSxTime(ms)).toBe(ms);
  });
  it("returns null for missing or garbage values", () => {
    expect(parseSxTime(null)).toBeNull();
    expect(parseSxTime(undefined)).toBeNull();
    expect(parseSxTime("")).toBeNull();
    expect(parseSxTime("not a date")).toBeNull();
  });
});

describe("isInPktDay", () => {
  it("treats 19:00 UTC as the PKT day boundary", () => {
    expect(isInPktDay(Date.UTC(2026, 11, 4, 19, 0, 0), DATE)).toBe(true);
    expect(isInPktDay(Date.UTC(2026, 11, 4, 18, 59, 59), DATE)).toBe(false);
    expect(isInPktDay(Date.UTC(2026, 11, 5, 18, 59, 59), DATE)).toBe(true);
    expect(isInPktDay(Date.UTC(2026, 11, 5, 19, 0, 0), DATE)).toBe(false);
  });
});

describe("extractSxList", () => {
  it("accepts a bare array", () => {
    expect(extractSxList([{ a: 1 }, { a: 2 }])).toHaveLength(2);
  });
  it("accepts an object carrying the list under data/sms/messages", () => {
    expect(extractSxList({ success: true, data: [{ a: 1 }] })).toHaveLength(1);
    expect(extractSxList({ sms: [{ a: 1 }, { a: 2 }] })).toHaveLength(2);
    expect(extractSxList({ messages: [{ a: 1 }] })).toHaveLength(1);
  });
  it("returns an empty list for anything else", () => {
    expect(extractSxList({})).toEqual([]);
    expect(extractSxList(null)).toEqual([]);
    expect(extractSxList("nope")).toEqual([]);
  });
});

describe("normalizeSxRecord", () => {
  it("reads source/destination/time from candidate fields", () => {
    expect(
      normalizeSxRecord({ service: "SHEIN", phone: "923001234567", created_at: "2026-12-05T10:00:00Z" }),
    ).toEqual({ source: "SHEIN", destination: "923001234567", timeMs: Date.UTC(2026, 11, 5, 10, 0, 0) });
  });
  it("drops records with no destination", () => {
    expect(normalizeSxRecord({ source: "SHEIN" })).toBeNull();
    expect(normalizeSxRecord(null)).toBeNull();
  });
});

describe("parseSuperxSms", () => {
  const payload = [
    { source: "SHEIN", destination: "923001234567", time: "2026-12-05T10:00:00Z" }, // in (15:00 PKT)
    { source: "SHEIN", destination: "923001234567", time: "2026-12-05T20:00:00Z" }, // out (01:00 PKT next day)
    { source: "TWILIO", destination: "923001234568", time: Date.UTC(2026, 11, 5, 2, 0, 0) / 1000 }, // in, epoch seconds
    { source: "TWILIO", destination: "923001234568", time: Date.UTC(2026, 11, 4, 18, 0, 0) }, // out, epoch ms
    { source: "NODATE", destination: "923001234569" }, // no time — kept (fail open)
    { source: "GHOST" }, // no destination — dropped
  ];

  it("keeps only this PKT day's records (plus dateless ones)", () => {
    const recs = parseSuperxSms(payload, DATE);
    expect(recs.map((r) => `${r.destination}:${r.source}`)).toEqual([
      "923001234567:SHEIN",
      "923001234568:TWILIO",
      "923001234569:NODATE",
    ]);
  });

  it("works when the list sits under data", () => {
    expect(parseSuperxSms({ success: true, data: payload }, DATE)).toHaveLength(3);
  });
});

describe("analyzeSxSms", () => {
  it("aggregates per number and per app", () => {
    const out = analyzeSxSms(
      ["923001234567", "923001234568"],
      [
        { source: "SHEIN", destination: "923001234567", timeMs: null },
        { source: "SHEIN", destination: "923001234567", timeMs: null },
        { source: "TWILIO", destination: "923001234568", timeMs: null },
      ],
    );
    expect(out.perNumber).toEqual([
      { number: "923001234567", total: 2, bySource: [{ app: "SHEIN", count: 2 }] },
      { number: "923001234568", total: 1, bySource: [{ app: "TWILIO", count: 1 }] },
    ]);
    expect(out.appUsage).toEqual([
      { app: "SHEIN", count: 2 },
      { app: "TWILIO", count: 1 },
    ]);
  });
});

describe("getSuperxConfig", () => {
  it("reads env vars and falls back to defaults", () => {
    const saved = {
      key: process.env.SUPERX_API_KEY,
      base: process.env.SUPERX_BASE_URL,
      login: process.env.SUPERX_LOGIN,
    };
    try {
      delete process.env.SUPERX_API_KEY;
      delete process.env.SUPERX_BASE_URL;
      delete process.env.SUPERX_LOGIN;
      expect(getSuperxConfig()).toEqual({ hasApiKey: false, baseUrl: "http://63.178.68.201", login: "KMT14" });
      process.env.SUPERX_API_KEY = "test-key";
      process.env.SUPERX_BASE_URL = "http://example.test";
      process.env.SUPERX_LOGIN = "OTHER";
      expect(getSuperxConfig()).toEqual({ hasApiKey: true, baseUrl: "http://example.test", login: "OTHER" });
    } finally {
      for (const [key, value] of Object.entries({
        SUPERX_API_KEY: saved.key,
        SUPERX_BASE_URL: saved.base,
        SUPERX_LOGIN: saved.login,
      })) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });
});

describe("fetchSuperxSms (mocked portal)", () => {
  it("uses ?number=, counts a 200, and treats 404 as 0 SMS", async () => {
    const { fetchSuperxSms } = await import("./superx");
    const seenUrls: string[] = [];
    const seenKeys: string[] = [];
    const stub = vi.fn(async (url: string, init: { headers: Record<string, string> }) => {
      seenUrls.push(url);
      seenKeys.push(init.headers["X-API-Key"]);
      if (url.includes("number=923001234567")) {
        return new Response(
          JSON.stringify([
            { source: "SHEIN", destination: "923001234567", time: "2026-12-05T10:00:00Z" },
            { source: "SHEIN", destination: "923001234567", time: "2026-12-05T20:00:00Z" }, // next PKT day — dropped
          ]),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      // Unregistered number → 404 means 0 SMS, not an error.
      return new Response(JSON.stringify({ detail: "Phone number is not registered for this account" }), {
        status: 404,
        headers: { "Content-Type": "application/json" },
      });
    });
    vi.stubGlobal("fetch", stub);
    try {
      const out = await fetchSuperxSms("test-key", ["923001234567", "923009999999"], "2026-12-05", "http://example.test");
      expect(seenUrls).toEqual([
        "http://example.test/v1/sms/last-30-sms?number=923001234567",
        "http://example.test/v1/sms/last-30-sms?number=923009999999",
      ]);
      expect(seenKeys).toEqual(["test-key", "test-key"]);
      expect(out.smsCount).toBe(1);
      expect(out.checkedNumbers).toBe(2);
      expect(out.perNumber).toEqual([
        { number: "923001234567", total: 1, bySource: [{ app: "SHEIN", count: 1 }] },
        { number: "923009999999", total: 0, bySource: [] },
      ]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("rejects a bad key with a plain error", async () => {
    const { fetchSuperxSms } = await import("./superx");
    vi.stubGlobal("fetch", vi.fn(async () => new Response("Unauthorized", { status: 401 })));
    try {
      await expect(fetchSuperxSms("bad-key", ["923001234567"], "2026-12-05")).rejects.toThrow("SUPERX_API_KEY");
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
