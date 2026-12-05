import { useState } from "react";
import { trpc } from "@/lib/trpc";
import { loadXlsx } from "@/lib/xlsx";
import { extractNumbers } from "@/lib/phoneService";
import { buildPerTesterSheets, buildTesterSummary, type SheetRow } from "@/lib/sheetTools";
import { PortalReportHistory, PortalReportSummary, type PortalReportData } from "@/components/PortalReportSection";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { toast } from "sonner";
import { Download, Loader2 } from "lucide-react";

const today = new Date().toISOString().slice(0, 10);

/** Parse pasted numbers: one per line, commas/semicolons also accepted.
 * Keeps digit sequences of 7–15 chars, deduped, order preserved. */
function parsePastedNumbers(text: string): string[] {
  const seen = new Set<string>();
  const numbers: string[] = [];
  for (const token of text.split(/[\s,;|]+/)) {
    const digits = token.replace(/\D/g, "");
    if (digits.length < 7 || digits.length > 15 || seen.has(digits)) continue;
    seen.add(digits);
    numbers.push(digits);
  }
  return numbers;
}

async function downloadExcel(sheets: Record<string, Array<Record<string, unknown>>>, fileName: string) {
  const XLSX = await loadXlsx();
  const workbook = XLSX.utils.book_new();
  for (const [name, rows] of Object.entries(sheets)) {
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.json_to_sheet(rows.length ? rows : [{ Note: "No data" }]), name.slice(0, 31));
  }
  XLSX.writeFile(workbook, fileName, { cellStyles: true } as object);
}

type CheckResult = {
  perNumber: Array<{ number: string; total: number; bySource: Array<{ app: string; count: number }>; byMno: Array<{ mno: string; count: number }> }>;
  appUsage: Array<{ app: string; count: number }>;
  mnoUsage: Array<{ mno: string; count: number }>;
  smsCount: number;
  checkedNumbers: number;
  skippedNumbers: number;
  dateFrom: string;
  dateTo: string;
};

export function BitswaresolCheck() {
  const config = trpc.bitswaresol.getConfig.useQuery();
  const check = trpc.bitswaresol.check.useMutation();
  const [dateFrom, setDateFrom] = useState(today);
  const [dateTo, setDateTo] = useState(today);
  const [pastedText, setPastedText] = useState("");
  const [result, setResult] = useState<CheckResult | null>(null);
  const [sheetRows, setSheetRows] = useState<SheetRow[]>([]);
  const [sheetFileName, setSheetFileName] = useState("");
  const [sheetLoading, setSheetLoading] = useState(false);
  /** When the current sheet's numbers were last checked on the portal. */
  const [sheetCheckedAt, setSheetCheckedAt] = useState("");
  /** Numbers in the current upload that already exist in another saved sheet: number -> saved file name. */
  const [duplicateOf, setDuplicateOf] = useState<Record<string, string>>({});
  const [bulkTester, setBulkTester] = useState("");
  const [bulkTeamLeader, setBulkTeamLeader] = useState("");
  const [bulkService, setBulkService] = useState("All services");
  const utils = trpc.useUtils();
  const savedSheets = trpc.bitswaresol.listSheets.useQuery();
  const saveSheet = trpc.bitswaresol.saveSheet.useMutation();
  const deleteSheet = trpc.bitswaresol.deleteSheet.useMutation();
  /** Roster names for the tester / team-leader suggestions (free text still allowed). */
  const roster = trpc.roster.list.useQuery();
  const leaderNames = Array.from(new Set((roster.data?.leaders ?? []).filter(l => l.status === "ACTIVE").map(l => l.name))).sort();
  const testerNames = Array.from(new Set((roster.data?.testers ?? []).filter(t => t.status === "ACTIVE").map(t => t.name))).sort();
  const testerToLeader: Record<string, string> = {};
  for (const t of roster.data?.testers ?? []) {
    if (t.status !== "ACTIVE") continue;
    const leader = (roster.data?.leaders ?? []).find(l => l.id === t.teamLeaderId);
    if (leader && !(t.name in testerToLeader)) testerToLeader[t.name] = leader.name;
  }

  const numbers = parsePastedNumbers(pastedText);
  /** Today's saved MAX report, made from the separated sheet above. */
  const makeReport = trpc.portalReports.makeReport.useMutation();
  const [todayReport, setTodayReport] = useState<PortalReportData | null>(null);

  const makeTodayReport = async () => {
    if (!sheetRows.length) return;
    try {
      const data = await makeReport.mutateAsync({
        portal: "max",
        sheetName: sheetFileName,
        rows: sheetRows.map((r) => ({ number: r.withNdc, tester: r.tester, teamLeader: r.teamLeader })),
      });
      setTodayReport(data as unknown as PortalReportData);
      await utils.portalReports.list.invalidate();
      toast.success(`Today's report saved — ${data.grandTotal} OTP across ${data.numbersChecked} numbers`);
      document.getElementById("bs-today-report")?.scrollIntoView({ behavior: "smooth" });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "The report failed");
    }
  };

  /** Read a supervisor sheet (.xlsx/.xls/.csv), pull every number out of
   * every cell (cells may read "ufone 92335518204"), and split each into
   * with-NDC / without-NDC + country + service. */
  const handleSheetFile = async (file: File) => {
    setSheetLoading(true);
    try {
      const found = new Map<string, SheetRow>();
      const add = (text: string) => {
        for (const info of extractNumbers(text)) {
          if (!found.has(info.withNdc)) found.set(info.withNdc, { ...info, tester: "", teamLeader: "" });
        }
      };
      if (/\.csv$/i.test(file.name)) {
        for (const line of (await file.text()).split(/\r?\n/)) add(line);
      } else {
        const XLSX = await loadXlsx();
        const workbook = XLSX.read(await file.arrayBuffer());
        const sheet = workbook.Sheets[workbook.SheetNames[0]];
        const rows = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: "" }) as unknown[][];
        for (const row of rows) for (const cell of row) add(String(cell ?? ""));
      }
      const list = Array.from(found.values());
      setSheetRows(list);
      setSheetFileName(file.name);
      setSheetCheckedAt("");
      setDuplicateOf({});
      toast.success(list.length ? `${list.length} numbers separated from ${file.name}` : `No numbers found in ${file.name}`);
      // Duplicate warning: numbers already present in another saved sheet.
      try {
        const saved = await utils.bitswaresol.listSheets.fetch();
        const seen = new Map<string, string>();
        await Promise.all(saved.filter(s => s.fileName !== file.name).map(async (s) => {
          try {
            const sheet = await utils.bitswaresol.getSheet.fetch({ id: s.id });
            for (const r of sheet.rows) {
              if (!seen.has(r.withNdc)) seen.set(r.withNdc, s.fileName);
            }
          } catch { /* a sheet that fails to load is skipped */ }
        }));
        const dups: Record<string, string> = {};
        for (const r of list) {
          if (seen.has(r.withNdc)) dups[r.withNdc] = seen.get(r.withNdc)!;
        }
        setDuplicateOf(dups);
      } catch { /* history unavailable — skip the warning */ }
    } catch {
      toast.error("Could not read that sheet — try an .xlsx or .csv file");
    } finally {
      setSheetLoading(false);
    }
  };

  const updateSheetRow = (index: number, patch: Partial<Pick<SheetRow, "tester" | "teamLeader" | "service">>) => {
    setSheetRows(rows => rows.map((r, i) => (i === index ? { ...r, ...patch } : r)));
  };

  /** Set a row's tester; when the tester is on the roster and the row has
   * no team leader yet, fill in their team leader automatically. */
  const setRowTester = (index: number, name: string) => {
    setSheetRows(rows => rows.map((r, i) => {
      if (i !== index) return r;
      const leader = testerToLeader[name.trim()];
      return { ...r, tester: name, teamLeader: leader && !r.teamLeader.trim() ? leader : r.teamLeader };
    }));
  };

  /** Download a separated sheet: Numbers (+ SMS columns when the sheet was
   * checked), the per-tester summary, and one sheet per tester. */
  const downloadSheet = (rows: SheetRow[], fileName: string) => {
    const hasSms = rows.some(r => (r.smsTotal ?? 0) > 0 || (r.smsSources ?? "") !== "" || (r.smsMno ?? "") !== "");
    const rowToRecord = (r: SheetRow) => ({
      "Number (with NDC)": r.withNdc,
      "Number (without NDC)": r.withoutNdc,
      Country: r.country,
      Service: r.service,
      Tester: r.tester,
      "Team Leader": r.teamLeader,
      ...(hasSms ? { "SMS count": r.smsTotal ?? 0, Sources: r.smsSources ?? "", MNO: r.smsMno ?? "" } : {}),
    });
    const sheets: Record<string, Array<Record<string, unknown>>> = {
      Numbers: rows.map(rowToRecord),
      "Tester summary": buildTesterSummary(rows),
    };
    for (const group of buildPerTesterSheets(rows)) {
      sheets[group.name] = group.rows.map(rowToRecord);
    }
    void downloadExcel(sheets, fileName);
  };

  const useSheetForCheck = () => {
    setPastedText(sheetRows.map(r => r.withNdc).join("\n"));
    document.getElementById("bs-check-setup")?.scrollIntoView({ behavior: "smooth" });
    toast.success(`${sheetRows.length} numbers loaded into the SMS check`);
  };

  /** Run the portal check directly on the separated sheet's numbers and
   * write the per-number SMS totals onto the rows, so the download and
   * the saved sheet both keep them. */
  const runSheetCheck = async () => {
    if (!sheetRows.length) return;
    if (sheetRows.length > 2000) {
      toast.error("Too many numbers for one check — split the sheet into batches of 2000");
      return;
    }
    try {
      const data = await check.mutateAsync({ dateFrom, dateTo, numbers: sheetRows.map(r => r.withNdc) });
      setResult(data as CheckResult);
      const map: Record<string, CheckResult["perNumber"][number]> = {};
      for (const r of data.perNumber) map[r.number] = r;
      setSheetRows(rows => rows.map(r => {
        const found = map[r.withNdc];
        if (!found) return r;
        return {
          ...r,
          smsTotal: found.total,
          smsSources: found.bySource.map(a => `${a.app} x${a.count}`).join(", "),
          smsMno: found.byMno.map(a => `${a.mno} x${a.count}`).join(", "),
        };
      }));
      setSheetCheckedAt(new Date().toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }));
      toast.success(`Checked ${data.checkedNumbers} numbers — ${data.smsCount} SMS records`);
      document.getElementById("bs-results")?.scrollIntoView({ behavior: "smooth" });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "The check failed");
    }
  };

  /** Assign one tester / team leader to every row (or only one service's
   * rows). Only the fields typed in are applied; the rest stay as they are. */
  const applyBulkAssign = () => {
    if (!bulkTester.trim() && !bulkTeamLeader.trim()) {
      toast.error("Type a tester or team leader name first");
      return;
    }
    const affected = sheetRows.filter(r => bulkService === "All services" || r.service === bulkService).length;
    const bulkLeader = bulkTeamLeader.trim() || testerToLeader[bulkTester.trim()] || "";
    setSheetRows(rows => rows.map(r => {
      if (bulkService !== "All services" && r.service !== bulkService) return r;
      return {
        ...r,
        tester: bulkTester.trim() ? bulkTester.trim() : r.tester,
        teamLeader: bulkLeader ? bulkLeader : r.teamLeader,
      };
    }));
    toast.success(`Assigned ${affected} rows`);
  };

  const saveCurrentSheet = async () => {
    if (!sheetRows.length) return;
    try {
      await saveSheet.mutateAsync({
        fileName: sheetFileName || `Numbers_${new Date().toISOString().slice(0, 10)}`,
        rows: sheetRows.map(r => [
          r.withNdc, r.withoutNdc, r.country, r.service, r.tester, r.teamLeader,
          String(r.smsTotal ?? ""), r.smsSources ?? "", r.smsMno ?? "",
        ] as [string, string, string, string, string, string, string, string, string]),
      });
      await utils.bitswaresol.listSheets.invalidate();
      toast.success("Sheet saved — find it under Saved sheets");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not save the sheet");
    }
  };

  const loadSavedSheet = async (id: number) => {
    try {
      const sheet = await utils.bitswaresol.getSheet.fetch({ id });
      const rows = sheet.rows as SheetRow[];
      setSheetRows(rows);
      setSheetFileName(sheet.fileName);
      setDuplicateOf({});
      setSheetCheckedAt(rows.some(r => (r.smsTotal ?? 0) > 0 || (r.smsSources ?? "") !== "" || (r.smsMno ?? "") !== "") ? `Saved with SMS results (${new Date(sheet.updatedAt).toLocaleDateString("en-GB", { day: "numeric", month: "short" })})` : "");
      toast.success(`Loaded ${sheet.fileName} — ${sheet.rows.length} numbers`);
      document.getElementById("bs-separator")?.scrollIntoView({ behavior: "smooth" });
    } catch {
      toast.error("Could not load that sheet");
    }
  };

  const downloadSavedSheet = async (id: number, fileName: string) => {
    try {
      const sheet = await utils.bitswaresol.getSheet.fetch({ id });
      downloadSheet(sheet.rows as SheetRow[], fileName.replace(/\.xlsx?$/i, "") + "_separated.xlsx");
    } catch {
      toast.error("Could not download that sheet");
    }
  };

  const removeSavedSheet = async (id: number) => {
    try {
      await deleteSheet.mutateAsync({ id });
      await utils.bitswaresol.listSheets.invalidate();
      toast.success("Sheet deleted");
    } catch {
      toast.error("Could not delete that sheet");
    }
  };

  const run = async () => {
    if (!numbers.length) {
      toast.error("Paste at least one number first");
      return;
    }
    try {
      const data = await check.mutateAsync({ dateFrom, dateTo, numbers });
      setResult(data as CheckResult);
      toast.success(`Checked ${data.checkedNumbers} numbers — ${data.smsCount} SMS records`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "The check failed");
    }
  };

  const download = () => {
    if (!result) return;
    void downloadExcel({
      "SMS per number": result.perNumber.map(r => ({
        Number: r.number,
        "Total SMS": r.total,
        Sources: r.bySource.map(a => `${a.app} x${a.count}`).join(", ") || "—",
        MNO: r.byMno.map(a => `${a.mno} x${a.count}`).join(", ") || "—",
      })),
      "App usage": result.appUsage.map(a => ({ Application: a.app, "SMS count": a.count })),
      "MNO usage": result.mnoUsage.map(a => ({ Operator: a.mno, "SMS count": a.count })),
    }, `Bitswaresol_SMS_${result.dateFrom}_to_${result.dateTo}.xlsx`);
  };

  return <div className="space-y-6">
    <div className="mb-7">
      <p className="text-xs font-extrabold uppercase tracking-[.18em] text-[#13897f]">SMS Gateway</p>
      <h1 className="mt-2 text-2xl font-extrabold tracking-[-.035em] text-[#10233f] sm:text-3xl">Bitswaresol SMS check</h1>
      <p className="mt-2 max-w-2xl text-sm leading-6 text-slate-600">Check MT SMS records on the new company portal (smsportal.bitswaresol.com). Paste numbers, pick a date range, and get totals per application and operator. Message text is never shown.</p>
    </div>

    <Card className="border-slate-200 shadow-none">
      <CardHeader><CardTitle className="text-base">Portal login</CardTitle></CardHeader>
      <CardContent className="space-y-3">
        <div className="flex items-center gap-2 text-xs">
          <Badge className={config.data?.hasPassword ? "bg-emerald-50 text-emerald-700" : "bg-amber-50 text-amber-700"}>
            {config.data?.hasPassword ? `Configured (${config.data.username})` : "Not configured"}
          </Badge>
        </div>
        {!config.data?.hasPassword && (
          <p className="text-xs leading-5 text-amber-700">
            The portal password is not set yet. Add <code className="rounded bg-amber-50 px-1 py-0.5 font-mono">BITSWARESOL_PASSWORD</code> in
            Vercel → Settings → Environment Variables (Production), then redeploy. The password is never typed or stored in this app.
          </p>
        )}
        {config.data?.hasPassword && (
          <p className="text-xs text-slate-500">Signed in to the portal as <span className="font-medium text-slate-700">{config.data.username}</span> for each check. Results are limited to that account&apos;s assigned projects.</p>
        )}
      </CardContent>
    </Card>

    <Card id="bs-separator" className="border-slate-200 shadow-none">
      <CardHeader><CardTitle className="text-base">Separate numbers from a sheet</CardTitle><p className="text-xs text-slate-500">Upload the supervisor&apos;s sheet and it splits every number into with-NDC / without-NDC, country and service. Fill in the tester and team leader for each number, then download the finished sheet — or load the numbers straight into the SMS check below.</p></CardHeader>
      <CardContent className="space-y-4">
        <div>
          <Label className="text-xs font-semibold">Supervisor&apos;s sheet (.xlsx, .xls or .csv)</Label>
          <Input
            type="file"
            accept=".xlsx,.xls,.csv"
            disabled={sheetLoading}
            onChange={e => { const f = e.target.files?.[0]; if (f) void handleSheetFile(f); e.target.value = ""; }}
            className="mt-1.5 text-xs"
          />
          {sheetLoading && <p className="mt-2 text-xs text-slate-500">Reading the sheet…</p>}
          {sheetFileName && !sheetLoading && <p className="mt-2 text-xs text-emerald-700">{sheetRows.length} numbers from {sheetFileName}.</p>}
        </div>
        <p className="text-xs leading-5 text-slate-500">Country comes from the country code, so numbers from anywhere in the world work — Pakistan, Bangladesh, Philippines, Uzbekistan, Kyrgyzstan, Nigeria, UK, USA and more. Service comes from the number prefix where known (e.g. 335 → Ufone, 300 → Jazz); if the sheet itself names the service next to a number (e.g. &ldquo;ufone 92335518204&rdquo;), that name is used instead. A prefix shows the network a number was first issued on, so a ported number may be on another network now — service can be corrected right in the table below.</p>
        {sheetRows.length > 0 && <>
          <div className="flex flex-wrap items-end gap-3 rounded-xl border border-slate-200 bg-slate-50/70 p-3">
            <div><Label className="text-xs">Tester</Label><Input value={bulkTester} onChange={e => setBulkTester(e.target.value)} placeholder="Tester name" list="bs-tester-names" className="mt-1.5 h-8 w-36 text-xs" /></div>
            <div><Label className="text-xs">Team leader</Label><Input value={bulkTeamLeader} onChange={e => setBulkTeamLeader(e.target.value)} placeholder="Team leader" list="bs-leader-names" className="mt-1.5 h-8 w-36 text-xs" /></div>
            <div><Label className="text-xs">Apply to</Label>
              <select value={bulkService} onChange={e => setBulkService(e.target.value)} className="mt-1.5 h-8 rounded-xl border border-slate-200 bg-white px-2 text-xs text-slate-700 focus:border-emerald-400 focus:outline-none">
                <option>All services</option>
                {Array.from(new Set(sheetRows.map(r => r.service))).map(s => <option key={s}>{s}</option>)}
              </select>
            </div>
            <Button variant="outline" size="sm" onClick={applyBulkAssign}>Apply to rows</Button>
          </div>
          <datalist id="bs-tester-names">{testerNames.map(n => <option key={n} value={n} />)}</datalist>
          <datalist id="bs-leader-names">{leaderNames.map(n => <option key={n} value={n} />)}</datalist>
          <p className="text-xs leading-5 text-slate-500">Tester and team leader names suggest from the Dream Telco roster as you type — picking a roster tester fills in their team leader automatically. New names can still be typed in. The download has one sheet per tester, so each tester can be sent only their own numbers.</p>
          <div className="max-h-96 overflow-auto rounded-xl border border-slate-200">
            <table className="w-full text-left text-sm">
              <thead className="sticky top-0 border-b border-slate-100 bg-slate-50 text-[11px] uppercase tracking-wider text-slate-400"><tr><th className="px-4 py-2.5">Number (with NDC)</th><th className="px-4 py-2.5">Without NDC</th><th className="px-4 py-2.5">Country</th><th className="px-4 py-2.5">Service</th><th className="px-4 py-2.5">Tester</th><th className="px-4 py-2.5">Team Leader</th></tr></thead>
              <tbody className="divide-y divide-slate-100">
                {sheetRows.slice(0, 200).map((r, i) => <tr key={r.withNdc} className={duplicateOf[r.withNdc] ? "bg-amber-50/70 hover:bg-amber-50" : "hover:bg-slate-50/70"}>
                  <td className="px-4 py-2 font-medium text-slate-800">{r.withNdc}{duplicateOf[r.withNdc] && <span className="ml-2 rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-semibold text-amber-800">Already in {duplicateOf[r.withNdc]}</span>}</td>
                  <td className="px-4 py-2 text-slate-600">{r.withoutNdc}</td>
                  <td className="px-4 py-2 text-xs text-slate-500">{r.country}</td>
                  <td className="px-4 py-2"><Input value={r.service} onChange={e => updateSheetRow(i, { service: e.target.value })} placeholder="Service" className="h-8 w-28 text-xs" /></td>
                  <td className="px-4 py-2"><Input value={r.tester} onChange={e => setRowTester(i, e.target.value)} placeholder="Tester name" list="bs-tester-names" className="h-8 w-36 text-xs" /></td>
                  <td className="px-4 py-2"><Input value={r.teamLeader} onChange={e => updateSheetRow(i, { teamLeader: e.target.value })} placeholder="Team leader" list="bs-leader-names" className="h-8 w-36 text-xs" /></td>
                </tr>)}
              </tbody>
            </table>
          </div>
          {sheetRows.length > 200 && <p className="text-xs text-slate-500">Showing the first 200 of {sheetRows.length} numbers — the download has all of them.</p>}
          <div className="flex flex-wrap gap-3">
            <Button variant="outline" onClick={() => downloadSheet(sheetRows, `Numbers_separated_${new Date().toISOString().slice(0, 10)}.xlsx`)} className="gap-2"><Download className="h-4 w-4" />Download separated sheet</Button>
            <Button variant="outline" onClick={useSheetForCheck}>Use these numbers for SMS check</Button>
            <Button onClick={() => void runSheetCheck()} disabled={check.isPending} className="bg-emerald-600 hover:bg-emerald-700">
              {check.isPending ? <><Loader2 className="mr-2 h-4 w-4 animate-spin" />Checking…</> : "Check SMS for these numbers"}
            </Button>
            <Button variant="outline" onClick={() => void saveCurrentSheet()} disabled={saveSheet.isPending}>Save sheet</Button>
            <Button variant="ghost" onClick={() => { setSheetRows([]); setSheetFileName(""); setSheetCheckedAt(""); setDuplicateOf({}); }}>Clear</Button>
          </div>
          {sheetCheckedAt && <p className="text-xs text-emerald-700">SMS check done ({sheetCheckedAt}) — the download now includes an SMS count per number, and saving the sheet keeps the results.</p>}
          {Object.keys(duplicateOf).length > 0 && <p className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs leading-5 text-amber-800">
            {Object.keys(duplicateOf).length} number{Object.keys(duplicateOf).length === 1 ? " was" : "s were"} already in a saved sheet ({Array.from(new Set(Object.values(duplicateOf))).join(", ")}) — highlighted below. Check before assigning {Object.keys(duplicateOf).length === 1 ? "it" : "them"} again.
          </p>}
        </>}
      </CardContent>
    </Card>

    <Card id="bs-today-report" className="border-slate-200 shadow-none">
      <CardHeader>
        <CardTitle className="text-base">Today&apos;s report</CardTitle>
        <p className="text-xs text-slate-500">Make today&apos;s OTP report from the portal using the separated sheet above — per tester, per app, and no-tester totals, saved under Portal Reports. Re-checking today replaces only today&apos;s report; past days are never changed.</p>
      </CardHeader>
      <CardContent className="space-y-4">
        {sheetRows.length === 0 && (
          <p className="text-xs text-slate-500">Upload a sheet above first — the report needs the tester and team leader assigned to each number.</p>
        )}
        {sheetRows.length > 0 && (
          <div className="flex flex-wrap items-center gap-3">
            <Button onClick={() => void makeTodayReport()} disabled={makeReport.isPending} className="bg-emerald-600 hover:bg-emerald-700">
              {makeReport.isPending ? <><Loader2 className="mr-2 h-4 w-4 animate-spin" />Checking the portal…</> : "Make today's report from portal"}
            </Button>
            <p className="text-xs text-slate-500">{sheetRows.length} numbers · today (PKT day)</p>
          </div>
        )}
        {makeReport.isPending && (
          <p className="text-xs text-slate-500">Checking {sheetRows.length} numbers on the portal — this can take a few minutes for a full sheet.</p>
        )}
        {todayReport && <PortalReportSummary report={todayReport} />}
      </CardContent>
    </Card>
    <PortalReportHistory portal="max" />

    <Card className="border-slate-200 shadow-none">
      <CardHeader><CardTitle className="text-base">Saved sheets</CardTitle><p className="text-xs text-slate-500">Sheets you saved stay here — load one back to edit its assignments, or download it again. Saving a file name that already exists updates that sheet.</p></CardHeader>
      <CardContent>
        {savedSheets.isPending && <p className="text-xs text-slate-500">Loading saved sheets…</p>}
        {savedSheets.data && savedSheets.data.length === 0 && <p className="text-xs text-slate-500">No saved sheets yet. Upload a sheet above, assign testers, then press Save sheet.</p>}
        {savedSheets.data && savedSheets.data.length > 0 && <div className="divide-y divide-slate-100">
          {savedSheets.data.map(s => <div key={s.id} className="flex flex-wrap items-center gap-3 py-3">
            <div className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium text-slate-800">{s.fileName}</p>
              <p className="text-xs text-slate-500">{s.rowCount} numbers · {new Date(s.updatedAt).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}</p>
            </div>
            <div className="flex gap-2">
              <Button variant="outline" size="sm" onClick={() => void loadSavedSheet(s.id)}>Load</Button>
              <Button variant="outline" size="sm" onClick={() => void downloadSavedSheet(s.id, s.fileName)}>Download</Button>
              <Button variant="ghost" size="sm" onClick={() => void removeSavedSheet(s.id)} disabled={deleteSheet.isPending}>Delete</Button>
            </div>
          </div>)}
        </div>}
      </CardContent>
    </Card>

    <Card id="bs-check-setup" className="border-slate-200 shadow-none">
      <CardHeader><CardTitle className="text-base">Check setup</CardTitle></CardHeader>
      <CardContent className="space-y-5">
        <div>
          <Label className="text-xs font-semibold">Numbers to check</Label>
          <p className="mt-1 text-xs text-slate-500">Paste from the Excel sheet — one number per line (commas also work). Pakistani numbers can be 03…, 92… or +92….</p>
          <textarea
            value={pastedText}
            onChange={e => setPastedText(e.target.value)}
            placeholder={"03001234567\n923001234567\n8801712345678"}
            rows={6}
            className="mt-1.5 w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs text-slate-700 placeholder:text-slate-400 focus:border-emerald-400 focus:outline-none"
          />
          {pastedText.trim() && (
            <p className="mt-1 text-xs text-emerald-700">{numbers.length} numbers ready.</p>
          )}
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <div><Label className="text-xs">From date</Label><Input type="date" value={dateFrom} onChange={e => setDateFrom(e.target.value)} className="mt-1.5" /></div>
          <div><Label className="text-xs">To date</Label><Input type="date" value={dateTo} onChange={e => setDateTo(e.target.value)} className="mt-1.5" /></div>
        </div>
      </CardContent>
    </Card>

    <div className="flex gap-3">
      <Button disabled={check.isPending || !numbers.length} onClick={() => void run()} className="bg-emerald-600 hover:bg-emerald-700">
        {check.isPending ? <><Loader2 className="mr-2 h-4 w-4 animate-spin" />Checking…</> : "Check SMS"}
      </Button>
      {result && <Button variant="outline" onClick={download} className="gap-2"><Download className="h-4 w-4" />Download Excel</Button>}
    </div>

    {result && <>
      <Card id="bs-results" className="border-slate-200 shadow-none">
        <CardHeader><div><CardTitle className="text-base">Results</CardTitle><p className="text-xs text-slate-500">{result.smsCount} SMS across {result.checkedNumbers} numbers · {result.dateFrom} → {result.dateTo}{result.skippedNumbers > 0 ? ` · ${result.skippedNumbers} invalid entries skipped` : ""}</p></div></CardHeader>
        <CardContent className="p-0"><div className="overflow-x-auto"><table className="w-full text-left text-sm"><thead className="border-y border-slate-100 bg-slate-50/70 text-[11px] uppercase tracking-wider text-slate-400"><tr><th className="px-6 py-3">Number</th><th className="px-6 py-3 text-right">Total SMS</th><th className="px-6 py-3">Sources</th><th className="px-6 py-3">MNO</th></tr></thead><tbody className="divide-y divide-slate-100">{result.perNumber.map((r, i) => <tr key={i} className="hover:bg-slate-50/70"><td className="px-6 py-3.5 font-medium text-slate-800">{r.number}</td><td className="px-6 py-3.5 text-right font-bold text-slate-900">{r.total}</td><td className="px-6 py-3.5 text-xs text-slate-500">{r.bySource.map(a => `${a.app} x${a.count}`).join(", ") || "—"}</td><td className="px-6 py-3.5 text-xs text-slate-500">{r.byMno.map(a => `${a.mno} x${a.count}`).join(", ") || "—"}</td></tr>)}</tbody></table></div></CardContent>
      </Card>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card className="border-slate-200 shadow-none">
          <CardHeader><CardTitle className="text-base">Application usage</CardTitle><p className="text-xs text-slate-500">Total SMS grouped by source application.</p></CardHeader>
          <CardContent className="p-0"><div className="overflow-x-auto"><table className="w-full text-left text-sm"><thead className="border-y border-slate-100 bg-slate-50/70 text-[11px] uppercase tracking-wider text-slate-400"><tr><th className="px-6 py-3">Application</th><th className="px-6 py-3 text-right">SMS count</th></tr></thead><tbody className="divide-y divide-slate-100">{result.appUsage.map((a, i) => <tr key={i} className="hover:bg-slate-50/70"><td className="px-6 py-3.5 font-medium text-slate-800">{a.app}</td><td className="px-6 py-3.5 text-right font-bold text-slate-900">{a.count}</td></tr>)}{!result.appUsage.length && <tr><td colSpan={2} className="px-6 py-16 text-center text-sm text-slate-400">No SMS for this range.</td></tr>}</tbody></table></div></CardContent>
        </Card>
        <Card className="border-slate-200 shadow-none">
          <CardHeader><CardTitle className="text-base">Operator (MNO) usage</CardTitle><p className="text-xs text-slate-500">Total SMS grouped by mobile operator.</p></CardHeader>
          <CardContent className="p-0"><div className="overflow-x-auto"><table className="w-full text-left text-sm"><thead className="border-y border-slate-100 bg-slate-50/70 text-[11px] uppercase tracking-wider text-slate-400"><tr><th className="px-6 py-3">Operator</th><th className="px-6 py-3 text-right">SMS count</th></tr></thead><tbody className="divide-y divide-slate-100">{result.mnoUsage.map((a, i) => <tr key={i} className="hover:bg-slate-50/70"><td className="px-6 py-3.5 font-medium text-slate-800">{a.mno}</td><td className="px-6 py-3.5 text-right font-bold text-slate-900">{a.count}</td></tr>)}{!result.mnoUsage.length && <tr><td colSpan={2} className="px-6 py-16 text-center text-sm text-slate-400">No SMS for this range.</td></tr>}</tbody></table></div></CardContent>
        </Card>
      </div>
    </>}
  </div>;
}
