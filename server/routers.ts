import { z } from "zod";
import { COOKIE_NAME } from "@shared/const";
import { getSessionCookieOptions } from "./_core/cookies";
import { invokeLLM } from "./_core/llm";
import { adminProcedure, hqAdminProcedure, isHqLevel, isManagerLevel, isSuperAdmin, managerProcedure, protectedProcedure, publicProcedure, router, staffRegionScope, superAdminProcedure } from "./_core/trpc";
import { createSessionToken, invalidateUserCache } from "./_core/session";
import {
  addAuditLog,
  deletePayout,
  deletePayoutsByLeader,
  deletePayoutsByTester,
  deletePerformanceByTester,
  deleteProject,
  deleteTargetsByLeader,
  deleteTargetsByTester,
  deleteTeamLeader,
  deleteTester,
  deleteTestersByLeader,
  deleteBitswaresolSheet,
  deleteMyAccount,
  deleteUser,
  ensureWorkspaceInitialized,
  findPerformance,
  getAppSettings,
  getBitswaresolSheet,
  getImport,
  getPayout,
  getTeamLeader,
  getTester,
  getUser,
  getWorkspaceData,
  insertAuthChallenge,
  insertImport,
  insertOtpVerification,
  insertPayout,
  insertPayoutRule,
  insertPerformance,
  insertTarget,
  insertTeamLeader,
  insertTester,
  insertUser,
  isDbConfigured,
  listActiveProjects,
  listActivePayoutRules,
  listActiveTargets,
  listAuditLogs,
  listAuthChallenges,
  listBitswaresolSheets,
  listImports,
  listOtpVerifications,
  listPayoutRules,
  listPayouts,
  listPerformanceByDate,
  listPerformanceByDateRange,
  listPerformanceByProject,
  listPerformanceByTester,
  listProjects,
  listTeamLeaders,
  listTesters,
  listUserSessions,
  getUserByEmail,
  getUserByIdentifier,
  getUserByPhone,
  listUsers,
  updateAuthChallenge,
  updateOtpVerification,
  updatePayout,
  updatePayoutRule,
  updatePerformance,
  updateAppSettings,
  updateProject,
  updateTeamLeader,
  updateTester,
  updateUser,
  updateUserSessionByUserId,
  saveBitswaresolSheet,
  upsertProjectByName,
  upsertTeamLeader,
  upsertTesterByName,
  type Payout,
  type Project,
  type TeamLeader,
  type Tester,
  type Target,
  getTarget,
  updateTarget,
  deleteTarget,
  listRegions,
  getRegion,
  getRegionByInviteCode,
  insertRegion,
  updateRegion,
  generateInviteCode,
  type Region,
} from "./db";
import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { compileDailyReport } from "./scheduledReports";
import { deliverDailyReport, deliverReportTo, reportAutomationStatus, reportDeliveryConfig, sendRegistrationOtpEmail } from "./reportDelivery";
import { analyzeOtp, fetchWhitenoiseSms, getWhitenoiseConfig, getWhitenoiseRoster, parseManualSmsLog, reserveWhitenoiseNumber, saveWhitenoiseCredentials, saveWhitenoiseRoster, wnRangeEnd, wnRangeStart, type WnSmsRecord } from "./whitenoise";
import { fetchBitswaresolSms, fetchBsRecords, getBitswaresolConfig, getBitswaresolPassword } from "./bitswaresol";
import { buildPortalReport, deletePortalReport, get3hStatus, getPortalActiveSheet, getPortalReport, getPortalReportsConfig, listPortalReports, pktToday, runPortalCheck, savePortalActiveSheet, savePortalReport, tick3h } from "./portalReports";
import { answerWorkspaceQuestion, parseAssistantCommand, parseQuestionDateRange, type AssistantCommand, type WorkspaceSnapshot } from "./aiAssistant";
import { answerDatasetQuestion, parseWorkbook, summarizeDataset } from "./aiDataset";

const dateInput = z.string().optional();
const toDate = (value?: string) => value ? new Date(`${value}T00:00:00.000Z`) : new Date();
const money = (value: string | number | null | undefined) => Number(value ?? 0);
export const parseQuantity = (value: string | number) => { const raw = String(value).trim().replace(/,/g, ""); const parts = raw.split("/").map(part => Number(part.trim())); if (parts.length > 1) return parts.reduce((sum, item) => sum + (Number.isFinite(item) && item >= 0 ? item : 0), 0); const parsed = Number(raw); return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0; };
const parseAmount = (value: string | number | null | undefined) => { if (typeof value === "number") return value; const raw = String(value ?? "").trim().toLowerCase().replace(/,/g, ""); const multiplier = raw.endsWith("k") ? 1000 : 1; const parsed = Number(raw.replace(/k$/, "")); return Number.isFinite(parsed) ? parsed * multiplier : 0; };
const cleanName = (value: string) => value.trim().toLowerCase().replace(/\s+/g, " ");
const textFromLLM = (value: string | Array<{ type: string; text?: string }>) => typeof value === "string" ? value : value.map(part => part.text ?? "").join("\n");
const hashPassword = (password: string) => { const salt = randomBytes(16).toString("hex"); return `${salt}:${scryptSync(password, salt, 64).toString("hex")}`; };
const verifyPassword = (password: string, stored: string) => { const [salt, hash] = stored.split(":"); if (!salt || !hash) return false; const derived = scryptSync(password, salt, 64); const expected = Buffer.from(hash, "hex"); return expected.length === derived.length && timingSafeEqual(expected, derived); };
const setLocalSession = async (ctx: { req: any; res: any }, user: { openId: string; name: string | null }, remember = false) => { const token = await createSessionToken(user.openId, { name: user.name ?? "Workspace user" }); ctx.res.cookie(COOKIE_NAME, token, { ...getSessionCookieOptions(ctx.req), ...(remember ? { maxAge: 365 * 24 * 60 * 60 * 1000 } : {}) }); };

/**
 * Roster linking that verifyRegistrationOtp performs on activation, reused
 * when email verification is off so a directly-activated account lands on
 * the roster exactly as a verified one would.
 */
async function linkRegistrationToRoster(accountRole: string, name: string, teamLeaderId: number | null) {
  if (accountRole === "team_leader") {
    const existingLeader = (await listTeamLeaders()).find(leader => cleanName(leader.name) === cleanName(name));
    if (!existingLeader) await insertTeamLeader({ name, status: "ACTIVE" });
  }
  if (accountRole === "tester" && teamLeaderId) {
    await upsertTesterByName(name, teamLeaderId);
  }
}
const stripSecrets = (user: any) => { if (!user) return null; const { passwordHash: _passwordHash, ...safeUser } = user; return safeUser; };

/**
 * Resolve the region-scoped roster ids for a staff member.
 * Returns null when the user has global access (super admin / HQ admin).
 * Managers are restricted to their own region's leaders and testers.
 */
async function getRegionScope(user: { accountRole?: string | null; regionId?: number | null }): Promise<{ regionId: number; leaderIds: number[]; testerIds: number[] } | null> {
  const regionId = staffRegionScope(user);
  if (regionId === null) return null;
  if (regionId < 0) return { regionId: -1, leaderIds: [], testerIds: [] };
  const [leaders, testers] = await Promise.all([listTeamLeaders(), listTesters()]);
  const leaderIds = leaders.filter(l => l.regionId === regionId).map(l => l.id);
  const testerIds = testers.filter(t => t.regionId === regionId || leaderIds.includes(t.teamLeaderId)).map(t => t.id);
  return { regionId, leaderIds, testerIds };
}

/**
 * Role hierarchy guard: nobody except super_admin may touch a super_admin account,
 * and nobody may grant a role at or above their own level.
 * Hierarchy: super_admin > hq_admin > manager > team_leader/tester.
 */
function assertCanModifyAccount(caller: { accountRole?: string | null }, target: { accountRole?: string | null }, newRole?: string | null): void {
  const callerIsSuper = caller.accountRole === "super_admin";
  if (callerIsSuper) return;
  if (target.accountRole === "super_admin") throw new Error("Only the super admin can modify super admin accounts");
  if (newRole && ["super_admin", "hq_admin", "admin"].includes(newRole)) {
    throw new Error("Only the super admin can assign that role");
  }
}

/** Filter workspace data to a region scope (null scope = global, no filtering). */
function applyRegionScope<T extends { teamLeaderId?: number | null; testerId?: number | null }>(
  scope: { leaderIds: number[]; testerIds: number[] } | null,
  rows: T[],
): T[] {
  if (!scope) return rows;
  return rows.filter(row =>
    (row.testerId != null && scope.testerIds.includes(row.testerId)) ||
    (row.teamLeaderId != null && scope.leaderIds.includes(row.teamLeaderId)),
  );
}

type RosterTester = Tester;
type RosterLeader = TeamLeader;
type ProjectRecord = Project;
type CommandUser = { id: number; name: string | null; accountRole: "super_admin" | "hq_admin" | "manager" | "admin" | "team_leader" | "tester"; isAdmin: boolean; teamLeaderId: number | null };
type CommandData = { roster: RosterTester[]; leaderRows: RosterLeader[]; projectRows: ProjectRecord[]; reportDate: string; latest: string };

/** Role-scoped snapshot for deterministic assistant Q&A. */
async function buildWorkspaceSnapshot(scopeTesters: RosterTester[], scopeLeaders: RosterLeader[], projectRows: ProjectRecord[], fromDate: string, toDateStr: string, dateLabel: string): Promise<WorkspaceSnapshot> {
  const endExclusive = new Date(`${toDateStr}T00:00:00.000Z`);
  endExclusive.setDate(endExclusive.getDate() + 1);
  const perf = await listPerformanceByDateRange(toDate(fromDate), endExclusive);
  const testerIds = new Set(scopeTesters.map(item => item.id));
  return {
    testers: scopeTesters.map(item => ({ id: item.id, name: item.name, teamLeaderId: item.teamLeaderId, status: item.status })),
    leaders: scopeLeaders.map(item => ({ id: item.id, name: item.name, status: item.status })),
    projects: projectRows.map(item => ({ id: item.id, name: item.name })),
    performance: perf.filter(item => testerIds.has(item.testerId)).map(item => ({ testerId: item.testerId, projectId: item.projectId, quantity: money(item.quantity) })),
    dateLabel,
  };
}

/**
 * Execute a deterministic assistant command with strict role scoping:
 * - testers can only log their own work
 * - team leaders are scoped to their own team
 * - unknown testers in a report are auto-added (admin may also create the missing team leader)
 * - removals deactivate instead of deleting, preserving history
 * - a team leader cannot be removed while active testers remain on the team
 */
async function executeAssistantCommand(user: CommandUser, command: AssistantCommand, data: CommandData): Promise<string> {
  const { roster, leaderRows, projectRows, reportDate, latest } = data;
  const findLeader = (name: string) => leaderRows.find(item => cleanName(item.name) === cleanName(name));
  const findTesters = (name: string) => roster.filter(item => cleanName(item.name) === cleanName(name));
  const ownLeader = user.accountRole === "team_leader" ? findLeader(user.name ?? "") : undefined;

  const accumulate = async (testerId: number, teamLeaderId: number, projectId: number, quantity: number) => {
    const date = toDate(reportDate);
    const existing = await findPerformance(date, testerId, projectId);
    const total = (existing ? money(existing.quantity) : 0) + quantity;
    if (existing) await updatePerformance(existing.id, { teamLeaderId, quantity: total, source: "AI assistant", notes: latest.slice(0, 1000) });
    else await insertPerformance({ businessDate: date, testerId, teamLeaderId, projectId, quantity, source: "AI assistant", notes: latest.slice(0, 1000) });
    return total;
  };

  switch (command.type) {
    case "log_report": {
      const project = projectRows.find(item => item.name === command.project);
      if (!project) return `I don't know the project "${command.project}". Active projects: ${projectRows.map(item => item.name).join(", ")}.`;
      let tester: RosterTester | undefined;
      let createdNote = "";
      if (user.accountRole === "tester") {
        tester = roster.find(item => cleanName(item.name) === cleanName(user.name ?? "") && item.teamLeaderId === user.teamLeaderId)
          ?? roster.find(item => cleanName(item.name) === cleanName(user.name ?? ""));
        if (!tester) return "Your tester profile isn't linked yet — ask your Team Leader to set it up.";
        if (cleanName(command.name) !== cleanName(tester.name)) return `You can only log your own work, ${tester.name}.`;
      } else {
        const matches = findTesters(command.name).filter(item => item.status === "ACTIVE");
        // Same name on different teams: narrow by the named/inferred team leader first.
        const namedLeader = command.teamLeader ? findLeader(command.teamLeader) : undefined;
        const scopeLeaderId = namedLeader?.id ?? (user.accountRole === "team_leader" ? ownLeader?.id : undefined);
        const pool = scopeLeaderId != null ? matches.filter(item => item.teamLeaderId === scopeLeaderId) : matches;
        if (pool.length === 1) {
          tester = pool[0];
          if (user.accountRole === "team_leader" && (!ownLeader || tester!.teamLeaderId !== ownLeader.id)) return `${command.name} is not on your team, so I can't log this for them.`;
        } else if (pool.length > 1) {
          const teams = Array.from(new Set(pool.map(item => leaderRows.find(leader => leader.id === item.teamLeaderId)?.name).filter((name): name is string => Boolean(name))));
          return `There are ${pool.length} testers named "${command.name}"${teams.length ? ` (teams: ${teams.join(", ")})` : ""}. Please say which one, e.g. "${command.name} under <team leader>".`;
        } else {
          let leader = namedLeader;
          if (command.teamLeader && !leader) {
            if (!user.isAdmin) return `Team Leader "${command.teamLeader}" isn't on the roster, and only an Admin can create one. Ask an Admin to add them first.`;
            leader = await upsertTeamLeader(command.teamLeader);
            leaderRows.push(leader);
            createdNote = ` Created Team Leader ${command.teamLeader}.`;
          }
          if (!leader) {
            if (user.accountRole === "team_leader" && ownLeader) leader = ownLeader;
            else return `I don't know a tester named "${command.name}". Add "under <Team Leader>" to the message and I'll add them to the roster automatically.`;
          }
          if (user.accountRole === "team_leader" && (!ownLeader || leader.id !== ownLeader.id)) return "You can only add testers to your own team.";
          tester = await upsertTesterByName(command.name, leader.id);
          roster.push(tester);
          createdNote += ` Added ${command.name} to ${leader.name}'s team.`;
          await addAuditLog({ action: "Tester Auto-Added", userId: user.id, userCommand: latest, newValue: { name: command.name, teamLeaderId: leader.id } });
        }
      }
      const total = await accumulate(tester!.id, tester!.teamLeaderId, project.id, command.quantity);
      await addAuditLog({ action: "AI Report Logged", userId: user.id, userCommand: latest, newValue: { tester: tester!.name, project: project.name, quantity: command.quantity, date: reportDate } });
      return `Logged ${command.quantity} OTP on ${project.name} for ${tester!.name}.${createdNote} ${tester!.name}'s total today: ${total}.`;
    }
    case "add_tester": {
      if (user.accountRole === "tester") return "Only Team Leaders and Admins can add testers.";
      const leader = findLeader(command.teamLeader);
      if (!leader) return `I couldn't find Team Leader "${command.teamLeader}".`;
      if (user.accountRole === "team_leader" && (!ownLeader || leader.id !== ownLeader.id)) return "You can only add testers to your own team.";
      // Same name on another team is a different person — only reactivate within this team.
      const existing = findTesters(command.name).find(item => item.teamLeaderId === leader.id);
      if (existing) {
        await updateTester(existing.id, { status: "ACTIVE" });
        return `${command.name} is back on the roster under ${leader.name}.`;
      }
      await insertTester({ name: command.name, teamLeaderId: leader.id, status: "ACTIVE" });
      await addAuditLog({ action: "Tester Added", userId: user.id, userCommand: latest, newValue: { name: command.name, teamLeaderId: leader.id } });
      return `Added tester ${command.name} under ${leader.name}.`;
    }
    case "remove_tester": {
      if (user.accountRole === "tester") return "Only Team Leaders and Admins can remove testers.";
      let matches = findTesters(command.name);
      if (user.accountRole === "team_leader" && ownLeader) matches = matches.filter(item => item.teamLeaderId === ownLeader.id);
      const namedLeader = command.teamLeader ? findLeader(command.teamLeader) : undefined;
      if (namedLeader) matches = matches.filter(item => item.teamLeaderId === namedLeader.id);
      if (!matches.length) return `I couldn't find a tester named "${command.name}"${command.teamLeader ? ` under ${command.teamLeader}` : ""}.`;
      if (matches.length > 1) {
        const teams = Array.from(new Set(matches.map(item => leaderRows.find(leader => leader.id === item.teamLeaderId)?.name).filter((name): name is string => Boolean(name))));
        return `There are ${matches.length} testers named "${command.name}"${teams.length ? ` (teams: ${teams.join(", ")})` : ""}. Please say which one, e.g. "remove tester ${command.name} under <team leader>".`;
      }
      const item = matches[0]!;
      if (item.status !== "ACTIVE") return `${item.name} is already inactive.`;
      await updateTester(item.id, { status: "INACTIVE", dateInactive: new Date() });
      await addAuditLog({ action: "Tester Deactivated", userId: user.id, userCommand: latest, oldValue: item, reason: "AI removal command (history preserved)" });
      return `Deactivated ${item.name}. Their past reports are kept.`;
    }
    case "add_team_leader": {
      if (!user.isAdmin) return "Only an Admin can add a Team Leader.";
      const existing = findLeader(command.name);
      if (existing) {
        await updateTeamLeader(existing.id, { status: "ACTIVE" });
        return `${command.name} is already a Team Leader (reactivated).`;
      }
      await insertTeamLeader({ name: command.name });
      await addAuditLog({ action: "Team Leader Added", userId: user.id, userCommand: latest, newValue: { name: command.name } });
      return `Added Team Leader ${command.name}.`;
    }
    case "remove_team_leader": {
      if (!user.isAdmin) return "Only an Admin can remove a Team Leader.";
      const leader = findLeader(command.name);
      if (!leader) return `I couldn't find Team Leader "${command.name}".`;
      const activeChildren = roster.filter(item => item.teamLeaderId === leader.id && item.status === "ACTIVE");
      if (activeChildren.length) return `Can't remove ${leader.name}: ${activeChildren.length} active tester${activeChildren.length === 1 ? "" : "s"} (${activeChildren.map(item => item.name).join(", ")}) ${activeChildren.length === 1 ? "is" : "are"} still on the team. Move or deactivate them first.`;
      await updateTeamLeader(leader.id, { status: "INACTIVE" });
      await addAuditLog({ action: "Team Leader Deactivated", userId: user.id, userCommand: latest, oldValue: leader, reason: "AI removal command (history preserved)" });
      return `Deactivated Team Leader ${leader.name}. Their history is preserved.`;
    }
    case "set_target": {
      if (user.accountRole === "tester") return "Only Team Leaders and Admins can set targets.";
      const matches = findTesters(command.name).filter(item => item.status === "ACTIVE");
      const tester = user.accountRole === "team_leader" ? matches.find(item => ownLeader && item.teamLeaderId === ownLeader.id) : matches[0];
      if (!tester) return `I couldn't find an active tester named "${command.name}"${user.accountRole === "team_leader" ? " on your team" : ""}.`;
      await insertTarget({ target: command.quantity, level: "TESTER", testerId: tester.id, effectiveDate: toDate(reportDate) });
      await addAuditLog({ action: "Target Changed", userId: user.id, userCommand: latest, newValue: { tester: tester.name, target: command.quantity } });
      return `Set ${tester.name}'s target to ${command.quantity} OTPs.`;
    }
    default:
      return "I didn't understand that. Try something like \u201cBisma did 50 OTP on Super X\u201d.";
  }
}

export const appRouter = router({
  system: router({ health: publicProcedure.query(() => ({ ok: true })) }),
  auth: router({
    registrationTeamLeaders: publicProcedure.input(z.object({ inviteCode: z.string().max(32).optional() }).optional()).query(async ({ input }) => {
      if (!isDbConfigured()) return [];
      let regionId: number | null = null;
      if (input?.inviteCode?.trim()) {
        const region = await getRegionByInviteCode(input.inviteCode);
        if (region) regionId = region.id;
      }
      const [rosterLeaders, activeUsers] = await Promise.all([(await listTeamLeaders()).filter(leader => leader.status === "ACTIVE" && (regionId === null || leader.regionId === null || leader.regionId === regionId)), listUsers()]);
      const names = new Set(rosterLeaders.map(leader => cleanName(leader.name)));
      const userNames = activeUsers.filter(user => user.accountRole === "team_leader" && user.accountStatus === "active" && user.name && !names.has(cleanName(user.name))).map(user => ({ id: user.id, name: user.name!, status: "ACTIVE" as const }));
      return [...rosterLeaders.map(leader => ({ id: leader.id, name: leader.name, status: leader.status })), ...userNames].sort((a, b) => a.name.localeCompare(b.name));
    }),
    me: publicProcedure.query(opts => stripSecrets(opts.ctx.user)),
    myProfile: protectedProcedure.query(async ({ ctx }) => {
      if (!isDbConfigured()) return { user: stripSecrets(ctx.user), teamLeader: null };
      const leader = ctx.user.teamLeaderId ? await getTeamLeader(ctx.user.teamLeaderId) : undefined;
      return { user: stripSecrets(ctx.user), teamLeader: leader ? { id: leader.id, name: leader.name, status: leader.status } : null };
    }),
    updateProfile: protectedProcedure.input(z.object({ name: z.string().min(2).max(100), email: z.string().email().max(320), phoneNumber: z.string().regex(/^\+[1-9]\d{7,14}$/, "Use international phone format"), currentPassword: z.string().min(1), newPassword: z.string().min(8).max(128).optional(), teamLeaderId: z.number().int().positive().nullable().optional() })).mutation(async ({ ctx, input }) => {
      if (!isDbConfigured()) throw new Error("Database is unavailable");
      if (!ctx.user.passwordHash || !verifyPassword(input.currentPassword, ctx.user.passwordHash)) throw new Error("Current password is incorrect");
      const email = input.email.trim().toLowerCase(); const phone = input.phoneNumber.trim();
      const others = (await listUsers()).filter(user => user.id !== ctx.user.id);
      if (others.some(user => user.email?.toLowerCase() === email)) throw new Error("That email is already registered");
      if (others.some(user => user.phoneNumber === phone)) throw new Error("That phone number is already registered");
      const patch: Record<string, unknown> = { name: input.name.trim(), email, phoneNumber: phone };
      if (input.newPassword) {
        if (verifyPassword(input.newPassword, ctx.user.passwordHash)) throw new Error("New password must be different from the current password");
        patch.passwordHash = hashPassword(input.newPassword);
      }
      // Testers may change their own team leader from the profile page.
      let teamLeaderChanged = false;
      if (input.teamLeaderId !== undefined && ctx.user.accountRole === "tester") {
        const newLeaderId = input.teamLeaderId;
        if (newLeaderId !== ctx.user.teamLeaderId) {
          const leaders = await listTeamLeaders();
          const target = leaders.find(l => l.id === newLeaderId && l.status === "ACTIVE");
          if (!target) throw new Error("Selected Team Leader is not active");
          patch.teamLeaderId = newLeaderId;
          teamLeaderChanged = true;
        }
      }
      // Validate the roster sync BEFORE writing: renaming onto an existing same-team name is refused
      // instead of leaving the account renamed and the roster stale.
      let ownRosterEntry: Awaited<ReturnType<typeof listTesters>>[number] | undefined;
      let rosterNewName: string | undefined;
      if (ctx.user.accountRole === "tester" && ctx.user.name) {
        const targetTeamId = teamLeaderChanged ? (input.teamLeaderId as number) : ctx.user.teamLeaderId;
        ownRosterEntry = (await listTesters()).find(t => cleanName(t.name) === cleanName(ctx.user.name ?? "") && t.teamLeaderId === ctx.user.teamLeaderId);
        rosterNewName = input.name.trim();
        if (ownRosterEntry && cleanName(rosterNewName) !== cleanName(ctx.user.name ?? "")) {
          const newName = rosterNewName;
          const collision = (await listTesters()).find(t => t.id !== ownRosterEntry!.id && cleanName(t.name) === cleanName(newName) && t.teamLeaderId === targetTeamId && t.status === "ACTIVE");
          if (collision) throw new Error(`A tester named "${newName}" already exists on that team`);
        }
      }
      await updateUser(ctx.user.id, patch as Parameters<typeof updateUser>[1]);
      // Drop the 60s server user cache: without this, a rename followed quickly by another
      // profile save would see the stale name and the roster sync below would miss its entry.
      invalidateUserCache(ctx.user.openId);
      if (ownRosterEntry) {
        // Keep the roster entry in sync: rename in place and/or move to the new team.
        // Matched by old name + old team so a same-named tester on another team is never touched.
        // Only touch the entry when something actually changed — an unrelated profile save must not reactivate it.
        const rosterPatch: { teamLeaderId?: number; name?: string; status?: "ACTIVE" } = {};
        if (teamLeaderChanged) { rosterPatch.teamLeaderId = input.teamLeaderId as number; rosterPatch.status = "ACTIVE"; }
        if (rosterNewName && cleanName(rosterNewName) !== cleanName(ctx.user.name ?? "")) rosterPatch.name = rosterNewName;
        if (Object.keys(rosterPatch).length) await updateTester(ownRosterEntry.id, rosterPatch);
      } else if (teamLeaderChanged && ctx.user.name) {
        await upsertTesterByName(ctx.user.name, input.teamLeaderId as number);
      }
      await setLocalSession(ctx, { openId: ctx.user.openId, name: input.name.trim() }, true);
      await addAuditLog({ action: input.newPassword ? "Profile & Password Updated" : teamLeaderChanged ? "Profile & Team Leader Updated" : "Profile Updated", userId: ctx.user.id, newValue: { name: input.name.trim(), email, phoneNumber: phone, passwordChanged: Boolean(input.newPassword), teamLeaderId: teamLeaderChanged ? input.teamLeaderId : undefined }, reason: "Password-confirmed self-service update" });
      return { success: true, passwordChanged: Boolean(input.newPassword), teamLeaderChanged, user: { name: input.name.trim(), email, phoneNumber: phone } };
    }),
    logout: publicProcedure.mutation(async ({ ctx }) => {
      if (ctx.user) {
        if (isDbConfigured()) await updateUserSessionByUserId(ctx.user.id, { isActive: 0, lastSeenAt: new Date() });
      }
      ctx.res.clearCookie(COOKIE_NAME, { ...getSessionCookieOptions(ctx.req), maxAge: -1 });
      return { success: true } as const;
    }),
    deleteMyAccount: protectedProcedure.mutation(async ({ ctx }) => {
      if (!isDbConfigured()) throw new Error("Database is unavailable");
      if (ctx.user.accountRole === "admin" || ctx.user.role === "admin") throw new Error("Admin accounts cannot be deleted from the profile page");
      const old = { id: ctx.user.id, name: ctx.user.name, email: ctx.user.email };
      await deleteMyAccount(ctx.user.id);
      await addAuditLog({ action: "Account Self-Deleted", userId: ctx.user.id, oldValue: old, reason: "Member deleted their own account from the profile page" });
      ctx.res.clearCookie(COOKIE_NAME, { ...getSessionCookieOptions(ctx.req), maxAge: -1 });
      return { success: true } as const;
    }),
    register: publicProcedure.input(z.object({
      name: z.string().min(3, "Name must be 3-20 characters").max(20, "Name must be 3-20 characters"),
      email: z.string().email().max(320).refine(v => v.trim().toLowerCase().endsWith("@gmail.com"), "Only Gmail addresses are allowed"),
      phoneNumber: z.string().regex(/^\+923\d{9}$/, "Use a valid Pakistani mobile, e.g. +923001234567"),
      password: z.string().min(8),
      role: z.enum(["tester", "team_leader"]).default("tester"),
      teamLeaderId: z.number().int().positive().nullable().optional(),
      newTeamLeaderName: z.string().min(3, "Name must be 3-20 characters").max(20, "Name must be 3-20 characters").optional(),
      inviteCode: z.string().min(4).max(32),
    })).mutation(async ({ input }) => {
      if (!isDbConfigured()) throw new Error("Database is unavailable");
      // While email verification is off (SMTP broken), new accounts are
      // created active and verified — no OTP email is sent or required.
      const emailVerificationEnabled = (await getAppSettings()).emailVerificationEnabled === 1;
      const email = input.email.trim().toLowerCase(); const phoneNumber = input.phoneNumber.trim();
      const existingByEmail = await getUserByEmail(email);
      // A finished, verified account keeps the "already registered" guard.
      // A half-finished signup is handled below, after validation.
      if (existingByEmail && (existingByEmail.accountStatus !== "pending" || existingByEmail.isVerified)) throw new Error("That email is already registered");
      const existingByPhone = await getUserByPhone(phoneNumber);
      if (existingByPhone && (!existingByEmail || existingByPhone.id !== existingByEmail.id)) throw new Error("That phone number is already registered");
      // Invite code assigns the region. Existing Central A members keep working without one.
      const region = await getRegionByInviteCode(input.inviteCode);
      if (!region) throw new Error("Invalid invite code. Ask your region manager for the correct code.");
      const regionId = region.id;
      let teamLeaderId: number | undefined;
      if (input.role === "tester") {
        if (input.teamLeaderId) {
          const leader = await getTeamLeader(input.teamLeaderId);
          if (leader && leader.status === "ACTIVE") {
            if (leader.regionId !== null && leader.regionId !== regionId) throw new Error("Selected Team Leader is not in your region");
            teamLeaderId = leader.id;
            if (leader.regionId === null) await updateTeamLeader(leader.id, { regionId });
          } else {
            // The signup dropdown also lists team-leader login accounts (users
            // collection). Fall back to validating the user account, then link
            // the tester through that leader's roster entry (created if missing).
            const userLeader = await getUser(input.teamLeaderId);
            if (!userLeader || userLeader.accountRole !== "team_leader" || userLeader.accountStatus !== "active") {
              throw new Error("Selected Team Leader is not active");
            }
            teamLeaderId = (await upsertTeamLeader(userLeader.name?.trim() || "Team Leader")).id;
          }
        } else if (input.newTeamLeaderName?.trim()) {
          const leaderName = input.newTeamLeaderName.trim();
          const duplicate = (await listTeamLeaders()).find(item => cleanName(item.name) === cleanName(leaderName));
          if (duplicate) {
            if (duplicate.status !== "ACTIVE") throw new Error("That Team Leader is not active");
            if (duplicate.regionId !== null && duplicate.regionId !== regionId) throw new Error("That Team Leader is not in your region");
            teamLeaderId = duplicate.id;
            if (duplicate.regionId === null) await updateTeamLeader(duplicate.id, { regionId });
          } else {
            teamLeaderId = await insertTeamLeader({ name: leaderName, regionId, notes: `Added during registration by ${input.name.trim()}` });
          }
        } else throw new Error("Select an active Team Leader for this Tester account, or add a new one");
      } else if (input.role === "team_leader") {
        // Team-leader registrations are linked to the invite-code region on approval.
      }
      // A half-finished signup (account created, email never verified) is
      // resumable: re-submitting the form refreshes the details and returns
      // to the code screen instead of dead-ending on "already registered"
      // with no way back to verification. While verification is off, the
      // resumed account is activated directly instead.
      if (existingByEmail) {
        if (!emailVerificationEnabled) {
          await updateUser(existingByEmail.id, { name: input.name.trim(), phoneNumber, passwordHash: hashPassword(input.password), accountRole: input.role, teamLeaderId: teamLeaderId ?? null, regionId, accountStatus: "active", isVerified: 1, emailVerified: 1, phoneVerified: 1 });
          invalidateUserCache(existingByEmail.openId);
          await linkRegistrationToRoster(input.role, input.name.trim(), teamLeaderId ?? null);
          return { userId: existingByEmail.id, email, phoneNumber, sandboxMode: true, resumed: true, verificationSkipped: true };
        }
        await updateUser(existingByEmail.id, { name: input.name.trim(), phoneNumber, passwordHash: hashPassword(input.password), accountRole: input.role, teamLeaderId: teamLeaderId ?? null, regionId });
        invalidateUserCache(existingByEmail.openId);
        return { userId: existingByEmail.id, email, phoneNumber, sandboxMode: true, resumed: true, verificationSkipped: false };
      }
      // Bootstrap: the owner email only gets super_admin if no super_admin exists yet.
      // This closes the hardcoded-email privilege path once the owner account is created.
      const existingSupers = (await listUsers()).filter(u => u.accountRole === "super_admin");
      const isBootstrapSuper = email === "ffahadmustafaa@gmail.com" && existingSupers.length === 0;
      const userId = await insertUser({ openId: `local_${randomBytes(16).toString("hex")}`, name: input.name.trim(), email, phoneNumber, passwordHash: hashPassword(input.password), loginMethod: "local", role: "user", accountRole: isBootstrapSuper ? "super_admin" : input.role, teamLeaderId: teamLeaderId ?? null, regionId, accountStatus: emailVerificationEnabled ? "pending" : "active", isVerified: emailVerificationEnabled ? 0 : 1, emailVerified: emailVerificationEnabled ? 0 : 1, phoneVerified: emailVerificationEnabled ? 0 : 1 });
      if (!emailVerificationEnabled) {
        await linkRegistrationToRoster(input.role, input.name.trim(), teamLeaderId ?? null);
        return { userId, email, phoneNumber, sandboxMode: true, verificationSkipped: true };
      }
      return { userId, email, phoneNumber, sandboxMode: true, verificationSkipped: false };
    }),
    requestRegistrationOtp: publicProcedure.input(z.object({ userId: z.number() })).mutation(async ({ input }) => {
      if (!isDbConfigured()) throw new Error("Database is unavailable");
      const user = await getUser(input.userId);
      if (!user) throw new Error("Registration account not found");
      if (!user.email) throw new Error("No email address on this account");
      if ((await getAppSettings()).emailVerificationEnabled !== 1) throw new Error("Email verification is currently turned off — please sign in, or submit the registration form again to activate your account.");
      // 15-minute resend cooldown: a fresh code can only be requested 15 minutes after the last one.
      const latest = (await listAuthChallenges())
        .filter(c => c.userId === input.userId && c.isCompleted === 0)
        .sort((a, b) => new Date(b.expiresAt).getTime() - new Date(a.expiresAt).getTime())[0];
      if (latest) {
        // createdAt was not stamped on older challenges — derive the send time
        // from expiresAt (codes live 10 minutes).
        const sentAt = latest.createdAt ? new Date(latest.createdAt).getTime() : new Date(latest.expiresAt).getTime() - 10 * 60 * 1000;
        const elapsedMs = Date.now() - sentAt;
        const cooldownMs = 15 * 60 * 1000;
        if (elapsedMs < cooldownMs) {
          const waitSec = Math.ceil((cooldownMs - elapsedMs) / 1000);
          // Don't dead-end: the earlier code is still valid, so return success
          // and let the caller show the code screen with the resend countdown
          // instead of an error with nowhere to enter the code.
          const waitMin = Math.ceil(waitSec / 60);
          return { expiresInMinutes: 10, resendAfterSeconds: waitSec, alreadySent: true, message: `A code was already sent to your Gmail and is still valid. Check your inbox (and spam) — or wait ${waitMin} minute${waitMin === 1 ? "" : "s"} for a new one.` };
        }
      }
      const emailOtp = String(Math.floor(100000 + Math.random() * 900000));
      const challengeId = await insertAuthChallenge({ userId: user.id, emailOtp, phoneOtp: "", expiresAt: new Date(Date.now() + 10 * 60 * 1000), isCompleted: 0, createdAt: new Date() });
      try {
        await sendRegistrationOtpEmail(user.email, emailOtp);
      } catch {
        // The code was never delivered — void it so the next request starts
        // fresh instead of hitting the resend cooldown for a code that does
        // not exist, and show a plain message instead of the raw mail error.
        await updateAuthChallenge(challengeId, { isCompleted: 1 });
        throw new Error("We couldn't send the verification code right now. Please try again in a few minutes — and tell your team leader if it keeps happening.");
      }
      return { expiresInMinutes: 10, resendAfterSeconds: 15 * 60, message: "Verification code sent to your Gmail." };
    }),
    verifyRegistrationOtp: publicProcedure.input(z.object({ userId: z.number(), emailOtp: z.string().length(6), remember: z.boolean().optional().default(false) })).mutation(async ({ ctx, input }) => {
      if (!isDbConfigured()) throw new Error("Database is unavailable");
      const user = await getUser(input.userId);
      if (!user) throw new Error("Registration account not found");
      if ((await getAppSettings()).emailVerificationEnabled !== 1) throw new Error("Email verification is currently turned off — please sign in, or submit the registration form again to activate your account.");
      const match = (await listAuthChallenges()).find(item => item.userId === input.userId && item.emailOtp === input.emailOtp && item.isCompleted === 0 && item.expiresAt > new Date());
      if (!match) throw new Error("The verification code is incorrect or expired.");
      const existingSupers2 = (await listUsers()).filter(u => u.accountRole === "super_admin");
      const isRootAdmin = user.email?.toLowerCase() === "ffahadmustafaa@gmail.com" && existingSupers2.length === 0;
      await updateAuthChallenge(match.id, { isCompleted: 1 });
      await updateUser(user.id, { emailVerified: 1, phoneVerified: 1, isVerified: 1, accountStatus: "active", role: isRootAdmin ? "admin" : "user", accountRole: isRootAdmin ? "admin" : user.accountRole, lastSignedIn: new Date() });
      if (user.accountRole === "team_leader") {
        const existingLeader = (await listTeamLeaders()).find(leader => cleanName(leader.name) === cleanName(user.name ?? ""));
        if (!existingLeader && user.name) await insertTeamLeader({ name: user.name, status: "ACTIVE" });
      }
      if (user.accountRole === "tester" && user.name && user.teamLeaderId) {
        await upsertTesterByName(user.name, user.teamLeaderId);
      }
      await setLocalSession(ctx, { openId: user.openId, name: user.name }, input.remember);
      return { success: true, redirect: isRootAdmin ? "/" : "/daily", role: isRootAdmin ? "admin" : user.accountRole };
    }),
    login: publicProcedure.input(z.object({ identifier: z.string().min(3), password: z.string().min(1), remember: z.boolean().optional().default(false) })).mutation(async ({ ctx, input }) => {
      if (!isDbConfigured()) throw new Error("Database is unavailable");
      const identifier = input.identifier.trim().toLowerCase();
      const user = await getUserByIdentifier(identifier);
      if (!user || !user.passwordHash || !verifyPassword(input.password, user.passwordHash)) throw new Error("Invalid email/phone or password");
      if (user.accountStatus === "blocked") throw new Error("This account is blocked");
      if (!user.isVerified || !user.emailVerified) throw new Error("Verify your email before signing in");
      await updateUser(user.id, { lastSignedIn: new Date() });
      if (user.accountRole === "team_leader") {
        const existingLeader = (await listTeamLeaders()).find(leader => cleanName(leader.name) === cleanName(user.name ?? ""));
        if (!existingLeader && user.name) await insertTeamLeader({ name: user.name, status: "ACTIVE" });
      }
      if (user.accountRole === "tester" && user.name && user.teamLeaderId) {
        await upsertTesterByName(user.name, user.teamLeaderId);
      }
      await setLocalSession(ctx, { openId: user.openId, name: user.name }, input.remember);
      return { success: true, redirect: user.role === "admin" ? "/" : "/daily", role: user.accountRole };
    }),
    requestPasswordReset: publicProcedure.input(z.object({ email: z.string().email().max(320) })).mutation(async ({ input }) => {
      if (!isDbConfigured()) throw new Error("Database is unavailable");
      const email = input.email.trim().toLowerCase();
      const user = await getUserByEmail(email);
      if (!user) throw new Error("Account doesn't exist");
      if ((await getAppSettings()).emailVerificationEnabled !== 1) throw new Error("Password reset by email is currently turned off. Ask your team leader or an admin for help.");
      const resetCode = String(Math.floor(100000 + Math.random() * 900000));
      await insertOtpVerification({ identifier: `pwdreset:${user.id}`, otpCode: resetCode, expiresAt: new Date(Date.now() + 15 * 60 * 1000), isUsed: 0 });
      try {
        await sendRegistrationOtpEmail(email, resetCode);
      } catch {
        throw new Error("We couldn't send the reset code right now. Please try again in a few minutes.");
      }
      await addAuditLog({ action: "Password Reset Requested", userId: user.id, reason: "Forgot-password flow" });
      return { accepted: true };
    }),
    resetPassword: publicProcedure.input(z.object({ email: z.string().email().max(320), resetCode: z.string().length(6), newPassword: z.string().min(8).max(128) })).mutation(async ({ input }) => {
      if (!isDbConfigured()) throw new Error("Database is unavailable");
      const email = input.email.trim().toLowerCase();
      const user = await getUserByEmail(email);
      if (!user) throw new Error("Invalid or expired reset code");
      const match = (await listOtpVerifications()).find(item => item.identifier === `pwdreset:${user.id}` && item.otpCode === input.resetCode && item.isUsed === 0 && item.expiresAt > new Date());
      if (!match) throw new Error("Invalid or expired reset code");
      await updateOtpVerification(match.id, { isUsed: 1 });
      await updateUser(user.id, { passwordHash: hashPassword(input.newPassword) });
      await addAuditLog({ action: "Password Reset", userId: user.id, reason: "Forgot-password flow completed" });
      return { success: true };
    }),
    requestOtp: publicProcedure.input(z.object({ identifier: z.string().min(3).max(150) })).mutation(async ({ input }) => {
      if (!isDbConfigured()) throw new Error("Database is unavailable");
      const otpCode = String(Math.floor(100000 + Math.random() * 900000));
      await insertOtpVerification({ identifier: input.identifier.trim().toLowerCase(), otpCode, expiresAt: new Date(Date.now() + 10 * 60 * 1000), isUsed: 0 });
      return { accepted: true, deliveryConfigured: false, message: "Verification record created. Configure an email/SMS provider before using this for production delivery." };
    }),
    requestDualOtp: protectedProcedure.mutation(async ({ ctx }) => {
      if (!isDbConfigured()) throw new Error("Database is unavailable");
      if (!ctx.user.email || !ctx.user.phoneNumber) throw new Error("Both an email address and phone number are required before requesting dual verification.");
      const emailOtp = String(Math.floor(100000 + Math.random() * 900000));
      const phoneOtp = String(Math.floor(100000 + Math.random() * 900000));
      await insertAuthChallenge({ userId: ctx.user.id, emailOtp, phoneOtp, expiresAt: new Date(Date.now() + 10 * 60 * 1000), isCompleted: 0 });
      return { accepted: true, deliveryConfigured: false, message: "Dual challenge created. Connect approved email and SMS delivery before using this in production." };
    }),
    verifyDualOtp: protectedProcedure.input(z.object({ emailOtp: z.string().length(6), phoneOtp: z.string().length(6) })).mutation(async ({ ctx, input }) => {
      if (!isDbConfigured()) throw new Error("Database is unavailable");
      const match = (await listAuthChallenges()).find(item => item.userId === ctx.user.id && item.emailOtp === input.emailOtp && item.phoneOtp === input.phoneOtp && item.isCompleted === 0 && item.expiresAt > new Date());
      if (!match) throw new Error("Both OTP codes must be correct and unexpired.");
      await updateAuthChallenge(match.id, { isCompleted: 1 });
      await updateUser(ctx.user.id, { emailVerified: 1, phoneVerified: 1, isVerified: 1, accountStatus: "active" });
      await addAuditLog({ action: "Dual OTP Verified", userId: ctx.user.id, reason: "Email and phone challenge completed" });
      return { success: true };
    }),
    verifyOtp: protectedProcedure.input(z.object({ identifier: z.string().min(3).max(150), otpCode: z.string().length(6) })).mutation(async ({ ctx, input }) => {
      if (!isDbConfigured()) throw new Error("Database is unavailable");
      const match = (await listOtpVerifications()).find(item => item.identifier === input.identifier.trim().toLowerCase() && item.otpCode === input.otpCode && item.isUsed === 0 && item.expiresAt > new Date());
      if (!match) throw new Error("Invalid or expired OTP");
      await updateOtpVerification(match.id, { isUsed: 1 });
      const emailVerified = input.identifier.includes("@");
      await updateUser(ctx.user.id, emailVerified ? { emailVerified: 1 } : { phoneVerified: 1 });
      return { success: true, requiresSecondChannel: true };
    }),
  }),
  userManagement: router({
    directory: managerProcedure.query(async ({ ctx }) => {
      if (!isDbConfigured()) return [];
      const [rows, leaders, sessions] = await Promise.all([listUsers(), listTeamLeaders(), listUserSessions()]);
      const scope = await getRegionScope(ctx.user);
      const visible = scope
        ? rows.filter(user => user.regionId === scope.regionId && (user.accountRole === "team_leader" || user.accountRole === "tester"))
        : rows;
      return visible.map(user => { const { passwordHash: _passwordHash, ...safeUser } = user; return { ...safeUser, teamLeader: leaders.find(leader => leader.id === user.teamLeaderId)?.name ?? null, session: sessions.find(session => session.userId === user.id) ?? null }; });
    }),
    updateStatus: managerProcedure.input(z.object({ userId: z.number(), status: z.enum(["active", "pending", "blocked"]), isVerified: z.number().int().min(0).max(1).optional() })).mutation(async ({ ctx, input }) => {
      if (!isDbConfigured()) throw new Error("Database is unavailable");
      if (input.userId === ctx.user.id && input.status === "blocked") throw new Error("You cannot block the current admin session");
      const target = await getUser(input.userId);
      if (!target) throw new Error("User not found");
      const scope = await getRegionScope(ctx.user);
      if (scope) {
        if (target.regionId !== scope.regionId) throw new Error("User is not in your region");
        if (["manager", "hq_admin", "super_admin", "admin"].includes(target.accountRole)) throw new Error("You cannot change staff accounts");
      } else {
        assertCanModifyAccount(ctx.user, target);
      }
      await updateUser(input.userId, { accountStatus: input.status, isVerified: input.isVerified ?? (input.status === "active" ? 1 : 0) });
      const changedUser = await getUser(input.userId);
      if (changedUser) invalidateUserCache(changedUser.openId);
      await addAuditLog({ action: "User Status Updated", userId: ctx.user.id, newValue: input, reason: "Staff moderation" });
      return { success: true };
    }),
    updateRole: managerProcedure.input(z.object({ userId: z.number(), accountRole: z.enum(["hq_admin", "manager", "admin", "team_leader", "tester"]), teamLeaderId: z.number().nullable().optional() })).mutation(async ({ ctx, input }) => {
      if (!isDbConfigured()) throw new Error("Database is unavailable");
      if (input.userId === ctx.user.id && input.accountRole !== "admin") throw new Error("The owner admin role cannot be removed from the current session");
      const target = await getUser(input.userId);
      if (!target) throw new Error("User not found");
      const scope = await getRegionScope(ctx.user);
      if (scope) {
        if (target.regionId !== scope.regionId) throw new Error("User is not in your region");
        if (["manager", "hq_admin", "super_admin", "admin"].includes(target.accountRole)) throw new Error("You cannot change staff accounts");
        if (!["team_leader", "tester"].includes(input.accountRole)) throw new Error("Managers can only assign team leader or tester roles");
      } else {
        assertCanModifyAccount(ctx.user, target, input.accountRole);
      }
      await updateUser(input.userId, { accountRole: input.accountRole, teamLeaderId: input.accountRole === "tester" ? input.teamLeaderId ?? null : null });
      const roleChangedUser = await getUser(input.userId);
      if (roleChangedUser) invalidateUserCache(roleChangedUser.openId);
      await addAuditLog({ action: "User Role Updated", userId: ctx.user.id, newValue: input, reason: "Staff role assignment" });
      return { success: true };
    }),
    delete: managerProcedure.input(z.object({ userId: z.number() })).mutation(async ({ ctx, input }) => {
      if (!isDbConfigured()) throw new Error("Database is unavailable");
      if (input.userId === ctx.user.id) throw new Error("You cannot delete the current admin session");
      const old = await getUser(input.userId);
      if (!old) throw new Error("User not found");
      const scope = await getRegionScope(ctx.user);
      if (scope) {
        if (old.regionId !== scope.regionId) throw new Error("User is not in your region");
        if (["manager", "hq_admin", "super_admin", "admin"].includes(old.accountRole)) throw new Error("You cannot remove staff accounts");
      } else {
        assertCanModifyAccount(ctx.user, old);
      }
      await deleteUser(input.userId);
      // Removing a user from the directory must also remove them from the
      // roster — otherwise they keep appearing in the Excel report, which is
      // built from the roster. Mirror the roster page's own delete flows.
      // Same-name testers on different teams are different people: a tester
      // is matched by name AND team, so only their own entry is removed.
      const removedRoster: string[] = [];
      if (old.accountRole === "tester") {
        const entry = (await listTesters()).find(t => cleanName(t.name) === cleanName(old.name ?? "") && t.teamLeaderId === old.teamLeaderId);
        if (entry) {
          await deletePerformanceByTester(entry.id);
          await deleteTargetsByTester(entry.id);
          await deletePayoutsByTester(entry.id);
          await deleteTester(entry.id);
          removedRoster.push(`tester ${entry.name} (team ${entry.teamLeaderId})`);
        }
      } else if (old.accountRole === "team_leader") {
        const leader = (await listTeamLeaders()).find(l => cleanName(l.name) === cleanName(old.name ?? ""));
        if (leader) {
          const children = (await listTesters()).filter(tester => tester.teamLeaderId === leader.id);
          for (const child of children) {
            await deletePerformanceByTester(child.id);
            await deleteTargetsByTester(child.id);
            await deletePayoutsByTester(child.id);
          }
          await deleteTestersByLeader(leader.id);
          await deleteTargetsByLeader(leader.id);
          await deletePayoutsByLeader(leader.id);
          await deleteTeamLeader(leader.id);
          removedRoster.push(`team leader ${leader.name} and ${children.length} tester(s)`);
        }
      }
      await addAuditLog({ action: "User Deleted", userId: ctx.user.id, oldValue: old, newValue: removedRoster.length ? { removedRoster } : undefined, reason: "Admin moderation" });
      return { success: true };
    }),
  }),
  regions: router({
    list: superAdminProcedure.query(async () => {
      if (!isDbConfigured()) return [];
      const [regions, leaders, testers, users] = await Promise.all([listRegions(), listTeamLeaders(), listTesters(), listUsers()]);
      return regions.map(region => ({
        ...region,
        teamLeaderCount: leaders.filter(l => l.regionId === region.id).length,
        testerCount: testers.filter(t => t.regionId === region.id).length,
        manager: users.find(u => u.accountRole === "manager" && u.regionId === region.id) ?? null,
      }));
    }),
    create: superAdminProcedure.input(z.object({ name: z.string().min(2).max(60), code: z.string().min(1).max(8) })).mutation(async ({ ctx, input }) => {
      if (!isDbConfigured()) throw new Error("Database is unavailable");
      const code = input.code.trim().toUpperCase();
      const existing = await listRegions();
      if (existing.some(r => r.code.toUpperCase() === code)) throw new Error("A region with this code already exists");
      const id = await insertRegion({ name: input.name.trim(), code, inviteCode: generateInviteCode(code) });
      await addAuditLog({ action: "Region Created", userId: ctx.user.id, newValue: { name: input.name.trim(), code } });
      return { id };
    }),
    regenerateInviteCode: superAdminProcedure.input(z.object({ regionId: z.number().int().positive() })).mutation(async ({ ctx, input }) => {
      if (!isDbConfigured()) throw new Error("Database is unavailable");
      const region = await getRegion(input.regionId);
      if (!region) throw new Error("Region not found");
      const inviteCode = generateInviteCode(region.code);
      await updateRegion(input.regionId, { inviteCode });
      await addAuditLog({ action: "Region Invite Code Regenerated", userId: ctx.user.id, newValue: { regionId: input.regionId, code: region.code } });
      return { inviteCode };
    }),
    toggleStatus: superAdminProcedure.input(z.object({ regionId: z.number().int().positive(), status: z.enum(["ACTIVE", "INACTIVE"]) })).mutation(async ({ ctx, input }) => {
      if (!isDbConfigured()) throw new Error("Database is unavailable");
      await updateRegion(input.regionId, { status: input.status });
      await addAuditLog({ action: input.status === "ACTIVE" ? "Region Activated" : "Region Deactivated", userId: ctx.user.id, newValue: input });
      return { success: true };
    }),
  }),
  staff: router({
    /** Managers and HQ admins visible to the caller (managers see peers in own region only via directory). */
    list: hqAdminProcedure.query(async () => {
      if (!isDbConfigured()) return [];
      const [users, regions] = await Promise.all([listUsers(), listRegions()]);
      return users
        .filter(u => u.accountRole === "hq_admin" || u.accountRole === "manager" || u.accountRole === "super_admin")
        .map(u => { const { passwordHash: _p, ...safe } = u; return { ...safe, region: regions.find(r => r.id === u.regionId) ?? null }; });
    }),
    createHqAdmin: superAdminProcedure.input(z.object({
      name: z.string().min(2).max(100),
      email: z.string().email().max(320),
      phoneNumber: z.string().regex(/^\+[1-9]\d{7,14}$/, "Use international format, e.g. +923001234567"),
      password: z.string().min(8).max(128),
    })).mutation(async ({ ctx, input }) => {
      if (!isDbConfigured()) throw new Error("Database is unavailable");
      const email = input.email.trim().toLowerCase();
      if (await getUserByEmail(email)) throw new Error("That email is already registered");
      if (await getUserByPhone(input.phoneNumber.trim())) throw new Error("That phone number is already registered");
      const userId = await insertUser({
        openId: `local_${randomBytes(16).toString("hex")}`,
        name: input.name.trim(), email, phoneNumber: input.phoneNumber.trim(),
        passwordHash: hashPassword(input.password), loginMethod: "local",
        role: "admin", accountRole: "hq_admin", teamLeaderId: null, regionId: null,
        accountStatus: "active", isVerified: 1, emailVerified: 1, phoneVerified: 1,
      });
      await addAuditLog({ action: "HQ Admin Created", userId: ctx.user.id, newValue: { userId, email } });
      return { userId };
    }),
    createManager: hqAdminProcedure.input(z.object({
      name: z.string().min(2).max(100),
      email: z.string().email().max(320),
      phoneNumber: z.string().regex(/^\+[1-9]\d{7,14}$/, "Use international format, e.g. +923001234567"),
      password: z.string().min(8).max(128),
      regionId: z.number().int().positive(),
    })).mutation(async ({ ctx, input }) => {
      if (!isDbConfigured()) throw new Error("Database is unavailable");
      const region = await getRegion(input.regionId);
      if (!region || region.status !== "ACTIVE") throw new Error("Region is not active");
      const email = input.email.trim().toLowerCase();
      if (await getUserByEmail(email)) throw new Error("That email is already registered");
      if (await getUserByPhone(input.phoneNumber.trim())) throw new Error("That phone number is already registered");
      const userId = await insertUser({
        openId: `local_${randomBytes(16).toString("hex")}`,
        name: input.name.trim(), email, phoneNumber: input.phoneNumber.trim(),
        passwordHash: hashPassword(input.password), loginMethod: "local",
        role: "admin", accountRole: "manager", teamLeaderId: null, regionId: input.regionId,
        accountStatus: "active", isVerified: 1, emailVerified: 1, phoneVerified: 1,
      });
      await addAuditLog({ action: "Manager Created", userId: ctx.user.id, newValue: { userId, email, regionId: input.regionId } });
      return { userId };
    }),
  }),
  whitenoise: router({
    getConfig: superAdminProcedure.query(async () => {
      const config = await getWhitenoiseConfig();
      const roster = await getWhitenoiseRoster();
      return { email: config.email, hasPassword: config.hasPassword, hasApiKey: config.hasApiKey, rosterCount: roster.length };
    }),
    saveCredentials: superAdminProcedure.input(z.object({ email: z.string().email().max(320), password: z.string().min(1).max(256), apiKey: z.string().max(128).optional() })).mutation(async ({ input }) => {
      await saveWhitenoiseCredentials(input.email, input.password, input.apiKey);
      return { success: true } as const;
    }),
    reserveNumber: superAdminProcedure.input(z.object({ phone: z.string().min(7).max(20), service: z.string().min(1).max(64) })).mutation(async ({ input }) => {
      const config = await getWhitenoiseConfig();
      if (!config.apiKey) throw new Error("Whitenoise API key is not configured. Save it in the login card above.");
      const result = await reserveWhitenoiseNumber(config.apiKey, input.phone, input.service);
      if (!result.ok) throw new Error(result.message);
      return { success: true, message: result.message } as const;
    }),
    getRoster: superAdminProcedure.query(async () => getWhitenoiseRoster()),
    saveRoster: superAdminProcedure.input(z.object({ rows: z.array(z.object({ tester: z.string().max(160), teamLeader: z.string().max(160), number: z.string().max(32) })).max(2000) })).mutation(async ({ input }) => {
      return saveWhitenoiseRoster(input.rows);
    }),
    /**
     * Run an OTP check. Uses saved credentials + roster unless overridden.
     * Set manualSmsRows to bypass whitenoise auto-fetch (fallback).
     */
    check: superAdminProcedure.input(z.object({
      dateFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      dateTo: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      roster: z.array(z.object({ tester: z.string().max(160), teamLeader: z.string().max(160), number: z.string().max(32) })).max(2000).optional(),
      manualSmsRows: z.array(z.array(z.string().max(2000))).max(20000).optional(),
      useAutoFetch: z.boolean().default(true),
    })).mutation(async ({ input }) => {
      const roster = input.roster?.length ? input.roster : await getWhitenoiseRoster();
      if (!roster.length) throw new Error("No tester roster. Upload the tester Excel first.");
      let sms: WnSmsRecord[];
      let source: "whitenoise" | "manual";
      if (input.manualSmsRows?.length) {
        sms = parseManualSmsLog(input.manualSmsRows);
        source = "manual";
      } else if (input.useAutoFetch) {
        const config = await getWhitenoiseConfig();
        if (!config.email || !config.password) throw new Error("Whitenoise credentials are not configured. Save them first, or upload the SMS log manually.");
        const numbers = roster.map(r => r.number).filter(Boolean);
        sms = await fetchWhitenoiseSms(config.email, config.password, {
          dateFrom: wnRangeStart(input.dateFrom),
          dateTo: wnRangeEnd(input.dateTo),
          numbers,
        });
        source = "whitenoise";
      } else {
        throw new Error("No SMS data source. Enable auto-fetch or upload the SMS log.");
      }
      const analysis = analyzeOtp(roster, sms);
      return { ...analysis, smsCount: sms.length, source, dateFrom: input.dateFrom, dateTo: input.dateTo };
    }),
  }),
  /**
   * Bitswaresol SMS Gateway (new company portal). Super-admin only.
   * Credentials come from environment variables only — never Firestore,
   * never the client. See server/bitswaresol.ts.
   */
  bitswaresol: router({
    getConfig: superAdminProcedure.query(() => getBitswaresolConfig()),
    /**
     * Check MT SMS records on the portal for pasted numbers + date range.
     * Returns aggregated counts only (per number, per source, per MNO) —
     * message text is never returned.
     */
    check: superAdminProcedure.input(z.object({
      dateFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      dateTo: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      numbers: z.array(z.string().max(32)).min(1).max(2000),
      // UTC calendar days (05:00–05:00 PKT) instead of the portal's PKT days.
      utcDays: z.boolean().optional(),
      // Split by PKT time of day: main result [splitHourPkt:00, 24:00),
      // perNumberBefore [00:00, splitHourPkt:00). Reporting day is
      // 05:00–24:00 PKT (Fahad, 2026-12-15).
      splitHourPkt: z.number().int().min(0).max(23).optional(),
    })).mutation(async ({ input }) => {
      if (input.dateFrom > input.dateTo) throw new Error("From date must be on or before To date.");
      const config = getBitswaresolConfig();
      const password = getBitswaresolPassword();
      if (!password) {
        throw new Error("Bitswaresol password is not configured. Add BITSWARESOL_PASSWORD in Vercel → Settings → Environment Variables (Production), then redeploy.");
      }
      const result = await fetchBitswaresolSms(config.username, password, {
        dateFrom: input.dateFrom,
        dateTo: input.dateTo,
        numbers: input.numbers,
        utcDays: input.utcDays ?? false,
        splitHourPkt: input.splitHourPkt,
      }, config.baseUrl);
      return { ...result, dateFrom: input.dateFrom, dateTo: input.dateTo };
    }),
    /** Full records export (super-admin only), for company reconciliation. */
    records: superAdminProcedure.input(z.object({
      dateFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      dateTo: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      numbers: z.array(z.string().max(32)).min(1).max(2000),
    })).mutation(async ({ input }) => {
      const config = getBitswaresolConfig();
      const password = getBitswaresolPassword();
      if (!password) throw new Error("Bitswaresol password is not configured.");
      const { records, checkedNumbers } = await fetchBsRecords(config.username, password, {
        dateFrom: input.dateFrom, dateTo: input.dateTo, numbers: input.numbers,
      }, config.baseUrl);
      return { records, checkedNumbers };
    }),
    /**
     * Separated-sheet history. Rows are stored compactly as
     * [withNdc, withoutNdc, country, service, tester, teamLeader,
     *  smsTotal, smsSources, smsMno] (the last three are the portal check
     * results, saved with the sheet so they survive a reload).
     * Saving a file name that already exists updates that sheet.
     */
    saveSheet: superAdminProcedure.input(z.object({
      fileName: z.string().min(1).max(200),
      rows: z.array(z.tuple([
        z.string().max(32), z.string().max(32), z.string().max(64),
        z.string().max(64), z.string().max(64), z.string().max(64),
        z.string().max(16).optional(), z.string().max(256).optional(), z.string().max(256).optional(),
      ])).min(1).max(2000),
    })).mutation(async ({ input }) => {
      if (!isDbConfigured()) throw new Error("Database is unavailable");
      const rows: string[][] = input.rows.map((r) => [r[0], r[1], r[2], r[3], r[4], r[5], r[6] ?? "", r[7] ?? "", r[8] ?? ""]);
      const sheet = await saveBitswaresolSheet(input.fileName, rows);
      return { id: sheet.id, fileName: sheet.fileName, rowCount: sheet.rowCount, updatedAt: sheet.updatedAt };
    }),
    listSheets: superAdminProcedure.query(async () => {
      if (!isDbConfigured()) return [];
      const sheets = await listBitswaresolSheets();
      return sheets.map((s) => ({ id: s.id, fileName: s.fileName, rowCount: s.rowCount, updatedAt: s.updatedAt }));
    }),
    getSheet: superAdminProcedure.input(z.object({ id: z.number() })).query(async ({ input }) => {
      const sheet = await getBitswaresolSheet(input.id);
      if (!sheet) throw new Error("Sheet not found");
      return {
        id: sheet.id,
        fileName: sheet.fileName,
        updatedAt: sheet.updatedAt,
        rows: sheet.rows.map(([withNdc, withoutNdc, country, service, tester, teamLeader, smsTotal, smsSources, smsMno]) => ({
          withNdc,
          withoutNdc,
          country,
          service,
          tester,
          teamLeader,
          smsTotal: Number(smsTotal ?? 0) || 0,
          smsSources: smsSources ?? "",
          smsMno: smsMno ?? "",
        })),
      };
    }),
    deleteSheet: superAdminProcedure.input(z.object({ id: z.number() })).mutation(async ({ input }) => {
      if (!isDbConfigured()) throw new Error("Database is unavailable");
      await deleteBitswaresolSheet(input.id);
      return { success: true };
    }),
  }),
  /**
   * Portal Reports — super-admin-only daily OTP reports from the three
   * portals (Whitenoise, MAX/Bitswaresol, SuperX). The admin uploads a
   * numbers sheet, assigns tester / team leader per number, and the
   * server checks every number on the portal for one PKT day.
   * A report is unique per (portal, date, period): re-checking the same
   * day replaces only that day's report — past days are never touched.
   * See server/portalReports.ts. Message text is never stored.
   */
  portalReports: router({
    getConfig: superAdminProcedure.query(() => getPortalReportsConfig()),
    /**
     * Check one PKT day on a portal for the given sheet rows and save
     * the report. `date` defaults to today (PKT); an explicit date must
     * not be in the future. Returns the saved report in full.
     */
    makeReport: superAdminProcedure.input(z.object({
      portal: z.enum(["whitenoise", "max", "superx"]),
      date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      sheetName: z.string().max(200).optional(),
      rows: z.array(z.object({
        number: z.string().max(32),
        tester: z.string().max(64),
        teamLeader: z.string().max(64),
      })).min(1).max(2000),
    })).mutation(async ({ input }) => {
      if (!isDbConfigured()) throw new Error("Database is unavailable");
      const date = input.date ?? pktToday();
      if (date > pktToday()) throw new Error("Cannot make a report for a future date.");
      const run = await runPortalCheck(input.portal, date, input.rows);
      const built = buildPortalReport(input.portal, date, input.sheetName ?? "", run.rows);
      const saved = await savePortalReport(built);
      // The sheet used for a daily report becomes the portal's active
      // sheet — the automatic 3-hourly job checks the latest sheet.
      await savePortalActiveSheet(input.portal, input.sheetName ?? "", input.rows);
      return { ...saved, checkedNumbers: run.checkedNumbers, skippedNumbers: run.skippedNumbers };
    }),
    /**
     * Set the active sheet for a portal (the latest upload wins). The
     * automatic 3-hourly job checks this sheet's numbers. Cap is 3000
     * (Fahad 2026-12-05): his sheets hold 2600 numbers, and all of them
     * must be checked when an updated sheet is uploaded. The daily
     * makeReport cap stays 2000 — that check runs synchronously and
     * would time out on a full sheet; the daily report stays in chat.
     */
    saveActiveSheet: superAdminProcedure.input(z.object({
      portal: z.enum(["whitenoise", "max", "superx"]),
      sheetName: z.string().max(200),
      rows: z.array(z.object({
        number: z.string().max(32),
        tester: z.string().max(64),
        teamLeader: z.string().max(64),
      })).min(1).max(3000),
    })).mutation(async ({ input }) => {
      if (!isDbConfigured()) throw new Error("Database is unavailable");
      const sheet = await savePortalActiveSheet(input.portal, input.sheetName, input.rows);
      return { portal: sheet.portal, sheetName: sheet.sheetName, rowCount: sheet.rows.length, updatedAt: sheet.updatedAt };
    }),
    getActiveSheet: superAdminProcedure.input(z.object({ portal: z.enum(["whitenoise", "max", "superx"]) })).query(async ({ input }) => {
      if (!isDbConfigured()) return null;
      const sheet = await getPortalActiveSheet(input.portal);
      return sheet ? { portal: sheet.portal, sheetName: sheet.sheetName, rowCount: sheet.rows.length, updatedAt: sheet.updatedAt } : null;
    }),
    /** Per-portal 3-hourly status: active sheet + running/latest job. */
    get3hStatus: superAdminProcedure.query(async () => {
      if (!isDbConfigured()) return [];
      return get3hStatus();
    }),
    /**
     * Run one 3-hourly ticker pass now (same work the Vercel cron does
     * every 10 minutes). Starts new 3-hour windows when due and
     * advances running jobs by as many chunks as fit in the budget.
     */
    run3hTick: superAdminProcedure.mutation(async () => {
      if (!isDbConfigured()) throw new Error("Database is unavailable");
      return tick3h();
    }),
    /** Past reports, newest first. Per-number rows are left out — fetch one report with `get` for those. */
    list: superAdminProcedure.input(z.object({ portal: z.enum(["whitenoise", "max", "superx"]).optional() })).query(async ({ input }) => {
      if (!isDbConfigured()) return [];
      const reports = await listPortalReports(input.portal);
      return reports.map(({ perNumber: _perNumber, ...rest }) => rest);
    }),
    get: superAdminProcedure.input(z.object({ id: z.number() })).query(async ({ input }) => {
      const report = await getPortalReport(input.id);
      if (!report) throw new Error("Report not found");
      return report;
    }),
    delete: superAdminProcedure.input(z.object({ id: z.number() })).mutation(async ({ input }) => {
      if (!isDbConfigured()) throw new Error("Database is unavailable");
      await deletePortalReport(input.id);
      return { success: true };
    }),
  }),
  adminDashboard: router({
    reportDelivery: superAdminProcedure.query(() => reportDeliveryConfig()),
    sendTestReport: superAdminProcedure.mutation(async () => { const report = await compileDailyReport(); const delivery = await deliverDailyReport(report.date, report.workbook, `${report.summary}\n\nThis was a manual test dispatch from the Admin Dashboard.`); return { success: true, date: report.date, rows: report.rows.length, grandTotal: report.grandTotal, delivery }; }),
    exportReport: superAdminProcedure.mutation(async () => { const report = await compileDailyReport(); return { fileName: `Daily_Operations_Report_${report.date}.xlsx`, contentBase64: report.workbook.toString("base64"), date: report.date, rows: report.rows.length, grandTotal: report.grandTotal }; }),
    exportDailyReport: managerProcedure.input(z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() })).mutation(async ({ ctx, input }) => {
      const scope = await getRegionScope(ctx.user);
      const report = await compileDailyReport(input.date, scope?.regionId ?? undefined);
      return { fileName: `Daily_Operations_Report_${report.date}${scope ? `_Region${scope.regionId}` : ""}.xlsx`, contentBase64: report.workbook.toString("base64"), date: report.date, rows: report.rows.length, grandTotal: report.grandTotal };
    }),
    summary: managerProcedure.query(async ({ ctx }) => {
      if (!isDbConfigured()) return { users: [], payouts: [], metrics: { totalUsers: 0, pendingUsers: 0, activeUsers: 0, blockedUsers: 0, pendingPayouts: 0, approvedPayouts: 0, paidPayouts: 0, payoutValue: 0 } };
      const [userRows, payoutRows] = await Promise.all([listUsers(), listPayouts(200)]);
      const scope = await getRegionScope(ctx.user);
      const users = scope
        ? userRows.filter(u => u.regionId === scope.regionId && (u.accountRole === "team_leader" || u.accountRole === "tester"))
        : userRows;
      const payouts = scope ? payoutRows.filter(p => (p.testerId != null && scope.testerIds.includes(p.testerId)) || (p.teamLeaderId != null && scope.leaderIds.includes(p.teamLeaderId))) : payoutRows;
      const safeUsers = users.map(user => { const { passwordHash: _passwordHash, ...safeUser } = user; return safeUser; });
      const metrics = { totalUsers: safeUsers.length, pendingUsers: safeUsers.filter(user => user.accountStatus === "pending").length, activeUsers: safeUsers.filter(user => user.accountStatus === "active").length, blockedUsers: safeUsers.filter(user => user.accountStatus === "blocked").length, pendingPayouts: payouts.filter(row => row.reviewStatus === "PENDING").length, approvedPayouts: payouts.filter(row => row.reviewStatus === "APPROVED").length, paidPayouts: payouts.filter(row => row.reviewStatus === "PAID").length, payoutValue: payouts.filter(row => row.reviewStatus !== "REJECTED").reduce((sum, row) => sum + money(row.netPayout), 0) };
      return { users: safeUsers, payouts, metrics };
    }),
    approveUser: managerProcedure.input(z.object({ userId: z.number() })).mutation(async ({ ctx, input }) => {
      if (!isDbConfigured()) throw new Error("Database is unavailable");
      const target = await getUser(input.userId);
      if (!target) throw new Error("User not found");
      const scope = await getRegionScope(ctx.user);
      if (scope && target.regionId !== scope.regionId) throw new Error("User is not in your region");
      await updateUser(input.userId, { accountStatus: "active", isVerified: 1 });
      invalidateUserCache(target.openId);
      await addAuditLog({ action: "User Approved", userId: ctx.user.id, newValue: { userId: input.userId, email: target.email }, reason: "Staff approval" });
      return { success: true };
    }),
    reviewPayout: managerProcedure.input(z.object({ payoutId: z.number(), reviewStatus: z.enum(["PENDING", "APPROVED", "REJECTED", "PAID"]) })).mutation(async ({ ctx, input }) => {
      if (!isDbConfigured()) throw new Error("Database is unavailable");
      const target = await getPayout(input.payoutId);
      if (!target) throw new Error("Payout record not found");
      const scope = await getRegionScope(ctx.user);
      if (scope && !((target.testerId != null && scope.testerIds.includes(target.testerId)) || (target.teamLeaderId != null && scope.leaderIds.includes(target.teamLeaderId)))) throw new Error("Payout is not in your region");
      if (input.reviewStatus === "APPROVED" && target.status !== "MATCHED") throw new Error("Only matched payout records can be approved");
      await updatePayout(input.payoutId, { reviewStatus: input.reviewStatus });
      await addAuditLog({ action: "Payout Review Updated", userId: ctx.user.id, oldValue: { reviewStatus: target.reviewStatus }, newValue: input, reason: "Admin payout control" });
      return { success: true };
    }),
  }),
  dashboard: router({
    overview: protectedProcedure.input(z.object({ date: dateInput })).query(async ({ ctx, input }) => {
      await ensureWorkspaceInitialized(ctx.user.id);
      let data = await getWorkspaceData(toDate(input.date));
      const isManager = ctx.user.accountRole === "manager";
      const regionScope = isManager ? await getRegionScope(ctx.user) : null;
      if (regionScope) {
        data = { ...data, leaders: data.leaders.filter(leader => regionScope.leaderIds.includes(leader.id)), testers: data.testers.filter(tester => regionScope.testerIds.includes(tester.id)), performance: data.performance.filter(row => regionScope.testerIds.includes(row.testerId)), targets: data.targets.filter(row => (row.testerId != null && regionScope.testerIds.includes(row.testerId)) || (row.teamLeaderId != null && regionScope.leaderIds.includes(row.teamLeaderId))), payouts: data.payouts.filter(row => (row.testerId != null && regionScope.testerIds.includes(row.testerId)) || (row.teamLeaderId != null && regionScope.leaderIds.includes(row.teamLeaderId))) };
      } else if (ctx.user.role !== "admin" && !isHqLevel(ctx.user)) {
        const ownName = cleanName(ctx.user.name ?? "");
        const ownLeaderIds = data.leaders.filter(leader => ctx.user.accountRole === "team_leader" && cleanName(leader.name) === ownName).map(leader => leader.id);
        const allowedTesterIds = data.testers.filter(tester => ctx.user.accountRole === "team_leader" ? ownLeaderIds.includes(tester.teamLeaderId) : cleanName(tester.name) === ownName && (ctx.user.teamLeaderId == null || tester.teamLeaderId === ctx.user.teamLeaderId)).map(tester => tester.id);
        const allowedLeaderIds = data.testers.filter(tester => allowedTesterIds.includes(tester.id)).map(tester => tester.teamLeaderId);
        data = { ...data, leaders: data.leaders.filter(leader => allowedLeaderIds.includes(leader.id)), testers: data.testers.filter(tester => allowedTesterIds.includes(tester.id)), performance: data.performance.filter(row => allowedTesterIds.includes(row.testerId)), targets: data.targets.filter(row => (row.testerId != null && allowedTesterIds.includes(row.testerId)) || (row.teamLeaderId != null && allowedLeaderIds.includes(row.teamLeaderId))), payouts: data.payouts.filter(row => (row.testerId != null && allowedTesterIds.includes(row.testerId)) || (row.teamLeaderId != null && allowedLeaderIds.includes(row.teamLeaderId))) };
      }
      const projectMap = new Map(data.projects.map(project => [project.id, project]));
      const testerMap = new Map(data.testers.map(tester => [tester.id, tester]));
      const byLeader = new Map<number, { leaderId: number; leader: string; superX: number; sectionX: number; total: number; reporting: number; zero: number; activeTesters: number; testers: Record<string, number> }>();
      for (const leader of data.leaders.filter(item => item.status === "ACTIVE")) byLeader.set(leader.id, { leaderId: leader.id, leader: leader.name, superX: 0, sectionX: 0, total: 0, reporting: 0, zero: 0, activeTesters: data.testers.filter(t => t.teamLeaderId === leader.id && t.status === "ACTIVE").length, testers: {} });
      for (const row of data.performance) {
        const leader = byLeader.get(row.teamLeaderId); const project = projectMap.get(row.projectId); const tester = testerMap.get(row.testerId); const quantity = money(row.quantity);
        if (!leader) continue;
        leader.total += quantity; leader.testers[tester?.name ?? `Tester ${row.testerId}`] = (leader.testers[tester?.name ?? `Tester ${row.testerId}`] ?? 0) + quantity;
        const projectName = (project?.name ?? "").toLowerCase();
        if (projectName === "super x") leader.superX += quantity;
        else if (project) leader.sectionX += quantity;
      }
      Array.from(byLeader.values()).forEach(item => { item.reporting = Object.keys(item.testers).length; item.zero = Math.max(0, item.activeTesters - item.reporting); });
      const leaders = Array.from(byLeader.values()).map(item => ({ ...item, average: item.activeTesters ? item.total / item.activeTesters : 0, bestTester: Object.entries(item.testers).sort((a, b) => b[1] - a[1])[0]?.[0] ?? "—", lowestTester: Object.entries(item.testers).sort((a, b) => a[1] - b[1])[0]?.[0] ?? "—" }));
      // Keyed by tester id (NOT name): same-named testers on different teams keep separate totals.
      const leaderNameById = new Map(data.leaders.map(l => [l.id, l.name]));
      const testerTotals = data.testers.map(t => ({ id: t.id, name: t.name, leader: leaderNameById.get(t.teamLeaderId) ?? "Unassigned", total: 0 }));
      const totalsById = new Map(testerTotals.map(t => [t.id, t]));
      for (const row of data.performance) { const entry = totalsById.get(row.testerId); if (entry) entry.total += money(row.quantity); }
      const topTesters = testerTotals.sort((a, b) => b.total - a.total).slice(0, 10).map(({ id, name, leader, total }) => ({ id, name, leader, total }));
      const payoutTotals = data.payouts.reduce((acc, item) => { acc.gross += money(item.grossPayout); acc.net += money(item.netPayout); if (item.status !== "MATCHED") acc.exceptions += 1; return acc; }, { gross: 0, net: 0, exceptions: 0 });
      const isTester = ctx.user.accountRole === "tester";
      const safePayouts = isTester ? data.payouts.map(row => ({ ...row, grossPayout: 0, netPayout: 0, deductions: 0 })) : data.payouts;
      const safePayoutTotals = isTester ? { gross: 0, net: 0, exceptions: payoutTotals.exceptions } : payoutTotals;
      return { date: toDate(input.date).toISOString(), leaders, projects: data.projects, testers: data.testers, performance: data.performance, targets: data.targets, payouts: safePayouts, imports: data.imports, topTesters, payoutTotals: safePayoutTotals, totals: { superX: leaders.reduce((n, x) => n + x.superX, 0), sectionX: leaders.reduce((n, x) => n + x.sectionX, 0), total: leaders.reduce((n, x) => n + x.total, 0), activeTesters: data.testers.filter(t => t.status === "ACTIVE").length, reportingTesters: leaders.reduce((n, x) => n + x.reporting, 0), zeroTesters: leaders.reduce((n, x) => n + x.zero, 0) } };
    }),
  }),
  roster: router({
    list: protectedProcedure.query(async ({ ctx }) => {
      if (ctx.user.accountRole === "tester") return { leaders: [], testers: [] };
      await ensureWorkspaceInitialized(ctx.user.id);
      if (!isDbConfigured()) return { leaders: [], testers: [] };
      const leaderRows = await listTeamLeaders(); const testerRows = await listTesters();
      if (ctx.user.accountRole === "team_leader") { const own = leaderRows.find(leader => cleanName(leader.name) === cleanName(ctx.user.name ?? "")); if (!own) return { leaders: [], testers: [] }; return { leaders: [own], testers: testerRows.filter(tester => tester.teamLeaderId === own.id) }; }
      if (ctx.user.accountRole === "manager") { const scope = await getRegionScope(ctx.user); if (!scope) return { leaders: [], testers: [] }; return { leaders: leaderRows.filter(l => scope.leaderIds.includes(l.id)), testers: testerRows.filter(t => scope.testerIds.includes(t.id)) }; }
      return { leaders: leaderRows, testers: testerRows };
    }),
    addLeader: managerProcedure.input(z.object({ name: z.string().min(2), notes: z.string().optional() })).mutation(async ({ ctx, input }) => {
      if (!isDbConfigured()) throw new Error("Database is unavailable");
      const scope = await getRegionScope(ctx.user);
      const regionId = scope ? scope.regionId : (await listRegions()).find(r => r.code === "A")?.id ?? null;
      const id = await insertTeamLeader({ name: input.name.trim(), status: "ACTIVE", regionId, notes: input.notes ?? null });
      await addAuditLog({ action: "Team Leader Added", userId: ctx.user.id, newValue: { ...input, regionId } });
      return { id };
    }),
    addTester: managerProcedure.input(z.object({ name: z.string().min(2), teamLeaderId: z.number(), notes: z.string().optional() })).mutation(async ({ ctx, input }) => {
      if (!isDbConfigured()) throw new Error("Database is unavailable");
      const scope = await getRegionScope(ctx.user);
      if (scope && !scope.leaderIds.includes(input.teamLeaderId)) throw new Error("Team Leader is not in your region");
      const leader = await getTeamLeader(input.teamLeaderId);
      const name = input.name.trim();
      const existing = (await listTesters()).find(item => cleanName(item.name) === cleanName(name) && item.teamLeaderId === input.teamLeaderId);
      if (existing) {
        if (scope && existing.regionId !== scope.regionId && !scope.leaderIds.includes(existing.teamLeaderId)) throw new Error("Tester is not in your region");
        await updateTester(existing.id, { status: "ACTIVE", regionId: leader?.regionId ?? scope?.regionId ?? null, notes: input.notes ?? null });
        await addAuditLog({ action: "Tester Rejoined", userId: ctx.user.id, oldValue: existing, newValue: input });
        return { id: existing.id };
      }
      const id = await insertTester({ name, teamLeaderId: input.teamLeaderId, status: "ACTIVE", regionId: leader?.regionId ?? scope?.regionId ?? null, notes: input.notes ?? null });
      await addAuditLog({ action: "Tester Added", userId: ctx.user.id, newValue: input });
      return { id };
    }),
    moveTester: managerProcedure.input(z.object({ testerId: z.number(), teamLeaderId: z.number() })).mutation(async ({ ctx, input }) => {
      if (!isDbConfigured()) throw new Error("Database is unavailable");
      const scope = await getRegionScope(ctx.user);
      const target = await getTester(input.testerId);
      if (!target) throw new Error("Tester not found");
      if (scope && !scope.testerIds.includes(input.testerId)) throw new Error("Tester is not in your region");
      if (scope && !scope.leaderIds.includes(input.teamLeaderId)) throw new Error("Team Leader is not in your region");
      const old = await getTester(input.testerId);
      await updateTester(input.testerId, { teamLeaderId: input.teamLeaderId });
      await addAuditLog({ action: "Tester Moved", userId: ctx.user.id, oldValue: old, newValue: input });
      return { success: true };
    }),
    toggleTester: managerProcedure.input(z.object({ testerId: z.number(), status: z.enum(["ACTIVE", "INACTIVE"]) })).mutation(async ({ ctx, input }) => {
      if (!isDbConfigured()) throw new Error("Database is unavailable");
      const scope = await getRegionScope(ctx.user);
      if (scope && !scope.testerIds.includes(input.testerId)) throw new Error("Tester is not in your region");
      await updateTester(input.testerId, { status: input.status, dateInactive: input.status === "INACTIVE" ? new Date() : null });
      await addAuditLog({ action: input.status === "ACTIVE" ? "Tester Reactivated" : "Tester Deactivated", userId: ctx.user.id, newValue: input });
      return { success: true };
    }),
    deleteTester: managerProcedure.input(z.object({ testerId: z.number() })).mutation(async ({ ctx, input }) => {
      if (!isDbConfigured()) throw new Error("Database is unavailable");
      const scope = await getRegionScope(ctx.user);
      if (scope && !scope.testerIds.includes(input.testerId)) throw new Error("Tester is not in your region");
      const old = await getTester(input.testerId);
      if (!old) throw new Error("Tester not found");
      await deletePerformanceByTester(input.testerId);
      await deleteTargetsByTester(input.testerId);
      await deletePayoutsByTester(input.testerId);
      await deleteTester(input.testerId);
      await addAuditLog({ action: "Tester Deleted", userId: ctx.user.id, oldValue: old, reason: "User requested roster cleanup" });
      return { success: true };
    }),
    addOwnTester: protectedProcedure.input(z.object({ name: z.string().min(2), notes: z.string().optional() })).mutation(async ({ ctx, input }) => {
      if (ctx.user.accountRole !== "team_leader") throw new Error("Only Team Leaders can use this action");
      if (!isDbConfigured()) throw new Error("Database is unavailable");
      const own = (await listTeamLeaders()).find(leader => cleanName(leader.name) === cleanName(ctx.user.name ?? ""));
      if (!own) throw new Error("No team is linked to your account");
      const name = input.name.trim();
      // Same name may exist on another team — only treat it as a duplicate within this leader's own team.
      const existing = (await listTesters()).find(item => cleanName(item.name) === cleanName(name) && item.teamLeaderId === own.id);
      if (existing) {
        await updateTester(existing.id, { status: "ACTIVE", notes: input.notes ?? existing.notes });
        await addAuditLog({ action: "Tester Rejoined (Leader)", userId: ctx.user.id, oldValue: existing, newValue: input });
        return { id: existing.id };
      }
      const id = await insertTester({ name, teamLeaderId: own.id, status: "ACTIVE", notes: input.notes ?? null });
      await addAuditLog({ action: "Tester Added (Leader)", userId: ctx.user.id, newValue: { ...input, teamLeaderId: own.id } });
      return { id };
    }),
    updateOwnTester: protectedProcedure.input(z.object({ testerId: z.number(), name: z.string().min(2).optional(), status: z.enum(["ACTIVE", "INACTIVE"]).optional() })).mutation(async ({ ctx, input }) => {
      if (ctx.user.accountRole !== "team_leader") throw new Error("Only Team Leaders can use this action");
      if (!isDbConfigured()) throw new Error("Database is unavailable");
      const own = (await listTeamLeaders()).find(leader => cleanName(leader.name) === cleanName(ctx.user.name ?? ""));
      const target = await getTester(input.testerId);
      if (!own || !target || target.teamLeaderId !== own.id) throw new Error("You can only manage testers on your own team");
      const patch: Record<string, unknown> = {};
      if (input.name) patch.name = input.name.trim();
      if (input.status) { patch.status = input.status; patch.dateInactive = input.status === "INACTIVE" ? new Date() : null; }
      await updateTester(input.testerId, patch as Partial<Tester>);
      await addAuditLog({ action: "Tester Updated (Leader)", userId: ctx.user.id, oldValue: { id: target.id, name: target.name, status: target.status }, newValue: input });
      return { success: true };
    }),
    deleteLeader: managerProcedure.input(z.object({ teamLeaderId: z.number() })).mutation(async ({ ctx, input }) => {
      if (!isDbConfigured()) throw new Error("Database is unavailable");
      const scope = await getRegionScope(ctx.user);
      if (scope && !scope.leaderIds.includes(input.teamLeaderId)) throw new Error("Team Leader is not in your region");
      const old = await getTeamLeader(input.teamLeaderId);
      if (!old) throw new Error("Team Leader not found");
      const children = (await listTesters()).filter(tester => tester.teamLeaderId === input.teamLeaderId);
      for (const child of children) {
        await deletePerformanceByTester(child.id);
        await deleteTargetsByTester(child.id);
        await deletePayoutsByTester(child.id);
      }
      await deleteTestersByLeader(input.teamLeaderId);
      await deleteTargetsByLeader(input.teamLeaderId);
      await deletePayoutsByLeader(input.teamLeaderId);
      await deleteTeamLeader(input.teamLeaderId);
      await addAuditLog({ action: "Team Leader Deleted", userId: ctx.user.id, oldValue: old, reason: "User requested roster cleanup" });
      return { success: true };
    }),
  }),
  projects: router({
    list: protectedProcedure.query(async () => { if (!isDbConfigured()) return []; return listProjects(); }),
    add: hqAdminProcedure.input(z.object({ name: z.string().min(1).max(60), notes: z.string().max(500).optional() })).mutation(async ({ ctx, input }) => {
      if (!isDbConfigured()) throw new Error("Database is unavailable");
      const project = await upsertProjectByName(input.name.trim(), input.notes?.trim() || undefined);
      await addAuditLog({ action: "Project Added", userId: ctx.user.id, newValue: input });
      return { id: project.id };
    }),
    rename: hqAdminProcedure.input(z.object({ projectId: z.number(), name: z.string().min(1) })).mutation(async ({ ctx, input }) => {
      if (!isDbConfigured()) throw new Error("Database is unavailable");
      await updateProject(input.projectId, { name: input.name.trim() });
      await addAuditLog({ action: "Project Renamed", userId: ctx.user.id, newValue: input });
      return { success: true };
    }),
    delete: hqAdminProcedure.input(z.object({ projectId: z.number() })).mutation(async ({ ctx, input }) => {
      if (!isDbConfigured()) throw new Error("Database is unavailable");
      const used = await listPerformanceByProject(input.projectId, 1);
      if (used.length) throw new Error("Project has report data and cannot be deleted; rename it instead.");
      await deleteProject(input.projectId);
      await addAuditLog({ action: "Project Deleted", userId: ctx.user.id, newValue: input });
      return { success: true };
    }),
  }),
  payoutRules: router({
    list: protectedProcedure.query(async () => { if (!isDbConfigured()) return []; return listActivePayoutRules(); }),
    upsert: hqAdminProcedure.input(z.object({ projectId: z.number(), testerId: z.number().optional(), ratePerOtp: z.number().nonnegative().optional(), fixedAmount: z.number().nonnegative().optional(), notes: z.string().optional() })).mutation(async ({ ctx, input }) => {
      if (!isDbConfigured()) throw new Error("Database is unavailable");
      const existing = (await listPayoutRules()).find(rule => rule.projectId === input.projectId && rule.testerId === input.testerId && rule.status === "ACTIVE");
      if (existing) await updatePayoutRule(existing.id, { ratePerOtp: input.ratePerOtp, fixedAmount: input.fixedAmount, notes: input.notes });
      else await insertPayoutRule({ projectId: input.projectId, testerId: input.testerId, ratePerOtp: input.ratePerOtp, fixedAmount: input.fixedAmount, notes: input.notes });
      await addAuditLog({ action: "Payout Rule Updated", userId: ctx.user.id, newValue: input });
      return { success: true };
    }),
    calculate: protectedProcedure.input(z.object({ businessDate: z.string() })).query(async ({ ctx, input }) => {
      if (!isDbConfigured()) return { rows: [], totals: { payout: 0 } };
      const [performance, rules, projectRows, roster, leaders] = await Promise.all([listPerformanceByDate(toDate(input.businessDate)), listActivePayoutRules(), listProjects(), listTesters(), listTeamLeaders()]);
      const visibleTesterIds = ctx.user.role === "admin" ? null : roster.filter(tester => ctx.user.accountRole === "team_leader" ? cleanName(leaders.find(leader => leader.id === tester.teamLeaderId)?.name ?? "") === cleanName(ctx.user.name ?? "") : cleanName(tester.name) === cleanName(ctx.user.name ?? "") && (ctx.user.teamLeaderId == null || tester.teamLeaderId === ctx.user.teamLeaderId)).map(tester => tester.id);
      const rows = performance.filter(row => !visibleTesterIds || visibleTesterIds.includes(row.testerId)).map(row => {
        const rule = rules.find(item => item.projectId === row.projectId && item.testerId === row.testerId) ?? rules.find(item => item.projectId === row.projectId && !item.testerId);
        const otp = money(row.quantity);
        const payout = rule?.fixedAmount != null ? money(rule.fixedAmount) : otp * money(rule?.ratePerOtp);
        return { ...row, project: projectRows.find(item => item.id === row.projectId)?.name ?? "Unknown", tester: roster.find(item => item.id === row.testerId)?.name ?? "Unknown", leader: leaders.find(item => item.id === row.teamLeaderId)?.name ?? "Unassigned", otp, payout };
      });
      return { rows, totals: { payout: rows.reduce((sum, row) => sum + row.payout, 0) } };
    }),
  }),
  performance: router({
    myHistory: protectedProcedure.query(async ({ ctx }) => {
      if (!isDbConfigured()) return [];
      const allTesters = ctx.user.accountRole === "tester" ? await listTesters() : [];
      const ownTester = allTesters.find(tester => cleanName(tester.name) === cleanName(ctx.user.name ?? "") && tester.teamLeaderId === ctx.user.teamLeaderId)
        ?? allTesters.find(tester => cleanName(tester.name) === cleanName(ctx.user.name ?? ""));
      const rows = ownTester ? await listPerformanceByTester(ownTester.id) : [];
      const projectRows = await listProjects();
      return rows.map(row => ({ ...row, project: projectRows.find(project => project.id === row.projectId)?.name ?? "Unknown" })).slice(0, 200);
    }),
    teamHistory: protectedProcedure.query(async ({ ctx }) => {
      if (!isDbConfigured()) return [];
      const role = ctx.user.accountRole;
      if (role !== "team_leader" && role !== "manager" && !isHqLevel(ctx.user)) throw new Error("Only team leaders and managers can view team history");
      const allLeaders = await listTeamLeaders();
      const allTesters = await listTesters();
      let leaders = allLeaders;
      if (role === "team_leader") {
        const own = allLeaders.find(item => cleanName(item.name) === cleanName(ctx.user.name ?? ""));
        if (!own) return [];
        leaders = [own];
      } else if (role === "manager") {
        const scope = await getRegionScope(ctx.user);
        if (!scope) return [];
        leaders = allLeaders.filter(l => scope.leaderIds.includes(l.id));
      }
      const projectRows = await listProjects();
      const projectName = (id: number) => projectRows.find(project => project.id === id)?.name ?? "Unknown";
      const groups = [];
      for (const leader of leaders) {
        const testers = allTesters.filter(tester => tester.teamLeaderId === leader.id);
        for (const tester of testers) {
          const rows = await listPerformanceByTester(tester.id, 200);
          groups.push({
            testerId: tester.id,
            testerName: tester.name,
            teamLeader: leader.name,
            status: tester.status,
            total: rows.reduce((sum, row) => sum + Number(row.quantity), 0),
            records: rows.map(row => ({ id: row.id, businessDate: row.businessDate, project: projectName(row.projectId), quantity: Number(row.quantity), source: row.source ?? null })),
          });
        }
      }
      return groups;
    }),
    create: protectedProcedure.input(z.object({ businessDate: z.string(), testerId: z.number(), projectId: z.number(), quantity: z.union([z.number().nonnegative(), z.string().min(1).max(40)]), source: z.string().optional(), notes: z.string().optional() })).mutation(async ({ ctx, input }) => {
      const normalizedQuantity = parseQuantity(input.quantity);
      if (normalizedQuantity < 0) throw new Error("Quantity must be zero or greater");
      if (!isDbConfigured()) throw new Error("Database is unavailable");
      const tester = await getTester(input.testerId);
      if (!tester) throw new Error("Tester not found");
      if (ctx.user.accountRole === "tester" && (cleanName(tester.name) !== cleanName(ctx.user.name ?? "") || (ctx.user.teamLeaderId != null && tester.teamLeaderId !== ctx.user.teamLeaderId))) throw new Error("Testers can only submit their own numbers");
      if (ctx.user.accountRole === "team_leader") {
        const assignedLeader = await getTeamLeader(tester.teamLeaderId);
        if (!assignedLeader || cleanName(assignedLeader.name) !== cleanName(ctx.user.name ?? "")) throw new Error("Team Leaders can only submit for their assigned team");
      }
      if (ctx.user.accountRole === "manager") {
        const scope = await getRegionScope(ctx.user);
        if (!scope || !scope.testerIds.includes(input.testerId)) throw new Error("Tester is not in your region");
      }
      const date = toDate(input.businessDate);
      const existing = await findPerformance(date, input.testerId, input.projectId);
      if (existing) await updatePerformance(existing.id, { teamLeaderId: tester.teamLeaderId, quantity: money(existing.quantity) + normalizedQuantity, source: input.source, notes: input.notes });
      else await insertPerformance({ businessDate: date, testerId: input.testerId, teamLeaderId: tester.teamLeaderId, projectId: input.projectId, quantity: normalizedQuantity, source: input.source, notes: input.notes });
      await addAuditLog({ action: existing ? "Performance Accumulated" : "Performance Imported", userId: ctx.user.id, newValue: { ...input, quantity: normalizedQuantity }, oldValue: existing });
      return { success: true, accumulated: Boolean(existing), total: existing ? money(existing.quantity) + normalizedQuantity : normalizedQuantity };
    }),
  }),
  payouts: router({
    list: protectedProcedure.query(async ({ ctx }) => {
      if (!isDbConfigured()) return [];
      const rows = await listPayouts();
      if (isHqLevel(ctx.user)) return rows;
      if (ctx.user.accountRole === "manager") {
        const scope = await getRegionScope(ctx.user);
        if (!scope) return [];
        return rows.filter(row => (row.testerId != null && scope.testerIds.includes(row.testerId)) || (row.teamLeaderId != null && scope.leaderIds.includes(row.teamLeaderId)));
      }
      const [visible, leaders] = await Promise.all([listTesters(), listTeamLeaders()]);
      const ids = visible.filter(tester => ctx.user.accountRole === "team_leader" ? cleanName(leaders.find(leader => leader.id === tester.teamLeaderId)?.name ?? "") === cleanName(ctx.user.name ?? "") : cleanName(tester.name) === cleanName(ctx.user.name ?? "") && (ctx.user.teamLeaderId == null || tester.teamLeaderId === ctx.user.teamLeaderId)).map(tester => tester.id);
      const filtered = rows.filter(row => row.testerId != null && ids.includes(row.testerId));
      // Testers never see earnings: strip all amount fields
      if (ctx.user.accountRole === "tester") return filtered.map(row => ({ ...row, grossPayout: 0, netPayout: 0, deductions: 0 }));
      return filtered;
    }),
    update: managerProcedure.input(z.object({ payoutId: z.number(), netPayout: z.number().nonnegative(), grossPayout: z.number().nonnegative().optional(), deductions: z.number().nonnegative().optional(), notes: z.string().optional() })).mutation(async ({ ctx, input }) => {
      if (!isDbConfigured()) throw new Error("Database is unavailable");
      const old = await getPayout(input.payoutId);
      if (!old) throw new Error("Payout record not found");
      const scope = await getRegionScope(ctx.user);
      if (scope && !((old.testerId != null && scope.testerIds.includes(old.testerId)) || (old.teamLeaderId != null && scope.leaderIds.includes(old.teamLeaderId)))) throw new Error("Payout is not in your region");
      const gross = input.grossPayout ?? input.netPayout + (input.deductions ?? old.deductions);
      const deductions = input.deductions ?? old.deductions;
      await updatePayout(input.payoutId, { grossPayout: gross, deductions, netPayout: input.netPayout, notes: input.notes ?? old.notes });
      await addAuditLog({ action: "Payout Overridden", userId: ctx.user.id, oldValue: old, newValue: input, reason: "Payout override" });
      return { success: true };
    }),
    delete: managerProcedure.input(z.object({ payoutId: z.number() })).mutation(async ({ ctx, input }) => {
      if (!isDbConfigured()) throw new Error("Database is unavailable");
      const old = await getPayout(input.payoutId);
      if (!old) throw new Error("Payout record not found");
      const scope = await getRegionScope(ctx.user);
      if (scope && !((old.testerId != null && scope.testerIds.includes(old.testerId)) || (old.teamLeaderId != null && scope.leaderIds.includes(old.teamLeaderId)))) throw new Error("Payout is not in your region");
      await deletePayout(input.payoutId);
      await addAuditLog({ action: "Payout Deleted", userId: ctx.user.id, oldValue: old, reason: "Payout override" });
      return { success: true };
    }),
    importText: managerProcedure.input(z.object({ fileName: z.string(), rawText: z.string().min(1) })).mutation(async ({ ctx, input }) => {
      if (!isDbConfigured()) throw new Error("Database is unavailable");
      const roster = await listTesters(); const leaders = await listTeamLeaders(); const projectRows = await listProjects();
      const rows = input.rawText.split(/\r?\n/).map((line: string) => line.trim()).filter(Boolean); let matched = 0; let exceptions = 0; const created: unknown[] = [];
      const seenRows = new Set<string>();
      for (let index = 0; index < rows.length; index++) {
        const line = rows[index] ?? "";
        const parts = line.split(/[,\t|]+/).map((p: string) => p.trim()).filter(Boolean); const rawName = parts[0] ?? ""; const amountToken = parts.find((p: string) => /\d/.test(p) && !/^\d{4}-\d{2}-\d{2}$/.test(p)); const amount = amountToken ? Number(amountToken.replace(/[^0-9.-]/g, "")) : NaN; const exactMatches = roster.filter(item => item.name.toLowerCase() === rawName.toLowerCase()); const ambiguous = exactMatches.length > 1; const tester = exactMatches.length === 1 ? exactMatches[0] : undefined; const possible = !tester && !ambiguous ? roster.find(item => item.name.toLowerCase().startsWith(rawName.toLowerCase()) || rawName.toLowerCase().startsWith(item.name.toLowerCase())) : undefined; const duplicate = seenRows.has(line.toLowerCase()); seenRows.add(line.toLowerCase()); const leader = tester ? leaders.find(item => item.id === tester.teamLeaderId) : undefined; const status = !Number.isFinite(amount) ? "MISSING_AMOUNT" : duplicate ? "DUPLICATE" : ambiguous ? "CONFLICT" : tester ? "MATCHED" : possible ? "POSSIBLE_MATCH" : "UNMATCHED";
        if (status === "MATCHED") matched++; else exceptions++;
        const note = ambiguous ? `Ambiguous tester name matched ${exactMatches.length} roster records` : possible ? `Possible match: ${possible.name}` : duplicate ? "Repeated source row" : `Source row ${index + 1}`;
        const id = await insertPayout({ payoutDate: new Date(), testerId: tester?.id ?? null, teamLeaderId: leader?.id ?? null, testerNameRaw: rawName || `Row ${index + 1}`, projectNameRaw: parts[1] ?? null, projectId: projectRows.find(p => p.name.toLowerCase() === (parts[1] ?? "").toLowerCase())?.id ?? null, grossPayout: Number.isFinite(amount) ? amount : 0, deductions: 0, netPayout: Number.isFinite(amount) ? amount : 0, sourceFile: input.fileName, status: status as Payout["status"], reviewStatus: "PENDING", createdAt: new Date(), notes: note });
        created.push({ id });
      }
      await insertImport({ fileName: input.fileName, recordCount: rows.length, matchedCount: matched, exceptionCount: exceptions, status: exceptions ? "PARTIAL" : "PROCESSED", rawData: input.rawText });
      await addAuditLog({ action: "Payout Imported", userId: ctx.user.id, userCommand: input.fileName, newValue: { records: rows.length, matched, exceptions } });
      return { records: rows.length, matched, exceptions, created };
    }),
  }),
  targets: router({
    list: protectedProcedure.query(async () => { if (!isDbConfigured()) return []; return listActiveTargets(); }),
    create: protectedProcedure.input(z.object({ target: z.number().nonnegative(), level: z.enum(["TESTER", "TEAM_LEADER", "PROJECT", "DAILY", "WEEKLY", "MONTHLY"]), testerId: z.number().optional(), teamLeaderId: z.number().optional(), projectId: z.number().optional(), effectiveDate: z.string(), endDate: z.string().optional() })).mutation(async ({ ctx, input }) => {
      if (!isDbConfigured()) throw new Error("Database is unavailable");
      const isAdmin = isHqLevel(ctx.user);
      if (ctx.user.accountRole === "tester") throw new Error("Only Team Leaders and Admins can set targets.");
      if (ctx.user.accountRole === "manager") {
        const scope = await getRegionScope(ctx.user);
        if (!scope) throw new Error("No region assigned to your account");
        if (input.teamLeaderId && !scope.leaderIds.includes(input.teamLeaderId)) throw new Error("Team Leader is not in your region");
        if (input.testerId && !scope.testerIds.includes(input.testerId)) throw new Error("Tester is not in your region");
      } else if (!isAdmin) {
        const leaders = await listTeamLeaders();
        const own = leaders.find(leader => cleanName(leader.name) === cleanName(ctx.user.name ?? ""));
        if (input.teamLeaderId && (!own || input.teamLeaderId !== own.id)) throw new Error("You can only set targets for your own team.");
        if (input.testerId) { const tester = await getTester(input.testerId); if (!tester || !own || tester.teamLeaderId !== own.id) throw new Error("You can only set targets for testers on your own team."); }
      }
      const id = await insertTarget({ target: input.target, level: input.level, testerId: input.testerId, teamLeaderId: input.teamLeaderId, projectId: input.projectId, effectiveDate: toDate(input.effectiveDate), endDate: input.endDate ? toDate(input.endDate) : undefined });
      await addAuditLog({ action: "Target Changed", userId: ctx.user.id, newValue: input });
      return { id };
    }),
    update: protectedProcedure.input(z.object({ targetId: z.number().int().positive(), target: z.number().nonnegative(), effectiveDate: z.string(), endDate: z.string().optional() })).mutation(async ({ ctx, input }) => {
      const isAdmin = isManagerLevel(ctx.user);
      if (!isAdmin) throw new Error("Only admins can edit targets");
      if (!isHqLevel(ctx.user)) {
        const scope = await getRegionScope(ctx.user);
        const existingCheck = await getTarget(input.targetId);
        if (!existingCheck) throw new Error("Target not found");
        if (scope && !((existingCheck.testerId != null && scope.testerIds.includes(existingCheck.testerId)) || (existingCheck.teamLeaderId != null && scope.leaderIds.includes(existingCheck.teamLeaderId)))) throw new Error("Target is not in your region");
      }
      if (!isDbConfigured()) throw new Error("Database is unavailable");
      const existing = await getTarget(input.targetId);
      if (!existing) throw new Error("Target not found");
      const patch: Record<string, unknown> = { target: input.target, effectiveDate: toDate(input.effectiveDate) };
      if (input.endDate !== undefined) patch.endDate = input.endDate ? toDate(input.endDate) : null;
      await updateTarget(input.targetId, patch as Partial<Target>);
      await addAuditLog({ action: "Target Updated", userId: ctx.user.id, oldValue: { target: existing.target, effectiveDate: existing.effectiveDate, endDate: existing.endDate }, newValue: input, reason: "Admin target correction" });
      return { success: true };
    }),
    remove: protectedProcedure.input(z.object({ targetId: z.number().int().positive() })).mutation(async ({ ctx, input }) => {
      const isAdmin = isManagerLevel(ctx.user);
      if (!isAdmin) throw new Error("Only admins can delete targets");
      if (!isHqLevel(ctx.user)) {
        const scope = await getRegionScope(ctx.user);
        const existingCheck = await getTarget(input.targetId);
        if (!existingCheck) throw new Error("Target not found");
        if (scope && !((existingCheck.testerId != null && scope.testerIds.includes(existingCheck.testerId)) || (existingCheck.teamLeaderId != null && scope.leaderIds.includes(existingCheck.teamLeaderId)))) throw new Error("Target is not in your region");
      }
      if (!isDbConfigured()) throw new Error("Database is unavailable");
      const existing = await getTarget(input.targetId);
      if (!existing) throw new Error("Target not found");
      await deleteTarget(input.targetId);
      await addAuditLog({ action: "Target Deleted", userId: ctx.user.id, oldValue: { id: existing.id, level: existing.level, target: existing.target }, reason: "Admin target removal" });
      return { success: true };
    }),
  }),
  audit: router({ list: managerProcedure.query(async ({ ctx }) => {
    const logs = await listAuditLogs();
    if (isHqLevel(ctx.user)) return logs;
    // Managers see audit entries touching their region's roster.
    const scope = await getRegionScope(ctx.user);
    if (!scope) return [];
    const ids = new Set([...scope.leaderIds, ...scope.testerIds]);
    return logs.filter(log => {
      const v = log.newValue as Record<string, unknown> | null;
      const o = log.oldValue as Record<string, unknown> | null;
      const check = (obj: Record<string, unknown> | null) => obj && (
        (typeof obj.testerId === "number" && ids.has(obj.testerId)) ||
        (typeof obj.teamLeaderId === "number" && ids.has(obj.teamLeaderId))
      );
      return check(v) || check(o) || log.userId === ctx.user.id;
    });
  }) }),
  settings: router({
    get: superAdminProcedure.query(async () => {
      if (!isDbConfigured()) throw new Error("Database is unavailable");
      const settings = await getAppSettings();
      const { smtpPass: _smtpPass, ...safe } = settings;
      return { ...safe, smtpConfigured: Boolean(settings.smtpHost && settings.smtpUser && settings.smtpPass) };
    }),
    update: superAdminProcedure.input(z.object({
      reportTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use HH:MM, e.g. 22:30").optional(),
      timezone: z.string().min(1).max(60).optional(),
      adminEmail: z.string().email().max(320).nullable().optional(),
      smtpHost: z.string().max(200).nullable().optional(),
      smtpPort: z.number().int().min(1).max(65535).optional(),
      smtpSecure: z.boolean().optional(),
      smtpUser: z.string().max(200).nullable().optional(),
      smtpPass: z.string().max(500).optional(),
      smtpFrom: z.string().max(320).nullable().optional(),
      autoReportEnabled: z.boolean().optional(),
      emailVerificationEnabled: z.boolean().optional(),
    })).mutation(async ({ ctx, input }) => {
      if (!isDbConfigured()) throw new Error("Database is unavailable");
      const patch: Record<string, unknown> = {};
      if (input.autoReportEnabled !== undefined) patch.autoReportEnabled = input.autoReportEnabled ? 1 : 0;
      if (input.emailVerificationEnabled !== undefined) patch.emailVerificationEnabled = input.emailVerificationEnabled ? 1 : 0;
      if (input.reportTime !== undefined) patch.reportTime = input.reportTime;
      if (input.timezone !== undefined) patch.timezone = input.timezone;
      if (input.adminEmail !== undefined) patch.adminEmail = input.adminEmail;
      if (input.smtpHost !== undefined) patch.smtpHost = input.smtpHost || null;
      if (input.smtpPort !== undefined) patch.smtpPort = input.smtpPort;
      if (input.smtpSecure !== undefined) patch.smtpSecure = input.smtpSecure ? 1 : 0;
      if (input.smtpUser !== undefined) patch.smtpUser = input.smtpUser || null;
      if (input.smtpPass) patch.smtpPass = input.smtpPass; // empty => keep existing
      if (input.smtpFrom !== undefined) patch.smtpFrom = input.smtpFrom || null;
      const updated = await updateAppSettings(patch as Parameters<typeof updateAppSettings>[0]);
      await addAuditLog({ action: "Automation Settings Updated", userId: ctx.user.id, newValue: { ...patch, smtpPass: patch.smtpPass ? "***" : undefined } });
      const { smtpPass: _smtpPass, ...safe } = updated;
      return { ...safe, smtpConfigured: Boolean(updated.smtpHost && updated.smtpUser && updated.smtpPass) };
    }),
    deliveryStatus: superAdminProcedure.query(async () => {
      if (!isDbConfigured()) throw new Error("Database is unavailable");
      return reportAutomationStatus();
    }),
    runReportNow: superAdminProcedure.input(z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) })).mutation(async ({ ctx, input }) => {
      if (!isDbConfigured()) throw new Error("Database is unavailable");
      const report = await compileDailyReport(input.date);
      const delivery = await deliverDailyReport(report.date, report.workbook, report.summary);
      await updateAppSettings({ lastAutoReport: new Date().toISOString() });
      await addAuditLog({ action: "Manual Report Run", userId: ctx.user.id, newValue: { date: report.date, grandTotal: report.grandTotal, delivery } });
      return {
        date: report.date,
        rows: report.rows.length,
        grandTotal: report.grandTotal,
        delivery,
        fileName: `Daily_Operations_Report_${report.date}.xlsx`,
        workbookBase64: report.workbook.toString("base64"),
      };
    }),
  }),
  assistant: router({
    chat: protectedProcedure.input(z.object({ messages: z.array(z.object({ role: z.enum(["user", "assistant", "system"]), content: z.string() })).min(1), businessDate: z.string().optional() })).mutation(async ({ ctx, input }) => {
      const latest = input.messages[input.messages.length - 1]?.content ?? "";
      if (!isDbConfigured()) throw new Error("Database is unavailable");
      await ensureWorkspaceInitialized(ctx.user.id);
      const reportDate = input.businessDate ?? new Date().toISOString().slice(0, 10);
      const [allTesters, allLeaders, projectRows] = await Promise.all([listTesters(), listTeamLeaders(), listActiveProjects()]);
      const activeProjectNames = projectRows.map(project => project.name);
      // HQ-level (super_admin/hq_admin) sees everything; managers are region-scoped.
      const isHq = isHqLevel(ctx.user);
      const regionScope = !isHq && ctx.user.accountRole === "manager" ? await getRegionScope(ctx.user) : null;
      const roster = regionScope ? allTesters.filter(t => regionScope.testerIds.includes(t.id)) : allTesters;
      const leaderRows = regionScope ? allLeaders.filter(l => regionScope.leaderIds.includes(l.id)) : allLeaders;
      const isAdmin = isHq;
      const commandUser: CommandUser = { id: ctx.user.id, name: ctx.user.name, accountRole: ctx.user.accountRole, isAdmin, teamLeaderId: ctx.user.teamLeaderId ?? null };
      const ownLeader = commandUser.accountRole === "team_leader" ? leaderRows.find(item => cleanName(item.name) === cleanName(commandUser.name ?? "")) : undefined;
      const scopeTesters = isAdmin || regionScope ? roster : commandUser.accountRole === "team_leader" ? roster.filter(item => ownLeader && item.teamLeaderId === ownLeader.id) : roster.filter(item => cleanName(item.name) === cleanName(commandUser.name ?? "") && (commandUser.teamLeaderId == null || item.teamLeaderId === commandUser.teamLeaderId));
      const scopeLeaders = isAdmin || regionScope ? leaderRows : ownLeader ? [ownLeader] : [];
      const scopeTesterIds = new Set(scopeTesters.map(t => t.id));

      // Layer 1: deterministic commands (instant, no LLM). Handles report logging with
      // accumulation + roster auto-add, add/remove tester/team leader, and set_target.
      const command = parseAssistantCommand(latest, activeProjectNames);
      if (command.type !== "unknown") {
        const content = await executeAssistantCommand(commandUser, command, { roster, leaderRows, projectRows, reportDate, latest });
        return { content, ingestion: null };
      }

      // Layer 2: deterministic workspace questions over role-scoped rows.
      // Date-aware: "yesterday", "this week", "this month", or an explicit date widen the snapshot.
      const range = parseQuestionDateRange(latest, reportDate);
      const directAnswer = answerWorkspaceQuestion(latest, await buildWorkspaceSnapshot(scopeTesters, scopeLeaders, projectRows, range.from, range.to, range.label));
      if (directAnswer) return { content: directAnswer, ingestion: null };

      // Layer 3: LLM fallback for multi-row reports, payout rules, and free-form chat.
      const answer = await invokeLLM({
        messages: [{ role: "system", content: `You are a daily operations, reporting, and payout engine. Return JSON only. Active project order is: ${activeProjectNames.join(" / ")}. Commands include addLeader, addTester, deleteLeader, deleteTester, addProject, renameProject, deleteProject, setPayoutRule. A setPayoutRule action stores either rate per OTP or a fixed tester/project amount; parse 2k, 3.5k, and 5k as 2000, 3500, and 5000. If the user asks for payout, set payoutRequested true. Only create roster/project/rule records for explicit database commands. For reports, parse named project values and slash notation X/Y or X/Y/Z strictly in active project order. Return one row per tester with a values array containing project names and quantities. Leave leader empty when omitted so the server can infer it. Fuzzy-match abbreviations and typos, but never invent counts. ` }, ...input.messages.filter(message => message.role !== "system").map(message => ({ role: message.role as "user" | "assistant", content: message.content }))],
        response_format: { type: "json_schema", json_schema: { name: "assistant_command", strict: true, schema: { type: "object", properties: { answer: { type: "string" }, date: { type: "string" }, payoutRequested: { type: "boolean" }, actions: { type: "array", items: { type: "object", properties: { type: { type: "string", enum: ["addLeader", "addTester", "deleteLeader", "deleteTester", "addProject", "renameProject", "deleteProject", "setPayoutRule"] }, name: { type: "string" }, leader: { type: "string" }, projectId: { type: "number" }, project: { type: "string" }, tester: { type: "string" }, rate: { type: "number" }, fixed: { type: "number" } }, required: ["type", "name", "leader", "projectId", "project", "tester", "rate", "fixed"], additionalProperties: false } }, rows: { type: "array", items: { type: "object", properties: { leader: { type: "string" }, tester: { type: "string" }, values: { type: "array", items: { type: "object", properties: { project: { type: "string" }, quantity: { type: "number" } }, required: ["project", "quantity"], additionalProperties: false } } }, required: ["leader", "tester", "values"], additionalProperties: false } }, notes: { type: "array", items: { type: "string" } } }, required: ["answer", "date", "payoutRequested", "actions", "rows", "notes"], additionalProperties: false } } },
        max_tokens: 4000,
      });
      const responseContent = answer.choices?.[0]?.message?.content;
      let extraction: { answer?: string; date?: string; payoutRequested?: boolean; actions?: Array<{ type: string; name: string; leader: string; projectId: number; project: string; tester: string; rate: number; fixed: number }>; rows: Array<{ leader: string; tester: string; values: Array<{ project: string; quantity: number }> }>; notes?: string[] } = { rows: [] };
      try { extraction = JSON.parse(textFromLLM(responseContent ?? "{}")); } catch { /* fall through to normal chat response */ }
      const llmReportDate = extraction.date && /^\d{4}-\d{2}-\d{2}$/.test(extraction.date) ? extraction.date : reportDate;
      let stored = 0; const exceptions: string[] = [...(extraction.notes ?? [])];
      const reportRows: Array<{ leader: string; tester: string; superX: number; sectionX: number; total: number; superXPayout: number; sectionXPayout: number; totalPayout: number }> = [];
      for (const action of extraction.actions ?? []) {
        const name = action.name.trim(); const leaderName = action.leader.trim();
        if (!isAdmin) { exceptions.push(`Admin approval is required for the ${action.type} command.`); continue; }
        if (action.type === "addLeader" && name) await upsertTeamLeader(name);
        if (action.type === "addProject" && action.project.trim()) await upsertProjectByName(action.project.trim());
        if (action.type === "renameProject" && action.projectId && action.project.trim()) await updateProject(action.projectId, { name: action.project.trim() });
        if (action.type === "deleteProject" && action.projectId) { const used = await listPerformanceByProject(action.projectId, 1); if (!used.length) await deleteProject(action.projectId); else exceptions.push(`Project ${action.project} has data and was not deleted`); }
        if (action.type === "setPayoutRule" && action.project.trim()) { const project = (await listProjects()).find(item => cleanName(item.name) === cleanName(action.project)); const ruleTesters = await listTesters(); const ruleLeader = leaderName ? (await listTeamLeaders()).find(item => cleanName(item.name) === cleanName(leaderName)) : undefined; const nameMatches = action.tester.trim() ? ruleTesters.filter(item => cleanName(item.name) === cleanName(action.tester.trim())) : []; let tester: typeof ruleTesters[number] | undefined; if (nameMatches.length === 1) tester = nameMatches[0]; else if (nameMatches.length > 1 && ruleLeader) tester = nameMatches.find(item => item.teamLeaderId === ruleLeader.id); if (!project) exceptions.push(`Project ${action.project} was not found for payout rule`); else if (nameMatches.length > 1 && !tester) exceptions.push(`Multiple testers named ${action.tester.trim()} — specify the team (e.g. "${action.tester.trim()} under <team leader>"); rule not set.`); else { const existing = (await listPayoutRules()).find(item => item.projectId === project.id && item.testerId === tester?.id && item.status === "ACTIVE"); const payload = { projectId: project.id, testerId: tester?.id, ratePerOtp: action.rate > 0 ? action.rate : undefined, fixedAmount: action.fixed > 0 ? action.fixed : undefined, notes: latest.slice(0, 1000) }; if (existing) await updatePayoutRule(existing.id, payload); else await insertPayoutRule(payload); } }
        if (action.type === "addTester" && name && leaderName) { const leader = await upsertTeamLeader(leaderName); await upsertTesterByName(name, leader.id); }
        if (action.type === "deleteLeader") { const leader = (await listTeamLeaders()).find(item => cleanName(item.name) === cleanName(name)); if (!leader) exceptions.push(`Team Leader ${name} was not found`); else { const activeChildren = (await listTesters()).filter(item => item.teamLeaderId === leader.id && item.status === "ACTIVE"); if (activeChildren.length) exceptions.push(`Cannot remove ${leader.name}: ${activeChildren.length} active tester(s) remain on the team`); else { await updateTeamLeader(leader.id, { status: "INACTIVE" }); await addAuditLog({ action: "Team Leader Deactivated", userId: ctx.user.id, oldValue: leader, userCommand: latest, reason: "AI deletion command (history preserved)" }); } } }
        if (action.type === "deleteTester") { const allMatches = (await listTesters()).filter(item => cleanName(item.name) === cleanName(name)); let matches = allMatches; if (leaderName && matches.length > 1) { const leaders = await listTeamLeaders(); const target = leaders.find(item => cleanName(item.name) === cleanName(leaderName)); if (target) matches = matches.filter(item => item.teamLeaderId === target.id); } if (!matches.length) exceptions.push(`Tester ${name} was not found`); else if (matches.length > 1) exceptions.push(`Multiple testers named ${name} — specify the team (e.g. "${name} under <team leader>"); nothing was deactivated.`); else { const tester = matches[0]!; await updateTester(tester.id, { status: "INACTIVE", dateInactive: new Date() }); await addAuditLog({ action: "Tester Deactivated", userId: ctx.user.id, oldValue: tester, userCommand: latest, reason: "AI deletion command (history preserved)" }); } }
      }
      const [freshRoster, freshLeaders, freshProjects, rules] = await Promise.all([listTesters(), listTeamLeaders(), listProjects(), listActivePayoutRules()]);
      const projectByName = new Map(freshProjects.map(project => [cleanName(project.name), project]));
      const grouped = new Map<string, { leaderName: string; testerName: string; values: Map<string, number>; tester?: typeof freshRoster[number]; leader?: typeof freshLeaders[number] }>();
      const scopedRoster = regionScope ? freshRoster.filter(item => regionScope.testerIds.includes(item.id)) : isHq ? freshRoster : freshRoster.filter(item => scopeTesterIds.has(item.id));
      for (const row of extraction.rows) {
        let candidates = scopedRoster.filter(item => cleanName(item.name) === cleanName(row.tester));
        if (!candidates.length && !isHq && !regionScope) { exceptions.push(`Tester ${row.tester} is not in your scope; row skipped.`); continue; }
        const explicitLeader = row.leader.trim() ? freshLeaders.find(item => cleanName(item.name) === cleanName(row.leader)) : undefined;
        // Same name on different teams: an explicit leader ("Rimsha under Fahad Mustafa") picks the right one.
        if (explicitLeader && candidates.length > 1) { const underLeader = candidates.filter(item => item.teamLeaderId === explicitLeader.id); if (underLeader.length) candidates = underLeader; }
        const tester = candidates.length === 1 ? candidates[0] : undefined;
        const inferredLeader = tester ? freshLeaders.find(item => item.id === tester.teamLeaderId) : undefined;
        const leader = explicitLeader ?? inferredLeader;
        const leaderName = leader?.name ?? (row.leader.trim() || "Unassigned");
        const key = `${cleanName(leaderName)}|${cleanName(row.tester)}`;
        const item = grouped.get(key) ?? { leaderName, testerName: row.tester.trim(), values: new Map<string, number>(), tester, leader };
        for (const value of row.values) item.values.set(cleanName(value.project), (item.values.get(cleanName(value.project)) ?? 0) + Number(value.quantity));
        item.tester = tester ?? item.tester; item.leader = leader ?? item.leader; grouped.set(key, item);
      }
      for (const tester of scopedRoster.filter(item => item.status === "ACTIVE")) {
        const leader = freshLeaders.find(item => item.id === tester.teamLeaderId); if (!leader) continue;
        const key = `${cleanName(leader.name)}|${cleanName(tester.name)}`;
        if (!grouped.has(key)) grouped.set(key, { leaderName: leader.name, testerName: tester.name, values: new Map(), tester, leader });
      }
      for (const row of Array.from(grouped.values())) {
        const values = Array.from(projectByName.values()).map(project => ({ project, quantity: row.values.get(cleanName(project.name)) ?? 0 }));
        if (!row.tester || !row.leader) { exceptions.push(`Could not safely match ${row.testerName}; row kept in report only.`); const sxProj = freshProjects.find(p => cleanName(p.name) === "super x"); const oxProj = freshProjects.find(p => p.id !== sxProj?.id); reportRows.push({ leader: row.leaderName, tester: row.testerName, superX: row.values.get("super x") ?? (sxProj ? row.values.get(cleanName(sxProj.name)) ?? 0 : 0), sectionX: oxProj ? row.values.get(cleanName(oxProj.name)) ?? 0 : 0, total: Array.from(row.values.values()).reduce((a, b) => a + b, 0), superXPayout: 0, sectionXPayout: 0, totalPayout: 0 }); continue; }
        for (const value of values.filter(item => row.values.has(cleanName(item.project.name)))) {
          const existing = await findPerformance(toDate(llmReportDate), row.tester.id, value.project.id);
          const accumulated = (existing ? money(existing.quantity) : 0) + value.quantity;
          if (existing) await updatePerformance(existing.id, { quantity: accumulated, source: "AI assistant", notes: latest.slice(0, 1000) });
          else await insertPerformance({ businessDate: toDate(llmReportDate), testerId: row.tester.id, teamLeaderId: row.leader.id, projectId: value.project.id, quantity: value.quantity, source: "AI assistant", notes: latest.slice(0, 1000) });
        }
        const saved = (await listPerformanceByDate(toDate(llmReportDate))).filter(item => item.testerId === row.tester!.id).slice(0, 50);
        const totals = new Map(freshProjects.map(project => [project.id, saved.filter(item => item.projectId === project.id).reduce((sum, item) => sum + Number(item.quantity), 0)]));
        const superXProject = freshProjects.find(p => cleanName(p.name) === "super x");
        const otherProject = freshProjects.find(p => p.id !== superXProject?.id);
        const superX = totals.get(superXProject?.id ?? -1) ?? 0; const sectionX = totals.get(otherProject?.id ?? -1) ?? 0;
        const payoutsByProject = new Map(freshProjects.map(project => { const otp = totals.get(project.id) ?? 0; const rule = rules.find(item => item.projectId === project.id && item.testerId === row.tester?.id) ?? rules.find(item => item.projectId === project.id && !item.testerId); return [project.id, rule?.fixedAmount != null ? money(rule.fixedAmount) : otp * money(rule?.ratePerOtp)] as const; }));
        const superXPayout = payoutsByProject.get(superXProject?.id ?? -1) ?? 0; const sectionXPayout = payoutsByProject.get(otherProject?.id ?? -1) ?? 0;
        stored += 1; reportRows.push({ leader: row.leader.name, tester: row.tester.name, superX, sectionX, total: Array.from(totals.values()).reduce((a, b) => a + b, 0), superXPayout, sectionXPayout, totalPayout: Array.from(payoutsByProject.values()).reduce((a, b) => a + b, 0) });
      }
      await insertImport({ fileName: `AI assistant ${llmReportDate}`, recordCount: extraction.rows.length, matchedCount: stored, exceptionCount: exceptions.length, status: exceptions.length ? "PARTIAL" : "PROCESSED", rawData: latest });
      await addAuditLog({ action: "AI Report Imported", userId: ctx.user.id, userCommand: latest, newValue: { date: llmReportDate, stored, exceptions: exceptions.length } });
      const content = extraction.rows.length ? `Stored ${stored} tester rows for ${llmReportDate}. I separated the data by Team Leader and kept ${exceptions.length} validation note${exceptions.length === 1 ? "" : "s"}. You can download the formatted report below.` : extraction.answer || `I received: ${latest}. Include tester names with Section X and Super X values when you want me to store a report.`;
      return { content, ingestion: extraction.rows.length || extraction.payoutRequested ? { date: llmReportDate, stored, exceptions, rows: reportRows, payoutRequested: Boolean(extraction.payoutRequested) } : null };
    }),
    uploadDataset: protectedProcedure.input(z.object({ fileName: z.string().min(1).max(200), dataBase64: z.string().min(1) })).mutation(async ({ ctx, input }) => {
      if (!isDbConfigured()) throw new Error("Database is unavailable");
      if (input.dataBase64.length > 8 * 1024 * 1024) throw new Error("File is too large (max ~6 MB).");
      const sheets = parseWorkbook(Buffer.from(input.dataBase64, "base64"), input.fileName);
      const summary = summarizeDataset(sheets);
      const storable = sheets.map(sheet => ({ name: sheet.name, rows: sheet.rows.slice(0, 2000) }));
      const importId = await insertImport({ fileName: input.fileName, uploadedBy: ctx.user.id, recordCount: sheets.reduce((n, sheet) => n + sheet.rows.length, 0), matchedCount: 0, exceptionCount: 0, status: "PROCESSED", rawData: JSON.stringify(storable) });
      await addAuditLog({ action: "Dataset Uploaded", userId: ctx.user.id, newValue: { fileName: input.fileName, sheets: sheets.length } });
      return { importId, summary, sheets: sheets.length };
    }),
    askDataset: protectedProcedure.input(z.object({ importId: z.number().int().positive(), question: z.string().min(2).max(500) })).mutation(async ({ ctx, input }) => {
      if (!isDbConfigured()) throw new Error("Database is unavailable");
      const row = await getImport(input.importId);
      if (!row) throw new Error("Dataset not found.");
      if (row.uploadedBy !== ctx.user.id && ctx.user.accountRole !== "admin") throw new Error("You can only ask about datasets you uploaded.");
      const answer = answerDatasetQuestion(input.question, JSON.parse(row.rawData ?? "[]"));
      return { answer: answer ?? "I couldn't answer that from this file. Try asking for a total by name, top performers, or a project comparison." };
    }),
  }),
});

export type AppRouter = typeof appRouter;
