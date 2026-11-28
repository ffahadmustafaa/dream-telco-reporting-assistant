/**
 * Verify the Bitswaresol admin integration (dev server, production
 * Firestore — read-only except the check mutation itself, which only
 * reads the portal).
 *
 * 1. bitswaresol.getConfig as super admin → username/baseUrl/hasPassword.
 * 2. bitswaresol.getConfig as a region manager → must be rejected
 *    (super-admin only, same as Whitenoise).
 * 3. bitswaresol.check as super admin → without BITSWARESOL_PASSWORD set
 *    it must fail with the "not configured" message (proves the mutation
 *    is wired and the guard works). If the password IS set, it runs a
 *    real 1-number check instead and reports the shape.
 *
 * Usage (dev server up on :3000):
 *   ./node_modules/.bin/tsx scripts/verify-bitswaresol.ts
 */
import "dotenv/config";
import { getUserByEmail } from "../server/db";
import { createSessionToken } from "../server/_core/session";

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

async function main() {
  const today = new Date().toISOString().slice(0, 10);

  const superAdmin = await getUserByEmail("ffahadmustafaa@gmail.com");
  if (!superAdmin) throw new Error("super admin user not found");
  const superToken = await createSessionToken(superAdmin.openId, { name: superAdmin.name ?? "Fahad Mustafa" });
  const superCookie = `app_session_id=${superToken}`;

  // 1. getConfig as super admin
  const config = await trpcQuery("bitswaresol.getConfig", superCookie);
  console.log("getConfig (super admin):", JSON.stringify(config.body?.result?.data?.json ?? config.body));
  if (!config.ok) throw new Error("FAIL: getConfig as super admin failed");
  const cfg = config.body.result.data.json as { username: string; hasPassword: boolean; baseUrl: string };
  if (cfg.username !== "max") throw new Error(`FAIL: expected username "max", got ${cfg.username}`);
  if (!cfg.baseUrl.includes("smsportal.bitswaresol.com")) throw new Error(`FAIL: unexpected baseUrl ${cfg.baseUrl}`);
  if ("password" in cfg) throw new Error("FAIL: config leaks a password field");
  console.log("PASS: getConfig returns username/baseUrl/hasPassword, no password value");

  // 2. getConfig as region manager must be rejected
  const manager = await getUserByEmail("regiona01@gmail.com");
  if (!manager) throw new Error("manager user not found");
  const mgrToken = await createSessionToken(manager.openId, { name: manager.name ?? "Region A" });
  const mgrConfig = await trpcQuery("bitswaresol.getConfig", `app_session_id=${mgrToken}`);
  console.log(`getConfig (manager): ok=${mgrConfig.ok} status=${mgrConfig.status} (want rejected)`);
  if (mgrConfig.ok) throw new Error("FAIL: manager could read bitswaresol config — super-admin gate broken");

  // 3. check as super admin
  const check = await trpcMutate(
    "bitswaresol.check",
    { dateFrom: today, dateTo: today, numbers: ["923001234567"] },
    superCookie,
  );
  if (!cfg.hasPassword) {
    const msg = JSON.stringify(check.body);
    console.log("check without password configured:", msg.slice(0, 200));
    if (check.ok) throw new Error("FAIL: check succeeded without a password configured");
    if (!msg.includes("BITSWARESOL_PASSWORD")) throw new Error("FAIL: check error does not name the missing env var");
    console.log("PASS: check refuses cleanly until BITSWARESOL_PASSWORD is set");
  } else {
    console.log("check with password configured:", JSON.stringify(check.body?.result?.data?.json ?? check.body).slice(0, 500));
    if (!check.ok) throw new Error("FAIL: check with password configured failed");
    console.log("PASS: live check ran against the portal");
  }

  console.log("ALL PASS");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
