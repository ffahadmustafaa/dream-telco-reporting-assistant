import { useState } from "react";
import { trpc } from "@/lib/trpc";
import { PORTAL_META, PortalReportSection, type PortalId } from "@/components/PortalReportSection";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import { toast } from "sonner";
import { Loader2 } from "lucide-react";

const PORTAL_ORDER: PortalId[] = ["whitenoise", "max", "superx"];

/** HH:MM in PKT from an ISO timestamp. */
function pktTime(iso: string): string {
  return new Date(iso).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "Asia/Karachi" });
}

/** Automatic 3-hourly reports: which sheet each portal checks, whether
 * a run is in progress, and a manual "run now" for the admin. */
function ThreeHourStatus() {
  const utils = trpc.useUtils();
  const status = trpc.portalReports.get3hStatus.useQuery();
  const runTick = trpc.portalReports.run3hTick.useMutation({
    onSuccess: async (results) => {
      await utils.portalReports.get3hStatus.invalidate();
      await utils.portalReports.list.invalidate();
      const done = results.filter((r) => r.action === "done").length;
      const failed = results.filter((r) => r.action === "failed");
      if (failed.length) {
        toast.error(failed.map((r) => `${PORTAL_META[r.portal].label}: ${r.error ?? "failed"}`).join(" · "));
      } else if (done) {
        toast.success(`${done} 3-hourly report${done === 1 ? "" : "s"} finished`);
      } else {
        toast.success("Tick finished — jobs are running or waiting for their next window");
      }
    },
    onError: (error) => toast.error(error.message),
  });

  return (
    <Card className="border-slate-200 shadow-none">
      <CardHeader>
        <div className="flex flex-wrap items-center gap-3">
          <div className="min-w-0 flex-1">
            <CardTitle className="text-base">Automatic 3-hourly reports</CardTitle>
            <p className="text-xs text-slate-500">
              Every 3 hours each portal&apos;s active sheet is checked for the last 3 hours, so you can see whether
              the team is actually working. A full sheet takes a few minutes — the check runs in small chunks and
              resumes across ticks.
            </p>
          </div>
          <Button onClick={() => runTick.mutate()} disabled={runTick.isPending} className="bg-emerald-600 hover:bg-emerald-700">
            {runTick.isPending ? (
              <>
                <Loader2 className="mr-2 h-4 w-4 animate-spin" /> Running…
              </>
            ) : (
              "Run 3-hourly check now"
            )}
          </Button>
        </div>
      </CardHeader>
      <CardContent>
        {status.isPending && <p className="text-xs text-slate-500">Loading status…</p>}
        {status.data && (
          <div className="divide-y divide-slate-100">
            {status.data.map((s) => (
              <div key={s.portal} className="flex flex-wrap items-center gap-3 py-3">
                <div className="w-36 shrink-0">
                  <p className="text-sm font-medium text-slate-800">{PORTAL_META[s.portal as PortalId].label}</p>
                </div>
                <div className="min-w-0 flex-1">
                  {s.hasActiveSheet ? (
                    <p className="truncate text-xs text-slate-600">
                      Active sheet: <span className="font-medium text-slate-800">{s.sheetName}</span> ({s.rowCount} numbers)
                    </p>
                  ) : (
                    <p className="text-xs text-amber-700">No active sheet yet — upload a sheet below and set it active.</p>
                  )}
                  {s.runningJob ? (
                    <p className="text-xs text-emerald-700">
                      Checking now: {s.runningJob.processedNumbers}/{s.runningJob.totalNumbers} numbers · window{" "}
                      {pktTime(s.runningJob.windowStart)}–{pktTime(s.runningJob.windowEnd)} PKT
                    </p>
                  ) : s.lastJob ? (
                    <p className="text-xs text-slate-500">
                      Last run: {s.lastJob.status} · window {pktTime(s.lastJob.windowStart)}–{pktTime(s.lastJob.windowEnd)} PKT
                      {s.lastJob.reportId ? " · report saved" : ""}
                    </p>
                  ) : (
                    <p className="text-xs text-slate-500">No 3-hourly run yet.</p>
                  )}
                </div>
                {s.runningJob && <Badge className="bg-emerald-50 text-emerald-700">Running</Badge>}
              </div>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

export function PortalReports() {
  const [portal, setPortal] = useState<PortalId>("whitenoise");
  const meta = PORTAL_META[portal];

  return (
    <div className="space-y-6">
      <div className="mb-7">
        <p className="text-xs font-extrabold uppercase tracking-[.18em] text-[#13897f]">Portal Reports</p>
        <h1 className="mt-2 text-2xl font-extrabold tracking-[-.035em] text-[#10233f] sm:text-3xl">
          Daily OTP reports, per portal
        </h1>
        <p className="mt-2 max-w-2xl text-sm leading-6 text-slate-600">
          Upload a numbers sheet, assign tester and team leader per number, and make today&apos;s report straight from
          the portal. One report per portal per day — re-checking a day replaces only that day&apos;s report. Message
          text is never shown or stored.
        </p>
      </div>

      <ThreeHourStatus />

      <div className="flex flex-wrap gap-2" role="tablist" aria-label="Portals">
        {PORTAL_ORDER.map((id) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={portal === id}
            onClick={() => setPortal(id)}
            className={cn(
              "rounded-full border px-4 py-2 text-sm font-semibold transition-colors",
              portal === id
                ? "border-emerald-600 bg-emerald-600 text-white"
                : "border-slate-200 bg-white text-slate-600 hover:border-emerald-300 hover:text-emerald-700",
            )}
          >
            {PORTAL_META[id].label}
          </button>
        ))}
      </div>

      <p className="max-w-2xl text-sm leading-6 text-slate-600">{meta.hint}</p>

      <PortalReportSection key={portal} portal={portal} />
    </div>
  );
}
