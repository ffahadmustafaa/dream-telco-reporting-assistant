/**
 * Verify the Bitswaresol sheet-history procedures (dev server, production
 * Firestore — creates one test sheet, then deletes it; zero residue).
 *
 * 1. bitswaresol.saveSheet as super admin → returns an id.
 * 2. bitswaresol.listSheets as super admin → includes the new sheet.
 * 3. bitswaresol.getSheet as super admin → round-trips the rows.
 * 4. saveSheet again with the same fileName → updates, no duplicate.
 * 5. bitswaresol.listSheets as a region manager → must be rejected
 *    (super-admin only, same as Whitenoise).
 * 6. bitswaresol.deleteSheet as super admin → sheet gone.
 *
 * Usage (dev server up on :3000):
 *   ./node_modules/.bin/tsx scripts/verify-bitswaresol-sheets.ts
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

function data(res: { body: any }) {
  return res.body?.result?.data?.json;
}

async function main() {
  const fileName = `verify-sheet-${Date.now()}.xlsx`;
  const rows: string[][] = [
    ["92335518204", "335518204", "Pakistan", "Ufone", "Ali", "Fahad Mustafa", "3", "WhatsApp x2, Telegram x1", "Ufone"],
    ["923001234567", "3001234567", "Pakistan", "Jazz", "Ali", "Fahad Mustafa", "0", "", ""],
    ["8801712345678", "1712345678", "Bangladesh", "Grameenphone", "", "", "", "", ""],
  ];

  const superAdmin = await getUserByEmail("ffahadmustafaa@gmail.com");
  if (!superAdmin) throw new Error("super admin user not found");
  const superToken = await createSessionToken(superAdmin.openId, { name: superAdmin.name ?? "Fahad Mustafa" });
  const superCookie = `app_session_id=${superToken}`;

  const manager = await getUserByEmail("regiona01@gmail.com");
  if (!manager) throw new Error("manager user not found");
  const managerToken = await createSessionToken(manager.openId, { name: manager.name ?? "Manager" });
  const managerCookie = `app_session_id=${managerToken}`;

  // 1. save
  const saved = await trpcMutate("bitswaresol.saveSheet", { fileName, rows }, superCookie);
  if (!saved.ok) throw new Error(`FAIL: saveSheet: ${JSON.stringify(saved.body)}`);
  const id = data(saved).id as number;
  console.log("PASS: saveSheet returned id", id);

  try {
    // 2. list includes it
    const listed = await trpcQuery("bitswaresol.listSheets", superCookie);
    if (!listed.ok) throw new Error(`FAIL: listSheets: ${JSON.stringify(listed.body)}`);
    const found = (data(listed) as Array<{ id: number; fileName: string; rowCount: number }>).find((s) => s.id === id);
    if (!found || found.rowCount !== 3) throw new Error(`FAIL: listSheets missing the new sheet: ${JSON.stringify(data(listed))}`);
    console.log("PASS: listSheets includes the new sheet (3 rows)");

    // 3. get round-trips the rows
    const got = await trpcQuery(`bitswaresol.getSheet?input=${encodeURIComponent(JSON.stringify({ json: { id } }))}`, superCookie);
    if (!got.ok) throw new Error(`FAIL: getSheet: ${JSON.stringify(got.body)}`);
    const gotRows = data(got).rows as Array<Record<string, string | number>>;
    if (gotRows.length !== 3 || gotRows[0].withNdc !== "92335518204" || gotRows[0].tester !== "Ali") {
      throw new Error(`FAIL: getSheet rows mismatch: ${JSON.stringify(gotRows)}`);
    }
    if (gotRows[0].smsTotal !== 3 || gotRows[0].smsSources !== "WhatsApp x2, Telegram x1" || gotRows[0].smsMno !== "Ufone") {
      throw new Error(`FAIL: getSheet SMS fields did not round-trip: ${JSON.stringify(gotRows[0])}`);
    }
    console.log("PASS: getSheet round-trips rows with tester assignments and SMS results");

    // 4. same fileName updates instead of duplicating
    const resaved = await trpcMutate("bitswaresol.saveSheet", { fileName, rows: rows.slice(0, 2) }, superCookie);
    if (!resaved.ok) throw new Error(`FAIL: re-save: ${JSON.stringify(resaved.body)}`);
    if (data(resaved).id !== id) throw new Error("FAIL: re-save created a second sheet instead of updating");
    const listed2 = await trpcQuery("bitswaresol.listSheets", superCookie);
    const found2 = (data(listed2) as Array<{ id: number; rowCount: number }>).filter((s) => s.fileName === fileName);
    if (found2.length !== 1 || found2[0].rowCount !== 2) throw new Error(`FAIL: re-save did not update in place: ${JSON.stringify(found2)}`);
    console.log("PASS: saving the same file name updates the sheet in place");

    // 5. manager is rejected
    const denied = await trpcQuery("bitswaresol.listSheets", managerCookie);
    if (denied.ok) throw new Error("FAIL: manager could list sheets — super-admin only was expected");
    console.log("PASS: manager gets 403 on listSheets (super-admin only)");
  } finally {
    // 6. cleanup
    const deleted = await trpcMutate("bitswaresol.deleteSheet", { id }, superCookie);
    if (!deleted.ok) throw new Error(`FAIL: deleteSheet: ${JSON.stringify(deleted.body)}`);
    const listed3 = await trpcQuery("bitswaresol.listSheets", superCookie);
    const stillThere = (data(listed3) as Array<{ id: number }>).some((s) => s.id === id);
    if (stillThere) throw new Error("FAIL: sheet still listed after delete");
    console.log("PASS: deleteSheet removes the sheet — zero residue");
  }

  console.log("RESULT: sheet history verified end to end on the dev server.");
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
