/**
 * Verify the Portal Reports feature on PRODUCTION:
 * 1. portalReports.getConfig (is the new code live? which portals configured?)
 * 2. portalReports.get3hStatus (3-hourly ticker state)
 * 3. If MAX is configured, run a 1-number live check for today via the
 *    portalReports router to prove the portal check works end-to-end.
 *
 * Usage:
 *   ./node_modules/.bin/tsx scripts/verify-portal-reports-prod.ts
 */
import "dotenv/config";
import { getUserByEmail } from "../server/db";
import { createSessionToken } from "../server/_core/session";

const BASE = "https://dream-telco-reporting-assistant.vercel.app/api/trpc";

async function callTrpc(path: string, cookie: string, input?: unknown) {
  const res = await fetch(`${BASE}/${path}`, {
    method: input === undefined ? "GET" : "POST",
    headers: { "content-type": "application/json", Cookie: cookie },
    body: input === undefined ? undefined : JSON.stringify({ json: input }),
  });
  return (await res.json()) as any;
}

async function main() {
  const today = new Date().toISOString().slice(0, 10);
  const superAdmin = await getUserByEmail("ffahadmustafaa@gmail.com");
  if (!superAdmin) throw new Error("super admin user not found");
  const token = await createSessionToken(superAdmin.openId, { name: superAdmin.name ?? "Fahad Mustafa" });
  const cookie = `app_session_id=${token}`;

  const configBody = await callTrpc("portalReports.getConfig", cookie);
  if (configBody?.error) {
    console.log("getConfig error:", JSON.stringify(configBody.error.json ?? configBody.error).slice(0, 300));
    console.log("RESULT: Portal Reports code is NOT live on production yet — promote the latest deployment in Vercel first.");
    return;
  }
  console.log("getConfig (production):", JSON.stringify(configBody.result.data.json, null, 1));

  const statusBody = await callTrpc("portalReports.get3hStatus", cookie);
  if (statusBody?.error) {
    console.log("get3hStatus error:", JSON.stringify(statusBody.error.json ?? statusBody.error).slice(0, 300));
  } else {
    console.log("get3hStatus (production):", JSON.stringify(statusBody.result.data.json, null, 1));
  }

  const cfg = configBody.result.data.json as any;
  const maxCfg = cfg?.portals?.max ?? cfg?.max;
  if (maxCfg?.configured) {
    const checkBody = await callTrpc("portalReports.makeReport", cookie, {
      portal: "max",
      date: today,
      sheetName: "prod-verify",
      rows: [{ number: "923001234567", tester: "", teamLeader: "" }],
    });
    if (checkBody?.error) {
      console.log("makeReport (max) error:", JSON.stringify(checkBody.error.json ?? checkBody.error).slice(0, 400));
      console.log("RESULT: code is live and MAX is configured, but the live check failed — see the error above.");
      return;
    }
    console.log("makeReport (max) result:", JSON.stringify(checkBody.result.data.json).slice(0, 500));
    console.log("RESULT: LIVE — Portal Reports code + MAX check work from production.");
  } else {
    console.log("RESULT: code is live but MAX is not configured on production — check BITSWARESOL_PASSWORD in Vercel env vars.");
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
