/**
 * Verify the Portal Reports feature (dev server, production Firestore —
 * read-only except one throwaway report row that is deleted at the end).
 *
 * 1. portalReports.getConfig as super admin → all three portals, no
 *    secret values anywhere in the response.
 * 2. portalReports.getConfig as a region manager → must be rejected
 *    (super-admin only).
 * 3. makeReport for superx / max / whitenoise with no credentials set
 *    locally → each must refuse cleanly with its "not configured"
 *    message (proves the guards are wired; no portal is called).
 * 4. makeReport with a future date → rejected.
 * 5. list as super admin → returns an array.
 * 6. savePortalReport upsert rule: saving the same (portal, date,
 *    period) twice keeps the same id and only updates that day's
 *    record; the throwaway row is deleted afterwards.
 * 7. saveActiveSheet/getActiveSheet round-trip (throwaway sheet;
 *    any pre-existing active sheet is restored afterwards).
 * 8. get3hStatus + run3hTick with no active sheets → every portal
 *    is skipped ("skipped-no-sheet") and no job is created.
 * 9. 3h upsert rule: saving the same (portal, date, period,
 *    windowStart) twice keeps the same id; a different windowStart
 *    on the same date is a second record. Throwaway rows deleted.
 *
 * Usage (dev server up on :3000):
 *   ./node_modules/.bin/tsx scripts/verify-portal-reports.ts
 */
import "dotenv/config";
import { getUserByEmail } from "../server/db";
import { createSessionToken } from "../server/_core/session";
import { deletePortalActiveSheet, deletePortalReport, getPortalActiveSheet, listPortalReports, savePortalActiveSheet, savePortalReport } from "../server/db";

const BASE = "http://localhost:3000/api/trpc";

async function trpcQuery(path: string, cookie?: string) {
  const res = await fetch(`${BASE}/${path}`, {
    headers: { ...(cookie ? { Cookie: cookie } : {}) },
  });
  const body = (await res.json()) as any;
  return { status: res.status, ok: res.ok && !body?.error, body };
}

async function trpcMutate(path: string, input: unknown, cookie?: string) {
  const res = await fetch(`${BASE}/${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(cookie ? { Cookie: cookie } : {}),
    },
    body: JSON.stringify({ json: input }),
  });
  const body = (await res.json()) as any;
  return { status: res.status, ok: res.ok && !body?.error, body };
}

function errMessage(body: any): string {
  return body?.error?.json?.message ?? body?.error?.message ?? JSON.stringify(body)?.slice(0, 300) ?? "";
}

async function main() {
  const superAdmin = await getUserByEmail("ffahadmustafaa@gmail.com");
  if (!superAdmin) throw new Error("super admin user not found");
  const superToken = await createSessionToken(superAdmin.openId, { name: superAdmin.name ?? "Fahad Mustafa" });
  const superCookie = `app_session_id=${superToken}`;

  const manager = await getUserByEmail("regiona01@gmail.com");
  let managerCookie = "";
  if (manager) {
    const token = await createSessionToken(manager.openId, { name: manager.name ?? "Region A" });
    managerCookie = `app_session_id=${token}`;
  }

  // 1. getConfig as super admin
  const config = await trpcQuery("portalReports.getConfig", superCookie);
  console.log("getConfig (super admin):", JSON.stringify(config.body?.result?.data?.json ?? config.body));
  if (!config.ok) throw new Error("FAIL: getConfig as super admin failed");
  const cfg = config.body.result.data.json as Record<string, { configured: boolean; detail: string }>;
  for (const portal of ["whitenoise", "max", "superx"]) {
    if (!(portal in cfg)) throw new Error(`FAIL: getConfig missing portal ${portal}`);
  }
  if (JSON.stringify(cfg).match(/password|api[_-]?key|secret/i) && JSON.stringify(cfg).includes("Configured")) {
    // The detail strings name env vars but must never carry a value.
    if (/\b[A-Za-z0-9]{16,}\b/.test(JSON.stringify(cfg))) throw new Error("FAIL: getConfig may leak a secret value");
  }
  console.log("PASS: getConfig lists all three portals, no secret values");

  // 2. getConfig as region manager must be rejected
  if (managerCookie) {
    const denied = await trpcQuery("portalReports.getConfig", managerCookie);
    if (denied.ok) throw new Error("FAIL: region manager could read portalReports.getConfig");
    console.log("PASS: region manager is rejected from portalReports (super-admin only)");
  } else {
    console.log("SKIP: no region manager user found to test the rejection");
  }

  // 3. makeReport refusals (no credentials configured locally)
  const rows = [{ number: "923001234567", tester: "Shanzy", teamLeader: "Zohaib" }];
  for (const [portal, needle] of [
    ["superx", "SUPERX_API_KEY"],
    ["max", "BITSWARESOL_PASSWORD"],
    ["whitenoise", "WHITENOISE_EMAIL"],
  ] as const) {
    const r = await trpcMutate("portalReports.makeReport", { portal, rows }, superCookie);
    const msg = errMessage(r.body);
    if (r.ok) throw new Error(`FAIL: makeReport ${portal} succeeded without credentials`);
    if (!msg.includes(needle)) throw new Error(`FAIL: makeReport ${portal} error did not name ${needle}: ${msg}`);
    console.log(`PASS: makeReport ${portal} refuses cleanly (${needle} not configured)`);
  }

  // 4. future date rejected
  const future = await trpcMutate(
    "portalReports.makeReport",
    { portal: "max", date: "2999-01-01", rows },
    superCookie,
  );
  if (future.ok) throw new Error("FAIL: makeReport accepted a future date");
  console.log("PASS: makeReport rejects a future date");

  // 5. list as super admin
  const list = await trpcQuery("portalReports.list?input=" + encodeURIComponent(JSON.stringify({ json: {} })), superCookie);
  if (!list.ok) throw new Error("FAIL: list failed: " + errMessage(list.body));
  const items = list.body?.result?.data?.json;
  if (!Array.isArray(items)) throw new Error("FAIL: list did not return an array");
  console.log(`PASS: list returns an array (${items.length} reports)`);

  // 6. upsert rule (throwaway row, deleted afterwards)
  const base = {
    portal: "max" as const,
    date: "2026-01-01",
    period: "day" as const,
    sheetName: "VERIFY-DO-NOT-USE.xlsx",
    numbersChecked: 1,
    perTester: [{ tester: "Shanzy", teamLeader: "Zohaib", total: 2 }],
    perApp: [{ app: "SHEIN", count: 2 }],
    noTesterTotal: 0,
    grandTotal: 2,
    perNumber: [{ number: "923001234567", tester: "Shanzy", teamLeader: "Zohaib", total: 2, byApp: [{ app: "SHEIN", count: 2 }] }],
  };
  let savedId = -1;
  try {
    const first = await savePortalReport(base);
    savedId = first.id;
    const second = await savePortalReport({ ...base, grandTotal: 5, perTester: [{ tester: "Shanzy", teamLeader: "Zohaib", total: 5 }] });
    if (second.id !== first.id) throw new Error(`FAIL: re-check created a second record (ids ${first.id} vs ${second.id})`);
    const sameDay = (await listPortalReports("max")).filter((r) => r.date === "2026-01-01");
    if (sameDay.length !== 1) throw new Error(`FAIL: expected exactly 1 record for 2026-01-01, found ${sameDay.length}`);
    if (sameDay[0]!.grandTotal !== 5) throw new Error("FAIL: re-check did not replace the day's totals");
    console.log("PASS: re-check replaces only the same day's report (same id, updated totals)");
  } finally {
    if (savedId > 0) {
      await deletePortalReport(savedId);
      const gone = (await listPortalReports("max")).find((r) => r.id === savedId);
      if (gone) throw new Error("FAIL: throwaway report was not deleted");
      console.log("PASS: throwaway report deleted, no residue");
    }
  }

  // 7. active sheet round-trip via tRPC (throwaway; any pre-existing
  //    active sheet is restored afterwards, so no residue is left)
  const prevFull = await getPortalActiveSheet("superx");
  try {
    const savedSheet = await trpcMutate("portalReports.saveActiveSheet", { portal: "superx", sheetName: "VERIFY-DO-NOT-USE.xlsx", rows: [{ number: "923001234567", tester: "Shanzy", teamLeader: "Zohaib" }] }, superCookie);
    if (!savedSheet.ok) throw new Error("FAIL: saveActiveSheet failed: " + errMessage(savedSheet.body));
    const after = await trpcQuery("portalReports.getActiveSheet?input=" + encodeURIComponent(JSON.stringify({ json: { portal: "superx" } })), superCookie);
    if (!after.ok) throw new Error("FAIL: getActiveSheet failed: " + errMessage(after.body));
    const afterSheet = after.body?.result?.data?.json as { sheetName: string; rowCount: number } | null;
    if (!afterSheet || afterSheet.sheetName !== "VERIFY-DO-NOT-USE.xlsx" || afterSheet.rowCount !== 1) {
      throw new Error("FAIL: getActiveSheet did not return the saved sheet: " + JSON.stringify(afterSheet));
    }
    console.log("PASS: saveActiveSheet/getActiveSheet round-trip");
  } finally {
    if (prevFull) {
      await savePortalActiveSheet("superx", prevFull.sheetName, prevFull.rows);
    } else {
      await deletePortalActiveSheet("superx");
    }
    const restored = await getPortalActiveSheet("superx");
    if (prevFull) {
      if (!restored || restored.sheetName !== prevFull.sheetName) throw new Error("FAIL: pre-existing active sheet was not restored");
    } else if (restored) {
      throw new Error("FAIL: throwaway active sheet was not deleted");
    }
    console.log("PASS: active sheet restored to its previous state, no residue");
  }

  // 8. 3-hourly status + ticker with no active sheets: every portal
  //    must be skipped and no job created. (If a real active sheet
  //    already exists, the tick is not exercised — it would start a
  //    real job — but get3hStatus still is.)
  const status = await trpcQuery("portalReports.get3hStatus", superCookie);
  if (!status.ok) throw new Error("FAIL: get3hStatus failed: " + errMessage(status.body));
  const statuses = status.body?.result?.data?.json as Array<{ portal: string; hasActiveSheet: boolean }>;
  if (!Array.isArray(statuses) || statuses.length !== 3) throw new Error("FAIL: get3hStatus did not return 3 portals");
  console.log("PASS: get3hStatus returns all three portals: " + JSON.stringify(statuses.map((s) => `${s.portal}:${s.hasActiveSheet ? "sheet" : "no-sheet"}`)));
  if (!statuses.some((s) => s.hasActiveSheet)) {
    const tick = await trpcMutate("portalReports.run3hTick", {}, superCookie);
    if (!tick.ok) throw new Error("FAIL: run3hTick failed: " + errMessage(tick.body));
    const tickResults = tick.body?.result?.data?.json as Array<{ portal: string; action: string }>;
    if (!Array.isArray(tickResults) || tickResults.length !== 3) throw new Error("FAIL: run3hTick did not return 3 portal results");
    for (const r of tickResults) {
      if (r.action !== "skipped-no-sheet") throw new Error(`FAIL: run3hTick ${r.portal} action ${r.action}, expected skipped-no-sheet`);
    }
    console.log("PASS: run3hTick skips all portals with no active sheet (no jobs created)");
  } else {
    console.log("SKIP: run3hTick not exercised — an active sheet already exists (it would start a real job)");
  }

  // 9. 3h upsert rule (throwaway rows, deleted afterwards)
  const base3h = {
    portal: "max" as const,
    date: "2026-01-02",
    period: "3h" as const,
    sheetName: "VERIFY-DO-NOT-USE.xlsx",
    numbersChecked: 1,
    perTester: [{ tester: "Shanzy", teamLeader: "Zohaib", total: 2 }],
    perApp: [{ app: "SHEIN", count: 2 }],
    perTesterApps: [{ tester: "Shanzy", teamLeader: "Zohaib", total: 2, byApp: [{ app: "SHEIN", count: 2 }] }],
    noTesterTotal: 0,
    grandTotal: 2,
    perNumber: [{ number: "923001234567", tester: "Shanzy", teamLeader: "Zohaib", total: 2, byApp: [{ app: "SHEIN", count: 2 }] }],
    windowStart: "2026-01-02T00:00:00.000Z",
    windowEnd: "2026-01-02T03:00:00.000Z",
  };
  let idA = -1;
  let idB = -1;
  try {
    const first = await savePortalReport(base3h);
    idA = first.id;
    const second = await savePortalReport({ ...base3h, grandTotal: 7 });
    if (second.id !== first.id) throw new Error(`FAIL: 3h re-check created a second record for the same window (ids ${first.id} vs ${second.id})`);
    const third = await savePortalReport({ ...base3h, windowStart: "2026-01-02T03:00:00.000Z", windowEnd: "2026-01-02T06:00:00.000Z", grandTotal: 3 });
    idB = third.id;
    if (third.id === first.id) throw new Error("FAIL: a different 3h window replaced the first window's record");
    const day3h = (await listPortalReports("max")).filter((r) => r.date === "2026-01-02" && r.period === "3h");
    if (day3h.length !== 2) throw new Error(`FAIL: expected 2 records for 2026-01-02 3h, found ${day3h.length}`);
    console.log("PASS: 3h re-check replaces only its own window; a new window is a second record");
  } finally {
    for (const id of [idA, idB]) {
      if (id > 0) await deletePortalReport(id);
    }
    const left = (await listPortalReports("max")).filter((r) => r.date === "2026-01-02" && r.period === "3h");
    if (left.length) throw new Error("FAIL: throwaway 3h reports were not deleted");
    console.log("PASS: throwaway 3h reports deleted, no residue");
  }

  console.log("ALL PORTAL REPORTS CHECKS PASSED");
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
