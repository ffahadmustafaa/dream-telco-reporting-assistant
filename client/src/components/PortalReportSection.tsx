import { useState } from "react";
import { trpc } from "@/lib/trpc";
import { loadXlsx } from "@/lib/xlsx";
import { extractNumbers } from "@/lib/phoneService";
import { buildPerTesterSheets, type SheetRow } from "@/lib/sheetTools";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { toast } from "sonner";
import { ChevronDown, Download, Loader2, Trash2 } from "lucide-react";

export type PortalId = "whitenoise" | "max" | "superx";

export const PORTAL_META: Record<PortalId, { label: string; hint: string }> = {
  whitenoise: {
    label: "Whitenoise",
    hint: "OTP records on whitenoise.one. Duplicates are unchecked (dup=0) and the PKT day is used, so today's report covers 19:00 yesterday → 19:00 today UTC.",
  },
  max: {
    label: "MAX (Bitswaresol)",
    hint: "MT SMS records on the new company portal (smsportal.bitswaresol.com). Today's report uses the portal's own PKT day.",
  },
  superx: {
    label: "SuperX",
    hint: "Last-30-SMS per number on the SuperX portal (63.178.68.201), filtered to today (PKT). Needs the SUPERX_API_KEY.",
  },
};

/** A saved portal report, as returned by the portalReports router. Dates arrive as ISO strings. */
export type PortalReportData = {
  id: number;
  portal: PortalId;
  date: string;
  period: string;
  windowStart?: string | null;
  windowEnd?: string | null;
  sheetName: string;
  numbersChecked: number;
  perTester: Array<{ tester: string; teamLeader: string; total: number }>;
  /** Per-tester application breakdown — 3-hourly reports only, never daily. */
  perTesterApps?: Array<{ tester: string; apps: Array<{ app: string; count: number }> }>;
  perApp: Array<{ app: string; count: number }>;
  noTesterTotal: number;
  grandTotal: number;
  perNumber?: Array<{
    number: string;
    tester: string;
    teamLeader: string;
    total: number;
    byApp: Array<{ app: string; count: number }>;
  }>;
  createdAt: string;
  updatedAt: string;
  checkedNumbers?: number;
  skippedNumbers?: number;
};

const CONFIG_HINT: Record<PortalId, string> = {
  whitenoise:
    "Add WHITENOISE_EMAIL and WHITENOISE_PASSWORD in Vercel → Settings → Environment Variables (Production), then redeploy. They are never typed or stored in this app.",
  max: "Add BITSWARESOL_PASSWORD in Vercel → Settings → Environment Variables (Production), then redeploy. The password is never typed or stored in this app.",
  superx:
    "Add SUPERX_API_KEY in Vercel → Settings → Environment Variables (Production), then redeploy. The key is never typed or stored in this app.",
};

/**
 * Download a saved report as Excel: a Summary sheet, per-tester totals,
 * per-number rows, app usage, and one sheet per tester. Numbers with no
 * tester are counted in the Summary totals only — they are never listed
 * as rows, same as the chat reports.
 */
export async function downloadPortalReportExcel(report: PortalReportData) {
  const XLSX = await loadXlsx();
  const workbook = XLSX.utils.book_new();
  const testerRows = (report.perNumber ?? []).filter((r) => r.tester.trim());
  const rowToRecord = (r: (typeof testerRows)[number]) => ({
    Number: r.number,
    Tester: r.tester || "—",
    "Team Leader": r.teamLeader || "—",
    "Total OTP": r.total,
    Sources: r.byApp.map((a) => `${a.app} x${a.count}`).join(", ") || "—",
  });
  const sheets: Record<string, Array<Record<string, unknown>>> = {
    Summary: [
      {
        Portal: PORTAL_META[report.portal].label,
        Date: report.date,
        Sheet: report.sheetName || "—",
        "Numbers checked": report.numbersChecked,
        "Testers total": report.grandTotal - report.noTesterTotal,
        "No tester": report.noTesterTotal,
        "Grand total": report.grandTotal,
      },
    ],
    "Per tester": report.perTester.map((t) => ({
      Tester: t.tester,
      "Team Leader": t.teamLeader || "—",
      "Total OTP": t.total,
    })),
    "Per number": testerRows.map(rowToRecord),
    "App usage": report.perApp.map((a) => ({ Application: a.app, "OTP count": a.count })),
  };
  const sheetRows: SheetRow[] = testerRows.map((r) => ({
    withNdc: r.number,
    withoutNdc: "",
    country: "",
    countryCode: "",
    service: "",
    tester: r.tester,
    teamLeader: r.teamLeader,
    smsTotal: r.total,
    smsSources: r.byApp.map((a) => `${a.app} x${a.count}`).join(", "),
  }));
  const sheetRowToRecord = (r: SheetRow) => ({
    Number: r.withNdc,
    Tester: r.tester || "—",
    "Team Leader": r.teamLeader || "—",
    "Total OTP": r.smsTotal ?? 0,
    Sources: r.smsSources ?? "",
  });
  for (const group of buildPerTesterSheets(sheetRows)) {
    sheets[group.name] = group.rows.map(sheetRowToRecord);
  }
  for (const [name, rows] of Object.entries(sheets)) {
    XLSX.utils.book_append_sheet(
      workbook,
      XLSX.utils.json_to_sheet(rows.length ? rows : [{ Note: "No data" }]),
      name.slice(0, 31),
    );
  }
  XLSX.writeFile(workbook, `Portal_Report_${report.portal}_${report.date}.xlsx`, { cellStyles: true } as object);
}

/** Per-tester + per-app totals for one saved report, with an Excel download. */
export function PortalReportSummary({ report }: { report: PortalReportData }) {
  const testerTotal = report.grandTotal - report.noTesterTotal;
  const is3h = report.period === "3h";
  const windowLabel =
    is3h && report.windowStart && report.windowEnd
      ? ` · ${new Date(report.windowStart).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}–${new Date(report.windowEnd).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })} PKT`
      : "";
  const appsByTester = new Map((report.perTesterApps ?? []).map((t) => [t.tester.toLowerCase(), t.apps]));
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-3">
        <div className="grid flex-1 grid-cols-2 gap-3 sm:grid-cols-4">
          <div className="rounded-xl border border-slate-200 px-4 py-3">
            <p className="text-[11px] uppercase tracking-wider text-slate-400">Testers total</p>
            <p className="mt-1 text-xl font-extrabold text-slate-900">{testerTotal}</p>
          </div>
          <div className="rounded-xl border border-slate-200 px-4 py-3">
            <p className="text-[11px] uppercase tracking-wider text-slate-400">No tester</p>
            <p className="mt-1 text-xl font-extrabold text-slate-900">{report.noTesterTotal}</p>
          </div>
          <div className="rounded-xl border border-slate-200 px-4 py-3">
            <p className="text-[11px] uppercase tracking-wider text-slate-400">Grand total</p>
            <p className="mt-1 text-xl font-extrabold text-slate-900">{report.grandTotal}</p>
          </div>
          <div className="rounded-xl border border-slate-200 px-4 py-3">
            <p className="text-[11px] uppercase tracking-wider text-slate-400">Numbers checked</p>
            <p className="mt-1 text-xl font-extrabold text-slate-900">{report.numbersChecked}</p>
          </div>
        </div>
        <Button variant="outline" onClick={() => void downloadPortalReportExcel(report)} className="gap-2">
          <Download className="h-4 w-4" /> Download Excel
        </Button>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card className="border-slate-200 shadow-none">
          <CardHeader>
            <CardTitle className="text-base">Per tester{is3h ? " — last 3 hours" : ""}</CardTitle>
            <p className="text-xs text-slate-500">
              {report.date} · {report.sheetName || "no sheet name"}
              {windowLabel}
            </p>
          </CardHeader>
          <CardContent className="p-0">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="border-y border-slate-100 bg-slate-50/70 text-[11px] uppercase tracking-wider text-slate-400">
                  <tr>
                    <th className="px-6 py-3">Tester</th>
                    <th className="px-6 py-3">Team Leader</th>
                    <th className="px-6 py-3 text-right">OTP</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {report.perTester.map((t) => {
                    const apps = appsByTester.get(t.tester.toLowerCase()) ?? [];
                    return (
                      <tr key={t.tester} className="hover:bg-slate-50/70">
                        <td className="px-6 py-3.5 font-medium text-slate-800">
                          {t.tester}
                          {apps.length > 0 && (
                            <span className="mt-0.5 block text-xs font-normal text-slate-500">
                              {apps.map((a) => `${a.app} ${a.count}`).join(" · ")}
                            </span>
                          )}
                        </td>
                        <td className="px-6 py-3.5 text-slate-600">{t.teamLeader || "—"}</td>
                        <td className="px-6 py-3.5 text-right font-bold text-slate-900">{t.total}</td>
                      </tr>
                    );
                  })}
                  {!report.perTester.length && (
                    <tr>
                      <td colSpan={3} className="px-6 py-16 text-center text-sm text-slate-400">
                        No tester had OTPs today.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>
        <Card className="border-slate-200 shadow-none">
          <CardHeader>
            <CardTitle className="text-base">Per application</CardTitle>
            <p className="text-xs text-slate-500">Total OTP grouped by source application.</p>
          </CardHeader>
          <CardContent className="p-0">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="border-y border-slate-100 bg-slate-50/70 text-[11px] uppercase tracking-wider text-slate-400">
                  <tr>
                    <th className="px-6 py-3">Application</th>
                    <th className="px-6 py-3 text-right">OTP count</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {report.perApp.map((a) => (
                    <tr key={a.app} className="hover:bg-slate-50/70">
                      <td className="px-6 py-3.5 font-medium text-slate-800">{a.app}</td>
                      <td className="px-6 py-3.5 text-right font-bold text-slate-900">{a.count}</td>
                    </tr>
                  ))}
                  {!report.perApp.length && (
                    <tr>
                      <td colSpan={2} className="px-6 py-16 text-center text-sm text-slate-400">
                        No OTPs today.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>
      </div>

      {report.perNumber && report.perNumber.length > 0 && (
        <Card className="border-slate-200 shadow-none">
          <CardHeader>
            <CardTitle className="text-base">Per number</CardTitle>
            <p className="text-xs text-slate-500">Numbers with no OTP are left out, same as the chat reports.</p>
          </CardHeader>
          <CardContent className="p-0">
            <div className="max-h-96 overflow-auto">
              <table className="w-full text-left text-sm">
                <thead className="sticky top-0 border-y border-slate-100 bg-slate-50 text-[11px] uppercase tracking-wider text-slate-400">
                  <tr>
                    <th className="px-6 py-3">Number</th>
                    <th className="px-6 py-3">Tester</th>
                    <th className="px-6 py-3 text-right">OTP</th>
                    <th className="px-6 py-3">Sources</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {report.perNumber
                    .filter((r) => r.total > 0)
                    .map((r) => (
                      <tr key={r.number} className="hover:bg-slate-50/70">
                        <td className="px-6 py-3.5 font-medium text-slate-800">{r.number}</td>
                        <td className="px-6 py-3.5 text-slate-600">{r.tester || "—"}</td>
                        <td className="px-6 py-3.5 text-right font-bold text-slate-900">{r.total}</td>
                        <td className="px-6 py-3.5 text-xs text-slate-500">
                          {r.byApp.map((a) => `${a.app} x${a.count}`).join(", ") || "—"}
                        </td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  );
}

/** Saved reports for one portal: newest first, expandable per report. */
export function PortalReportHistory({ portal }: { portal: PortalId }) {
  const utils = trpc.useUtils();
  const history = trpc.portalReports.list.useQuery({ portal });
  const deleteReport = trpc.portalReports.delete.useMutation({
    onSuccess: () => void utils.portalReports.list.invalidate(),
  });
  const [openId, setOpenId] = useState<number | null>(null);

  const download = async (id: number) => {
    try {
      const full = await utils.portalReports.get.fetch({ id });
      await downloadPortalReportExcel(full as unknown as PortalReportData);
    } catch {
      toast.error("Could not download that report");
    }
  };

  return (
    <Card className="border-slate-200 shadow-none">
      <CardHeader>
        <CardTitle className="text-base">Reports history</CardTitle>
        <p className="text-xs text-slate-500">
          One report per day. Re-checking a day replaces only that day&apos;s report — past days are never changed.
        </p>
      </CardHeader>
      <CardContent>
        {history.isPending && <p className="text-xs text-slate-500">Loading reports…</p>}
        {history.data && history.data.length === 0 && (
          <p className="text-xs text-slate-500">No reports yet for {PORTAL_META[portal].label}. Make today&apos;s report above.</p>
        )}
        {history.data && history.data.length > 0 && (
          <div className="divide-y divide-slate-100">
            {history.data.map((r) => {
              const report = r as unknown as PortalReportData;
              const open = openId === report.id;
              return (
                <div key={report.id} className="py-3">
                  <div className="flex flex-wrap items-center gap-3">
                    <button
                      type="button"
                      onClick={() => setOpenId(open ? null : report.id)}
                      className="flex min-w-0 flex-1 items-center gap-2 text-left"
                    >
                      <ChevronDown className={`h-4 w-4 shrink-0 text-slate-400 transition-transform ${open ? "rotate-180" : ""}`} />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-medium text-slate-800">
                          {report.date} · {report.sheetName || "no sheet name"}
                          <span className="ml-2 rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-semibold text-slate-600">
                            {report.period === "3h" ? "3-hour" : "Daily"}
                          </span>
                        </span>
                        <span className="text-xs text-slate-500">
                          {report.grandTotal} OTP · {report.numbersChecked} numbers
                          {report.period === "3h" && report.windowStart && report.windowEnd
                            ? ` · ${new Date(report.windowStart).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}–${new Date(report.windowEnd).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })} PKT`
                            : ""}
                        </span>
                      </span>
                    </button>
                    <div className="flex gap-2">
                      <Button variant="outline" size="sm" onClick={() => void download(report.id)}>
                        Download
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => void deleteReport.mutateAsync({ id: report.id })}
                        disabled={deleteReport.isPending}
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </div>
                  </div>
                  {open && (
                    <div className="mt-3 grid gap-4 pl-6 sm:grid-cols-2">
                      <div>
                        <p className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-slate-400">Per tester</p>
                        {report.perTester.map((t) => {
                          const apps = (report.perTesterApps ?? []).find((a) => a.tester.toLowerCase() === t.tester.toLowerCase())?.apps ?? [];
                          return (
                            <div key={t.tester} className="py-0.5">
                              <p className="flex justify-between text-sm text-slate-700">
                                <span>
                                  {t.tester} <span className="text-xs text-slate-400">({t.teamLeader || "—"})</span>
                                </span>
                                <span className="font-bold">{t.total}</span>
                              </p>
                              {apps.length > 0 && (
                                <p className="pl-1 text-xs text-slate-500">{apps.map((a) => `${a.app} ${a.count}`).join(" · ")}</p>
                              )}
                            </div>
                          );
                        })}
                        <p className="flex justify-between border-t border-slate-100 pt-1 text-sm text-slate-700">
                          <span>No tester</span>
                          <span className="font-bold">{report.noTesterTotal}</span>
                        </p>
                      </div>
                      <div>
                        <p className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-slate-400">Per application</p>
                        {report.perApp.map((a) => (
                          <p key={a.app} className="flex justify-between py-0.5 text-sm text-slate-700">
                            <span>{a.app}</span>
                            <span className="font-bold">{a.count}</span>
                          </p>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

/**
 * One portal's section inside Portal Reports: upload a numbers sheet,
 * separate it into with-NDC / without-NDC + country + service, assign
 * tester / team leader per number, then make today's report from the
 * portal. The report is saved and listed in the history below.
 */
export function PortalReportSection({ portal }: { portal: PortalId }) {
  const config = trpc.portalReports.getConfig.useQuery();
  const makeReport = trpc.portalReports.makeReport.useMutation();
  const saveActiveSheet = trpc.portalReports.saveActiveSheet.useMutation();
  const activeSheet = trpc.portalReports.getActiveSheet.useQuery({ portal });
  const [sheetRows, setSheetRows] = useState<SheetRow[]>([]);
  const [sheetFileName, setSheetFileName] = useState("");
  const [sheetLoading, setSheetLoading] = useState(false);
  const [report, setReport] = useState<PortalReportData | null>(null);
  const [bulkTester, setBulkTester] = useState("");
  const [bulkTeamLeader, setBulkTeamLeader] = useState("");
  const [bulkService, setBulkService] = useState("All services");
  const utils = trpc.useUtils();
  const roster = trpc.roster.list.useQuery();
  const leaderNames = Array.from(
    new Set((roster.data?.leaders ?? []).filter((l) => l.status === "ACTIVE").map((l) => l.name)),
  ).sort();
  const testerNames = Array.from(
    new Set((roster.data?.testers ?? []).filter((t) => t.status === "ACTIVE").map((t) => t.name)),
  ).sort();
  const testerToLeader: Record<string, string> = {};
  for (const t of roster.data?.testers ?? []) {
    if (t.status !== "ACTIVE") continue;
    const leader = (roster.data?.leaders ?? []).find((l) => l.id === t.teamLeaderId);
    if (leader && !(t.name in testerToLeader)) testerToLeader[t.name] = leader.name;
  }

  const portalConfig = config.data?.[portal];
  const meta = PORTAL_META[portal];

  /** Read a supervisor sheet (.xlsx/.xls/.csv) and split every number
   * into with-NDC / without-NDC + country + service. */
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
      setReport(null);
      toast.success(list.length ? `${list.length} numbers separated from ${file.name}` : `No numbers found in ${file.name}`);
    } catch {
      toast.error("Could not read that sheet — try an .xlsx or .csv file");
    } finally {
      setSheetLoading(false);
    }
  };

  const updateSheetRow = (index: number, patch: Partial<Pick<SheetRow, "tester" | "teamLeader" | "service">>) => {
    setSheetRows((rows) => rows.map((r, i) => (i === index ? { ...r, ...patch } : r)));
  };

  const setRowTester = (index: number, name: string) => {
    setSheetRows((rows) =>
      rows.map((r, i) => {
        if (i !== index) return r;
        const leader = testerToLeader[name.trim()];
        return { ...r, tester: name, teamLeader: leader && !r.teamLeader.trim() ? leader : r.teamLeader };
      }),
    );
  };

  const applyBulkAssign = () => {
    if (!bulkTester.trim() && !bulkTeamLeader.trim()) {
      toast.error("Type a tester or team leader name first");
      return;
    }
    const affected = sheetRows.filter((r) => bulkService === "All services" || r.service === bulkService).length;
    const bulkLeader = bulkTeamLeader.trim() || testerToLeader[bulkTester.trim()] || "";
    setSheetRows((rows) =>
      rows.map((r) => {
        if (bulkService !== "All services" && r.service !== bulkService) return r;
        return {
          ...r,
          tester: bulkTester.trim() ? bulkTester.trim() : r.tester,
          teamLeader: bulkLeader ? bulkLeader : r.teamLeader,
        };
      }),
    );
    toast.success(`Assigned ${affected} rows`);
  };

  const makeTodayReport = async () => {
    if (!sheetRows.length) return;
    if (sheetRows.length > 2000) {
      toast.error("Too many numbers for one report — split the sheet into batches of 2000");
      return;
    }
    try {
      const data = await makeReport.mutateAsync({
        portal,
        sheetName: sheetFileName,
        rows: sheetRows.map((r) => ({ number: r.withNdc, tester: r.tester, teamLeader: r.teamLeader })),
      });
      setReport(data as unknown as PortalReportData);
      await utils.portalReports.list.invalidate();
      await utils.portalReports.getActiveSheet.invalidate();
      toast.success(`Today's report saved — ${data.grandTotal} OTP across ${data.numbersChecked} numbers`);
      document.getElementById("portal-report-result")?.scrollIntoView({ behavior: "smooth" });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "The report failed");
    }
  };

  /** Save the current sheet (with its tester assignments) as the active
   * sheet — the automatic 3-hourly job checks this sheet's numbers. */
  const setActiveSheet = async () => {
    if (!sheetRows.length) return;
    try {
      await saveActiveSheet.mutateAsync({
        portal,
        sheetName: sheetFileName,
        rows: sheetRows.map((r) => ({ number: r.withNdc, tester: r.tester, teamLeader: r.teamLeader })),
      });
      await utils.portalReports.getActiveSheet.invalidate();
      toast.success("Active sheet set — the 3-hourly reports will check these numbers");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not set the active sheet");
    }
  };

  return (
    <div className="space-y-6">
      <Card className="border-slate-200 shadow-none">
        <CardHeader>
          <CardTitle className="text-base">Portal login</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="flex items-center gap-2 text-xs">
            <Badge className={portalConfig?.configured ? "bg-emerald-50 text-emerald-700" : "bg-amber-50 text-amber-700"}>
              {portalConfig?.configured ? `Configured — ${portalConfig.detail}` : "Not configured"}
            </Badge>
          </div>
          {portalConfig && !portalConfig.configured && (
            <p className="text-xs leading-5 text-amber-700">{CONFIG_HINT[portal]}</p>
          )}
          {portalConfig?.configured && <p className="text-xs text-slate-500">{meta.hint}</p>}
        </CardContent>
      </Card>

      <Card className="border-slate-200 shadow-none">
        <CardHeader>
          <CardTitle className="text-base">Upload the numbers sheet</CardTitle>
          <p className="text-xs text-slate-500">
            Upload the supervisor&apos;s sheet and it splits every number into with-NDC / without-NDC, country and
            service. Fill in the tester and team leader for each number, then make today&apos;s report from the portal.
          </p>
        </CardHeader>
        <CardContent className="space-y-4">
          <div>
            <Label className="text-xs font-semibold">Numbers sheet (.xlsx, .xls or .csv)</Label>
            <Input
              type="file"
              accept=".xlsx,.xls,.csv"
              disabled={sheetLoading}
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void handleSheetFile(f);
                e.target.value = "";
              }}
              className="mt-1.5 text-xs"
            />
            {sheetLoading && <p className="mt-2 text-xs text-slate-500">Reading the sheet…</p>}
            {sheetFileName && !sheetLoading && (
              <p className="mt-2 text-xs text-emerald-700">
                {sheetRows.length} numbers from {sheetFileName}.
              </p>
            )}
          </div>
          {sheetRows.length > 0 && (
            <>
              <div className="flex flex-wrap items-end gap-3 rounded-xl border border-slate-200 bg-slate-50/70 p-3">
                <div>
                  <Label className="text-xs">Tester</Label>
                  <Input
                    value={bulkTester}
                    onChange={(e) => setBulkTester(e.target.value)}
                    placeholder="Tester name"
                    list={`pr-tester-names-${portal}`}
                    className="mt-1.5 h-8 w-36 text-xs"
                  />
                </div>
                <div>
                  <Label className="text-xs">Team leader</Label>
                  <Input
                    value={bulkTeamLeader}
                    onChange={(e) => setBulkTeamLeader(e.target.value)}
                    placeholder="Team leader"
                    list={`pr-leader-names-${portal}`}
                    className="mt-1.5 h-8 w-36 text-xs"
                  />
                </div>
                <div>
                  <Label className="text-xs">Apply to</Label>
                  <select
                    value={bulkService}
                    onChange={(e) => setBulkService(e.target.value)}
                    className="mt-1.5 h-8 rounded-xl border border-slate-200 bg-white px-2 text-xs text-slate-700 focus:border-emerald-400 focus:outline-none"
                  >
                    <option>All services</option>
                    {Array.from(new Set(sheetRows.map((r) => r.service))).map((s) => (
                      <option key={s}>{s}</option>
                    ))}
                  </select>
                </div>
                <Button variant="outline" size="sm" onClick={applyBulkAssign}>
                  Apply to rows
                </Button>
              </div>
              <datalist id={`pr-tester-names-${portal}`}>
                {testerNames.map((n) => (
                  <option key={n} value={n} />
                ))}
              </datalist>
              <datalist id={`pr-leader-names-${portal}`}>
                {leaderNames.map((n) => (
                  <option key={n} value={n} />
                ))}
              </datalist>
              <p className="text-xs leading-5 text-slate-500">
                Tester and team leader names suggest from the Dream Telco roster as you type — picking a roster tester
                fills in their team leader automatically. New names can still be typed in.
              </p>
              <div className="max-h-96 overflow-auto rounded-xl border border-slate-200">
                <table className="w-full text-left text-sm">
                  <thead className="sticky top-0 border-b border-slate-100 bg-slate-50 text-[11px] uppercase tracking-wider text-slate-400">
                    <tr>
                      <th className="px-4 py-2.5">Number (with NDC)</th>
                      <th className="px-4 py-2.5">Without NDC</th>
                      <th className="px-4 py-2.5">Country</th>
                      <th className="px-4 py-2.5">Service</th>
                      <th className="px-4 py-2.5">Tester</th>
                      <th className="px-4 py-2.5">Team Leader</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {sheetRows.slice(0, 200).map((r, i) => (
                      <tr key={r.withNdc} className="hover:bg-slate-50/70">
                        <td className="px-4 py-2 font-medium text-slate-800">{r.withNdc}</td>
                        <td className="px-4 py-2 text-slate-600">{r.withoutNdc}</td>
                        <td className="px-4 py-2 text-xs text-slate-500">{r.country}</td>
                        <td className="px-4 py-2">
                          <Input
                            value={r.service}
                            onChange={(e) => updateSheetRow(i, { service: e.target.value })}
                            placeholder="Service"
                            className="h-8 w-28 text-xs"
                          />
                        </td>
                        <td className="px-4 py-2">
                          <Input
                            value={r.tester}
                            onChange={(e) => setRowTester(i, e.target.value)}
                            placeholder="Tester name"
                            list={`pr-tester-names-${portal}`}
                            className="h-8 w-36 text-xs"
                          />
                        </td>
                        <td className="px-4 py-2">
                          <Input
                            value={r.teamLeader}
                            onChange={(e) => updateSheetRow(i, { teamLeader: e.target.value })}
                            placeholder="Team leader"
                            list={`pr-leader-names-${portal}`}
                            className="h-8 w-36 text-xs"
                          />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {sheetRows.length > 200 && (
                <p className="text-xs text-slate-500">
                  Showing the first 200 of {sheetRows.length} numbers — the report covers all of them.
                </p>
              )}
              <div className="flex flex-wrap gap-3">
                <Button
                  onClick={() => void makeTodayReport()}
                  disabled={makeReport.isPending || !portalConfig?.configured}
                  className="bg-emerald-600 hover:bg-emerald-700"
                >
                  {makeReport.isPending ? (
                    <>
                      <Loader2 className="mr-2 h-4 w-4 animate-spin" /> Checking the portal…
                    </>
                  ) : (
                    "Make today's report from portal"
                  )}
                </Button>
                <Button variant="outline" onClick={() => void setActiveSheet()} disabled={saveActiveSheet.isPending}>
                  Set as active sheet
                </Button>
                <Button
                  variant="ghost"
                  onClick={() => {
                    setSheetRows([]);
                    setSheetFileName("");
                    setReport(null);
                  }}
                >
                  Clear
                </Button>
              </div>
              {activeSheet.data ? (
                <p className="text-xs leading-5 text-slate-500">
                  Active sheet for the automatic 3-hourly reports:{" "}
                  <span className="font-medium text-slate-700">{activeSheet.data.sheetName}</span> (
                  {activeSheet.data.rowCount} numbers
                  {activeSheet.data.updatedAt
                    ? ` · ${new Date(activeSheet.data.updatedAt).toLocaleDateString("en-GB", { day: "numeric", month: "short" })}`
                    : ""}
                  ). Uploading a new sheet and pressing “Set as active sheet” replaces it.
                </p>
              ) : (
                <p className="text-xs leading-5 text-slate-500">
                  No active sheet yet for the automatic 3-hourly reports — assign testers above, then press “Set as
                  active sheet” (making a daily report sets it too).
                </p>
              )}
              {!portalConfig?.configured && (
                <p className="text-xs leading-5 text-amber-700">
                  The portal is not configured yet, so the report button stays off until the credentials are set (see
                  above).
                </p>
              )}
              {makeReport.isPending && (
                <p className="text-xs text-slate-500">
                  Checking {sheetRows.length} numbers on the portal — this can take a few minutes for a full sheet.
                </p>
              )}
            </>
          )}
        </CardContent>
      </Card>

      {report && (
        <div id="portal-report-result" className="space-y-4">
          <div>
            <p className="text-xs font-extrabold uppercase tracking-[.18em] text-[#13897f]">Saved report</p>
            <h2 className="mt-1 text-lg font-extrabold text-[#10233f]">
              {meta.label} · {report.date}
              {report.skippedNumbers ? ` · ${report.skippedNumbers} invalid numbers skipped` : ""}
            </h2>
          </div>
          <PortalReportSummary report={report} />
        </div>
      )}

      <PortalReportHistory portal={portal} />
    </div>
  );
}
