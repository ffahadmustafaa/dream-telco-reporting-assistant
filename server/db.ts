/**
 * Firestore-backed data layer.
 *
 * Replaces the previous Drizzle/MySQL implementation while preserving the
 * exact same public API and record shapes: numeric auto-increment IDs,
 * JavaScript Date timestamps, decimal fields as numbers, and the same
 * collection/table names.
 */
import { Timestamp } from "firebase-admin/firestore";
import { randomBytes } from "crypto";
import { getFirestoreDb } from "./firebase";

// ---------------------------------------------------------------------------
// Record types (mirror the previous SQL schema, with decimals as numbers)
// ---------------------------------------------------------------------------

export type User = {
  id: number;
  openId: string;
  name: string | null;
  email: string | null;
  loginMethod: string | null;
  passwordHash: string | null;
  role: "user" | "admin";
  accountRole: "super_admin" | "hq_admin" | "manager" | "admin" | "team_leader" | "tester";
  phoneNumber: string | null;
  teamLeaderId: number | null;
  regionId: number | null;
  emailVerified: number;
  phoneVerified: number;
  isVerified: number;
  accountStatus: "active" | "pending" | "blocked";
  createdAt: Date;
  updatedAt: Date;
  lastSignedIn: Date;
};
export type InsertUser = Partial<Omit<User, "id" | "openId">> & { openId: string };

export type OtpVerification = {
  id: number;
  identifier: string;
  otpCode: string;
  expiresAt: Date;
  isUsed: number;
  createdAt: Date;
};
export type InsertOtpVerification = Partial<Omit<OtpVerification, "id">> & {
  identifier: string;
  otpCode: string;
  expiresAt: Date;
};

export type UserSession = {
  id: number;
  userId: number;
  identifier: string | null;
  role: string;
  loginAt: Date;
  lastSeenAt: Date;
  isActive: number;
};
export type InsertUserSession = Partial<Omit<UserSession, "id">> & { userId: number };

export type AuthChallenge = {
  id: number;
  userId: number;
  emailOtp: string;
  phoneOtp: string;
  expiresAt: Date;
  isCompleted: number;
  createdAt: Date;
};
export type InsertAuthChallenge = Partial<Omit<AuthChallenge, "id">> & {
  userId: number;
  emailOtp: string;
  phoneOtp: string;
  expiresAt: Date;
};

export type TeamLeader = {
  id: number;
  name: string;
  status: "ACTIVE" | "INACTIVE";
  regionId: number | null;
  dateAdded: Date;
  dateInactive: Date | null;
  notes: string | null;
};
export type InsertTeamLeader = Partial<Omit<TeamLeader, "id">> & { name: string };

export type Tester = {
  id: number;
  name: string;
  teamLeaderId: number;
  status: "ACTIVE" | "INACTIVE";
  regionId: number | null;
  dateAdded: Date;
  dateInactive: Date | null;
  notes: string | null;
};
export type InsertTester = Partial<Omit<Tester, "id">> & { name: string; teamLeaderId: number };

export type Region = {
  id: number;
  name: string;
  code: string;
  inviteCode: string;
  status: "ACTIVE" | "INACTIVE";
  createdAt: Date;
};
export type InsertRegion = Partial<Omit<Region, "id" | "createdAt">> & { name: string; code: string; inviteCode: string };

export type Project = {
  id: number;
  name: string;
  status: "ACTIVE" | "INACTIVE";
  notes: string | null;
};
export type InsertProject = Partial<Omit<Project, "id">> & { name: string };

export type Target = {
  id: number;
  testerId: number | null;
  teamLeaderId: number | null;
  projectId: number | null;
  target: number;
  effectiveDate: Date;
  endDate: Date | null;
  level: "TESTER" | "TEAM_LEADER" | "PROJECT" | "DAILY" | "WEEKLY" | "MONTHLY";
  status: "ACTIVE" | "INACTIVE";
  notes: string | null;
};
export type InsertTarget = Partial<Omit<Target, "id">> & {
  target: number;
  effectiveDate: Date;
};

export type DailyPerformance = {
  id: number;
  businessDate: Date;
  testerId: number;
  teamLeaderId: number;
  projectId: number;
  quantity: number;
  source: string | null;
  notes: string | null;
  createdAt: Date;
};
export type InsertDailyPerformance = Partial<Omit<DailyPerformance, "id">> & {
  businessDate: Date;
  testerId: number;
  teamLeaderId: number;
  projectId: number;
  quantity: number;
};

export type Payout = {
  id: number;
  payoutDate: Date;
  testerId: number | null;
  teamLeaderId: number | null;
  projectId: number | null;
  testerNameRaw: string;
  projectNameRaw: string | null;
  grossPayout: number;
  deductions: number;
  netPayout: number;
  transactionId: string | null;
  sourceFile: string | null;
  status: "MATCHED" | "UNMATCHED" | "POSSIBLE_MATCH" | "DUPLICATE" | "MISSING_AMOUNT" | "CONFLICT";
  reviewStatus: "PENDING" | "APPROVED" | "REJECTED" | "PAID";
  notes: string | null;
  createdAt: Date;
};
export type InsertPayout = Partial<Omit<Payout, "id">> & {
  payoutDate: Date;
  testerNameRaw: string;
  grossPayout: number;
  netPayout: number;
};

export type PayoutRule = {
  id: number;
  projectId: number;
  testerId: number | null;
  ratePerOtp: number | null;
  fixedAmount: number | null;
  status: "ACTIVE" | "INACTIVE";
  notes: string | null;
  createdAt: Date;
};
export type InsertPayoutRule = Partial<Omit<PayoutRule, "id">> & { projectId: number };

export type ImportRecord = {
  id: number;
  fileName: string;
  sourceKey: string | null;
  sourceUrl: string | null;
  uploadedBy: number | null;
  recordCount: number;
  matchedCount: number;
  exceptionCount: number;
  status: "PROCESSED" | "PARTIAL" | "FAILED";
  rawData: string | null;
  createdAt: Date;
};
export type InsertImportRecord = Partial<Omit<ImportRecord, "id">> & { fileName: string };

export type AuditLog = {
  id: number;
  action: string;
  userId: number | null;
  userCommand: string | null;
  oldValue: string | null;
  newValue: string | null;
  reason: string | null;
  createdAt: Date;
};
export type InsertAuditLog = Partial<Omit<AuditLog, "id">> & { action: string };

export type BitswaresolSheet = {
  id: number;
  fileName: string;
  rowCount: number;
  /** Compact rows: [withNdc, withoutNdc, country, service, tester, teamLeader, smsTotal, smsSources, smsMno]. */
  rows: string[][];
  createdAt: Date;
  updatedAt: Date;
};

/** One number's OTP counts inside a saved portal report. */
export type PortalReportNumberRow = {
  number: string;
  tester: string;
  teamLeader: string;
  total: number;
  byApp: Array<{ app: string; count: number }>;
};

/**
 * A saved "Portal Reports" report for one portal (whitenoise / max /
 * superx). `period` is "day" for the on-demand daily report and "3h"
 * for the automatic 3-hourly report. grandTotal counts every SMS,
 * including no-tester numbers; perTester excludes them (noTesterTotal
 * carries them separately). `perTesterApps` is ONLY filled for 3h
 * reports — the daily report never includes a per-tester application
 * breakdown (it has per-tester totals + overall app totals only).
 * `windowStart`/`windowEnd` are ISO timestamps of the 3-hour window
 * (3h reports only); `date` is the PKT date the window ends on.
 */
export type PortalReport = {
  id: number;
  portal: "whitenoise" | "max" | "superx";
  date: string; // YYYY-MM-DD, PKT day
  period: "day" | "3h";
  windowStart?: string;
  windowEnd?: string;
  sheetName: string;
  numbersChecked: number;
  perTester: Array<{ tester: string; teamLeader: string; total: number }>;
  perTesterApps?: Array<{ tester: string; apps: Array<{ app: string; count: number }> }>;
  perApp: Array<{ app: string; count: number }>;
  noTesterTotal: number;
  grandTotal: number;
  perNumber: PortalReportNumberRow[];
  createdAt: Date;
  updatedAt: Date;
};

/** The active numbers sheet for one portal — the latest sheet the admin
 * uploaded (or used for a daily report). The automatic 3-hourly job
 * checks this sheet's numbers. One row per portal, replaced on upload. */
export type PortalActiveSheet = {
  portal: "whitenoise" | "max" | "superx";
  sheetName: string;
  rows: Array<{ number: string; tester: string; teamLeader: string }>;
  updatedAt: Date;
};

/**
 * Progress of one automatic 3-hourly run. A full sheet check (~2600
 * numbers, ~6-7 minutes) does not fit in a single serverless
 * invocation, so the ticker processes the sheet in small chunks and
 * stores progress here; each tick resumes where the last one stopped.
 * `sheetRows` is a snapshot of the active sheet taken when the job
 * started, so a later upload cannot mix into a running job.
 * `results` are compact per-number rows:
 * [number, tester, teamLeader, total, "APP xN, APP xN"].
 */
export type PortalReportJob = {
  id: number;
  portal: "whitenoise" | "max" | "superx";
  date: string; // PKT date the window ends on
  period: "3h";
  windowStart: string; // ISO timestamp
  windowEnd: string; // ISO timestamp
  sheetName: string;
  sheetRows: Array<{ number: string; tester: string; teamLeader: string }>;
  totalNumbers: number;
  processedNumbers: number;
  status: "running" | "done" | "failed";
  error?: string;
  reportId?: number;
  results: string[][];
  createdAt: Date;
  updatedAt: Date;
};

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

const COLLECTIONS = {
  users: "users",
  otpVerifications: "otp_verifications",
  userSessions: "user_sessions",
  authChallenges: "auth_challenges",
  teamLeaders: "team_leaders",
  testers: "testers",
  regions: "regions",
  projects: "projects",
  targets: "targets",
  dailyPerformance: "daily_performance",
  payouts: "payouts",
  payoutRules: "payout_rules",
  imports: "imports",
  auditLogs: "audit_logs",
  appSettings: "app_settings",
  bitswaresolSheets: "bitswaresol_sheets",
  portalReports: "portal_reports",
  portalActiveSheets: "portal_active_sheets",
  portalReportJobs: "portal_report_jobs",
} as const;

type CollectionKey = keyof typeof COLLECTIONS;

function requireDb() {
  const db = getFirestoreDb();
  if (!db) throw new Error("Database is unavailable");
  return db;
}

/** True when Firebase credentials are configured. */
export function isDbConfigured(): boolean {
  return getFirestoreDb() !== null;
}

/** Allocate the next numeric ID for a collection using a Firestore transaction. */
async function nextId(collection: CollectionKey): Promise<number> {
  const db = requireDb();
  const counterRef = db.collection("_counters").doc(COLLECTIONS[collection]);
  const id = await db.runTransaction(async (tx) => {
    const snap = await tx.get(counterRef);
    const current = snap.exists ? Number(snap.data()?.next ?? 1) : 1;
    tx.set(counterRef, { next: current + 1 }, { merge: true });
    return current;
  });
  return id;
}

/** Convert Firestore Timestamps to JS Dates recursively on read. */
function fromDoc<T>(doc: { id: string; data: () => unknown }): T {
  return convertTimestamps<T>(doc.data() as Record<string, unknown>);
}

function convertTimestamps<T>(value: unknown): T {
  if (value instanceof Timestamp) return value.toDate() as unknown as T;
  if (value instanceof Date) return value as unknown as T;
  if (Array.isArray(value)) return value.map((v) => convertTimestamps(v)) as unknown as T;
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = convertTimestamps(v);
    }
    return out as T;
  }
  return value as T;
}

/** Convert Dates to Timestamps and drop undefined fields on write. */
function toFirestoreData(value: unknown): unknown {
  if (value === undefined) return undefined;
  if (value instanceof Date) return Timestamp.fromDate(value);
  if (Array.isArray(value)) return value.map((v) => toFirestoreData(v));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v === undefined) continue;
      out[k] = toFirestoreData(v);
    }
    return out;
  }
  return value;
}

async function getById<T>(collection: CollectionKey, id: number): Promise<T | undefined> {
  const db = getFirestoreDb();
  if (!db) return undefined;
  const snap = await db.collection(COLLECTIONS[collection]).doc(String(id)).get();
  if (!snap.exists) return undefined;
  return fromDoc<T>(snap as never);
}

async function listAll<T>(collection: CollectionKey): Promise<T[]> {
  const db = getFirestoreDb();
  if (!db) return [];
  const snap = await db.collection(COLLECTIONS[collection]).get();
  return snap.docs.map((d) => fromDoc<T>(d as never));
}

async function insertOne<T extends { id: number }>(
  collection: CollectionKey,
  values: Record<string, unknown>
): Promise<number> {
  const db = requireDb();
  const id = await nextId(collection);
  const ref = db.collection(COLLECTIONS[collection]).doc(String(id));
  await ref.set(toFirestoreData({ ...values, id }) as Record<string, unknown>);
  return id;
}

async function updateOne(collection: CollectionKey, id: number, patch: Record<string, unknown>): Promise<void> {
  const db = requireDb();
  const ref = db.collection(COLLECTIONS[collection]).doc(String(id));
  await ref.update(toFirestoreData(patch) as Record<string, unknown>);
}

async function deleteOne(collection: CollectionKey, id: number): Promise<void> {
  const db = requireDb();
  await db.collection(COLLECTIONS[collection]).doc(String(id)).delete();
}

async function deleteWhere<T>(collection: CollectionKey, predicate: (row: T) => boolean): Promise<void> {
  const db = requireDb();
  const rows = await listAll<T>(collection);
  const matches = rows.filter(predicate);
  if (matches.length === 0) return;
  const batch = db.batch();
  for (const row of matches) {
    batch.delete(db.collection(COLLECTIONS[collection]).doc(String((row as { id: number }).id)));
  }
  await batch.commit();
}

// ---------------------------------------------------------------------------
// Users
// ---------------------------------------------------------------------------

export async function listUsers(): Promise<User[]> {
  const rows = await listAll<User>("users");
  return rows.sort((a, b) => b.id - a.id);
}

export async function getUser(id: number): Promise<User | undefined> {
  return getById<User>("users", id);
}

export async function getUserByOpenId(openId: string): Promise<User | undefined> {
  const db = getFirestoreDb();
  if (!db) return undefined;
  const snap = await db.collection(COLLECTIONS.users).where("openId", "==", openId).limit(1).get();
  if (snap.empty) return undefined;
  return fromDoc<User>(snap.docs[0] as never);
}

/** Targeted lookup by email (1 read) instead of scanning all users. */
export async function getUserByEmail(email: string): Promise<User | undefined> {
  const db = getFirestoreDb();
  if (!db) return undefined;
  const snap = await db.collection(COLLECTIONS.users).where("email", "==", email.trim().toLowerCase()).limit(1).get();
  if (snap.empty) return undefined;
  return fromDoc<User>(snap.docs[0] as never);
}

/** Targeted lookup by phone number (1 read) instead of scanning all users. */
export async function getUserByPhone(phoneNumber: string): Promise<User | undefined> {
  const db = getFirestoreDb();
  if (!db) return undefined;
  const snap = await db.collection(COLLECTIONS.users).where("phoneNumber", "==", phoneNumber.trim()).limit(1).get();
  if (snap.empty) return undefined;
  return fromDoc<User>(snap.docs[0] as never);
}

/** Accept the phone formats people actually type: +923…, 923… or 03….
 * Stored numbers are always +923…, so an unprefixed login never matched. */
function normalizePhoneIdentifier(value: string): string {
  const digits = value.replace(/[\s-]/g, "");
  if (/^923\d{9}$/.test(digits)) return `+${digits}`;
  if (/^03\d{9}$/.test(digits)) return `+92${digits.slice(1)}`;
  return value.trim();
}

/** Find a user by email or phone identifier with targeted queries (2 reads max). */
export async function getUserByIdentifier(identifier: string): Promise<User | undefined> {
  const id = identifier.trim().toLowerCase();
  // Try email first (most common), then phone
  const byEmail = await getUserByEmail(id);
  if (byEmail) return byEmail;
  return getUserByPhone(normalizePhoneIdentifier(identifier.trim()));
}

export async function insertUser(values: InsertUser): Promise<number> {
  return insertOne<User>("users", values as Record<string, unknown>);
}

export async function updateUser(id: number, patch: Partial<User>): Promise<void> {
  return updateOne("users", id, patch as Record<string, unknown>);
}

export async function deleteUser(id: number): Promise<void> {
  return deleteOne("users", id);
}

/** Permanently remove a member's own account: sessions + user record. Roster and performance history stay (company data). */
export async function deleteMyAccount(id: number): Promise<void> {
  const db = requireDb();
  const sessions = await db.collection(COLLECTIONS.userSessions).where("userId", "==", id).get();
  const batch = db.batch();
  sessions.docs.forEach(doc => batch.delete(doc.ref));
  batch.delete(db.collection(COLLECTIONS.users).doc(String(id)));
  await batch.commit();
}

/** Insert or update a user keyed by openId (mirrors the previous upsert). */
export async function upsertUser(user: InsertUser): Promise<void> {
  const db = getFirestoreDb();
  if (!db) throw new Error("Database is unavailable");
  const now = new Date();
  const existing = await getUserByOpenId(user.openId);
  const clean = toFirestoreData({
    ...user,
    updatedAt: user.updatedAt ?? now,
    createdAt: existing?.createdAt ?? user.createdAt ?? now,
    lastSignedIn: user.lastSignedIn ?? now,
  }) as Record<string, unknown>;
  if (existing) {
    await db.collection(COLLECTIONS.users).doc(String(existing.id)).set(clean, { merge: true });
  } else {
    const id = await nextId("users");
    await db.collection(COLLECTIONS.users).doc(String(id)).set({ ...clean, id });
  }
}

// ---------------------------------------------------------------------------
// User sessions
// ---------------------------------------------------------------------------

export async function listUserSessions(): Promise<UserSession[]> {
  return listAll<UserSession>("userSessions");
}

/** Find the session row for one user without scanning the whole collection. */
export async function getUserSessionByUserId(userId: number): Promise<UserSession | undefined> {
  const db = getFirestoreDb();
  if (!db) throw new Error("Database is unavailable");
  const snap = await db.collection(COLLECTIONS.userSessions).where("userId", "==", userId).limit(1).get();
  if (snap.empty) return undefined;
  return fromDoc<UserSession>(snap.docs[0] as never);
}

export async function insertUserSession(values: InsertUserSession): Promise<number> {
  return insertOne<UserSession>("userSessions", values as Record<string, unknown>);
}

export async function updateUserSessionByUserId(userId: number, patch: Partial<UserSession>): Promise<void> {
  const db = getFirestoreDb();
  if (!db) throw new Error("Database is unavailable");
  const snap = await db.collection(COLLECTIONS.userSessions).where("userId", "==", userId).limit(1).get();
  if (snap.empty) return;
  await snap.docs[0].ref.update(toFirestoreData(patch) as Record<string, unknown>);
}

// ---------------------------------------------------------------------------
// OTP verifications
// ---------------------------------------------------------------------------

/** All OTP records, newest first. */
export async function listOtpVerifications(): Promise<OtpVerification[]> {
  const rows = await listAll<OtpVerification>("otpVerifications");
  return rows.sort((a, b) => b.id - a.id);
}

export async function insertOtpVerification(values: InsertOtpVerification): Promise<number> {
  return insertOne<OtpVerification>("otpVerifications", values as Record<string, unknown>);
}

export async function updateOtpVerification(id: number, patch: Partial<OtpVerification>): Promise<void> {
  return updateOne("otpVerifications", id, patch as Record<string, unknown>);
}

// ---------------------------------------------------------------------------
// Auth challenges
// ---------------------------------------------------------------------------

/** All challenges, newest first. */
export async function listAuthChallenges(): Promise<AuthChallenge[]> {
  const rows = await listAll<AuthChallenge>("authChallenges");
  return rows.sort((a, b) => b.id - a.id);
}

export async function insertAuthChallenge(values: InsertAuthChallenge): Promise<number> {
  return insertOne<AuthChallenge>("authChallenges", values as Record<string, unknown>);
}

export async function updateAuthChallenge(id: number, patch: Partial<AuthChallenge>): Promise<void> {
  return updateOne("authChallenges", id, patch as Record<string, unknown>);
}

// ---------------------------------------------------------------------------
// Team leaders
// ---------------------------------------------------------------------------

/** All team leaders, ordered by name. */
export async function listTeamLeaders(): Promise<TeamLeader[]> {
  const rows = await listAll<TeamLeader>("teamLeaders");
  return rows.sort((a, b) => a.name.localeCompare(b.name));
}

export async function getTeamLeader(id: number): Promise<TeamLeader | undefined> {
  return getById<TeamLeader>("teamLeaders", id);
}

export async function insertTeamLeader(values: InsertTeamLeader): Promise<number> {
  return insertOne<TeamLeader>("teamLeaders", values as Record<string, unknown>);
}

export async function updateTeamLeader(id: number, patch: Partial<TeamLeader>): Promise<void> {
  return updateOne("teamLeaders", id, patch as Record<string, unknown>);
}

export async function deleteTeamLeader(id: number): Promise<void> {
  return deleteOne("teamLeaders", id);
}

// ---------------------------------------------------------------------------
// Regions
// ---------------------------------------------------------------------------

/** Generate an unguessable region invite code, e.g. CTRL-A-7X2K9P. */
export function generateInviteCode(regionCode: string): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const bytes = randomBytes(6);
  let suffix = "";
  for (let i = 0; i < 6; i++) suffix += alphabet[bytes[i]! % alphabet.length];
  return `CTRL-${regionCode.toUpperCase()}-${suffix}`;
}

/** All regions, ordered by code. */
export async function listRegions(): Promise<Region[]> {
  const rows = await listAll<Region>("regions");
  return rows.sort((a, b) => a.code.localeCompare(b.code));
}

export async function getRegion(id: number): Promise<Region | undefined> {
  return getById<Region>("regions", id);
}

export async function getRegionByInviteCode(inviteCode: string): Promise<Region | undefined> {
  const code = inviteCode.trim().toUpperCase();
  const rows = await listAll<Region>("regions");
  return rows.find(r => r.inviteCode.toUpperCase() === code && r.status === "ACTIVE");
}

export async function insertRegion(values: InsertRegion): Promise<number> {
  return insertOne<Region>("regions", { status: "ACTIVE", ...values } as Record<string, unknown>);
}

export async function updateRegion(id: number, patch: Partial<Region>): Promise<void> {
  return updateOne("regions", id, patch as Record<string, unknown>);
}

/** Find a team leader by name, or create + reactivate it when missing. */
export async function upsertTeamLeader(name: string): Promise<TeamLeader> {
  const rows = await listTeamLeaders();
  const existing = rows.find((l) => l.name.toLowerCase() === name.toLowerCase());
  if (existing) {
    if (existing.status !== "ACTIVE") await updateTeamLeader(existing.id, { status: "ACTIVE" });
    return { ...existing, status: "ACTIVE" as const };
  }
  const id = await insertTeamLeader({ name, status: "ACTIVE", dateAdded: new Date(), dateInactive: null, notes: null });
  return (await getTeamLeader(id))!;
}

/** Find a tester by name, or create + reactivate it when missing. */
export async function upsertTesterByName(name: string, teamLeaderId: number): Promise<Tester> {
  const rows = await listTesters();
  // Same names on different teams are different people: match by name AND team.
  const existing = rows.find((t) => t.name.toLowerCase() === name.toLowerCase() && t.teamLeaderId === teamLeaderId);
  if (existing) {
    await updateTester(existing.id, { status: "ACTIVE" });
    return { ...existing, status: "ACTIVE" as const };
  }
  const id = await insertTester({ name, teamLeaderId, status: "ACTIVE", dateAdded: new Date(), dateInactive: null, notes: null });
  return (await getTester(id))!;
}

// ---------------------------------------------------------------------------
// Testers
// ---------------------------------------------------------------------------

/** All testers, ordered by name. */
export async function listTesters(): Promise<Tester[]> {
  const rows = await listAll<Tester>("testers");
  return rows.sort((a, b) => a.name.localeCompare(b.name));
}

export async function getTester(id: number): Promise<Tester | undefined> {
  return getById<Tester>("testers", id);
}

export async function insertTester(values: InsertTester): Promise<number> {
  return insertOne<Tester>("testers", values as Record<string, unknown>);
}

export async function updateTester(id: number, patch: Partial<Tester>): Promise<void> {
  return updateOne("testers", id, patch as Record<string, unknown>);
}

export async function deleteTester(id: number): Promise<void> {
  return deleteOne("testers", id);
}

export async function deleteTestersByLeader(leaderId: number): Promise<void> {
  return deleteWhere<Tester>("testers", (t) => t.teamLeaderId === leaderId);
}

// ---------------------------------------------------------------------------
// Projects
// ---------------------------------------------------------------------------

/** All projects, ordered by id. */
export async function listProjects(): Promise<Project[]> {
  const rows = await listAll<Project>("projects");
  return rows.sort((a, b) => a.id - b.id);
}

/** Active projects only, ordered by id. */
export async function listActiveProjects(): Promise<Project[]> {
  const rows = await listProjects();
  return rows.filter((p) => p.status === "ACTIVE");
}

export async function insertProject(values: InsertProject): Promise<number> {
  return insertOne<Project>("projects", values as Record<string, unknown>);
}

export async function updateProject(id: number, patch: Partial<Project>): Promise<void> {
  return updateOne("projects", id, patch as Record<string, unknown>);
}

export async function deleteProject(id: number): Promise<void> {
  return deleteOne("projects", id);
}

/** Insert a project by name, reactivating it when it already exists. */
export async function upsertProjectByName(name: string, notes?: string): Promise<Project> {
  const db = getFirestoreDb();
  if (!db) throw new Error("Database is unavailable");
  const snap = await db.collection(COLLECTIONS.projects).where("name", "==", name).limit(1).get();
  if (!snap.empty) {
    const row = fromDoc<Project>(snap.docs[0] as never);
    const patch: Partial<Project> = { status: "ACTIVE" };
    if (notes !== undefined) patch.notes = notes;
    await snap.docs[0].ref.update(toFirestoreData(patch) as Record<string, unknown>);
    return { ...row, ...patch };
  }
  const now = new Date();
  const id = await nextId("projects");
  const record: Project = { id, name, status: "ACTIVE", notes: notes ?? null };
  await db.collection(COLLECTIONS.projects).doc(String(id)).set(toFirestoreData(record) as Record<string, unknown>);
  return record;
}

// ---------------------------------------------------------------------------
// Targets
// ---------------------------------------------------------------------------

export async function listTargets(): Promise<Target[]> {
  return listAll<Target>("targets");
}

export async function listActiveTargets(): Promise<Target[]> {
  const rows = await listTargets();
  return rows.filter((t) => t.status === "ACTIVE");
}

export async function insertTarget(values: InsertTarget): Promise<number> {
  return insertOne<Target>("targets", values as Record<string, unknown>);
}

export async function deleteTargetsByTester(testerId: number): Promise<void> {
  return deleteWhere<Target>("targets", (t) => t.testerId === testerId);
}

/** Get a single target by id. */
export async function getTarget(id: number): Promise<Target | undefined> {
  return getById<Target>("targets", id);
}

/** Update a target record. */
export async function updateTarget(id: number, patch: Partial<Target>): Promise<void> {
  return updateOne("targets", id, patch as Record<string, unknown>);
}

/** Delete a target record. */
export async function deleteTarget(id: number): Promise<void> {
  return deleteOne("targets", id);
}

export async function deleteTargetsByLeader(leaderId: number): Promise<void> {
  return deleteWhere<Target>("targets", (t) => t.teamLeaderId === leaderId);
}

// ---------------------------------------------------------------------------
// Daily performance
// ---------------------------------------------------------------------------

/** Performance rows for one business day (midnight-to-midnight in local time). */
export async function listPerformanceByDate(date: Date): Promise<DailyPerformance[]> {
  const db = getFirestoreDb();
  if (!db) return [];
  const start = new Date(date);
  start.setHours(0, 0, 0, 0);
  const end = new Date(start);
  end.setDate(end.getDate() + 1);
  const snap = await db
    .collection(COLLECTIONS.dailyPerformance)
    .where("businessDate", ">=", Timestamp.fromDate(start))
    .where("businessDate", "<", Timestamp.fromDate(end))
    .get();
  return snap.docs.map((d) => fromDoc<DailyPerformance>(d as never));
}

/** Performance rows touching a project (newest first), used to guard project deletion. */
export async function listPerformanceByProject(projectId: number, limit = 1): Promise<DailyPerformance[]> {
  const db = getFirestoreDb();
  if (!db) return [];
  const snap = await db
    .collection(COLLECTIONS.dailyPerformance)
    .where("projectId", "==", projectId)
    .orderBy("businessDate", "desc")
    .limit(limit)
    .get();
  return snap.docs.map((d) => fromDoc<DailyPerformance>(d as never));
}

export async function findPerformance(
  date: Date,
  testerId: number,
  projectId: number
): Promise<DailyPerformance | undefined> {
  const rows = await listPerformanceByDate(date);
  const start = new Date(date);
  start.setHours(0, 0, 0, 0);
  const end = new Date(start);
  end.setDate(end.getDate() + 1);
  return rows.find(
    (p) =>
      p.testerId === testerId &&
      p.projectId === projectId &&
      p.businessDate >= start &&
      p.businessDate < end
  );
}

export async function insertPerformance(values: InsertDailyPerformance): Promise<number> {
  return insertOne<DailyPerformance>("dailyPerformance", values as Record<string, unknown>);
}

export async function updatePerformance(id: number, patch: Partial<DailyPerformance>): Promise<void> {
  return updateOne("dailyPerformance", id, patch as Record<string, unknown>);
}

export async function deletePerformanceByTester(testerId: number): Promise<void> {
  return deleteWhere<DailyPerformance>("dailyPerformance", (p) => p.testerId === testerId);
}

/** Recent performance rows for a tester, newest first. */
export async function listPerformanceByTester(testerId: number, limit = 200): Promise<DailyPerformance[]> {
  const db = getFirestoreDb();
  if (!db) return [];
  const snap = await db
    .collection(COLLECTIONS.dailyPerformance)
    .where("testerId", "==", testerId)
    .orderBy("businessDate", "desc")
    .limit(limit)
    .get();
  return snap.docs.map((d) => fromDoc<DailyPerformance>(d as never));
}

// ---------------------------------------------------------------------------
// Payouts
// ---------------------------------------------------------------------------

/** All payouts, newest first. */
export async function listPayouts(limit = 300): Promise<Payout[]> {
  const db = getFirestoreDb();
  if (!db) return [];
  const snap = await db.collection(COLLECTIONS.payouts).orderBy("createdAt", "desc").limit(limit).get();
  return snap.docs.map((d) => fromDoc<Payout>(d as never));
}

export async function getPayout(id: number): Promise<Payout | undefined> {
  return getById<Payout>("payouts", id);
}

export async function insertPayout(values: InsertPayout): Promise<number> {
  return insertOne<Payout>("payouts", values as Record<string, unknown>);
}

export async function updatePayout(id: number, patch: Partial<Payout>): Promise<void> {
  return updateOne("payouts", id, patch as Record<string, unknown>);
}

export async function deletePayout(id: number): Promise<void> {
  return deleteOne("payouts", id);
}

export async function deletePayoutsByTester(testerId: number): Promise<void> {
  return deleteWhere<Payout>("payouts", (p) => p.testerId === testerId);
}

export async function deletePayoutsByLeader(leaderId: number): Promise<void> {
  return deleteWhere<Payout>("payouts", (p) => p.teamLeaderId === leaderId);
}

// ---------------------------------------------------------------------------
// Payout rules
// ---------------------------------------------------------------------------

export async function listPayoutRules(): Promise<PayoutRule[]> {
  return listAll<PayoutRule>("payoutRules");
}

export async function listActivePayoutRules(): Promise<PayoutRule[]> {
  const rows = await listPayoutRules();
  return rows.filter((r) => r.status === "ACTIVE");
}

export async function insertPayoutRule(values: InsertPayoutRule): Promise<number> {
  return insertOne<PayoutRule>("payoutRules", values as Record<string, unknown>);
}

export async function updatePayoutRule(id: number, patch: Partial<PayoutRule>): Promise<void> {
  return updateOne("payoutRules", id, patch as Record<string, unknown>);
}

// ---------------------------------------------------------------------------
// Imports
// ---------------------------------------------------------------------------

/** Imports, newest first. */
export async function listImports(limit = 20): Promise<ImportRecord[]> {
  const db = getFirestoreDb();
  if (!db) return [];
  const snap = await db.collection(COLLECTIONS.imports).orderBy("createdAt", "desc").limit(limit).get();
  return snap.docs.map((d) => fromDoc<ImportRecord>(d as never));
}

export async function getImport(id: number): Promise<ImportRecord | undefined> {
  return getById<ImportRecord>("imports", id);
}

export async function insertImport(values: InsertImportRecord): Promise<number> {
  return insertOne<ImportRecord>("imports", values as Record<string, unknown>);
}

// ---------------------------------------------------------------------------
// Audit logs
// ---------------------------------------------------------------------------

/** Tolerant audit-log writer used across routers. Accepts partial entries. */
export async function addAuditLog(opts: {
  action: string;
  userId?: number | null;
  userCommand?: string | null;
  oldValue?: unknown;
  newValue?: unknown;
  reason?: string | null;
}): Promise<void> {
  try {
    await insertOne("auditLogs", {
      action: opts.action,
      userId: opts.userId ?? null,
      userCommand: opts.userCommand ?? null,
      oldValue: opts.oldValue === undefined ? null : (opts.oldValue as Record<string, unknown>),
      newValue: opts.newValue === undefined ? null : (opts.newValue as Record<string, unknown>),
      reason: opts.reason ?? null,
      createdAt: new Date(),
    } as Record<string, unknown>);
  } catch {
    // Audit logging must never break the main flow.
  }
}

/** Audit logs, newest first (max 100). */
export async function listAuditLogs(limit = 100): Promise<AuditLog[]> {
  const db = getFirestoreDb();
  if (!db) return [];
  const snap = await db.collection(COLLECTIONS.auditLogs).orderBy("createdAt", "desc").limit(limit).get();
  return snap.docs.map((d) => fromDoc<AuditLog>(d as never));
}

// ---------------------------------------------------------------------------
// Workspace helpers
// ---------------------------------------------------------------------------

export interface WorkspaceData {
  leaders: TeamLeader[];
  testers: Tester[];
  projects: Project[];
  performance: DailyPerformance[];
  targets: Target[];
  payouts: Payout[];
  imports: ImportRecord[];
}

/**
 * Seed canonical projects and the default payout rule on first use.
 * Safe to call repeatedly; existing rows are left untouched.
 */
export async function ensureWorkspaceInitialized(_userId?: number): Promise<void> {
  const db = getFirestoreDb();
  if (!db) return;
  const projects = await listProjects();
  if (projects.length === 0) {
    for (const name of ["Section X", "Super X"]) {
      await upsertProjectByName(name);
    }
  }
  const rules = await listPayoutRules();
  if (rules.length === 0) {
    const sectionX = (await listProjects()).find((p) => p.name === "Section X");
    await insertPayoutRule({
      projectId: sectionX?.id ?? 1,
      testerId: null,
      ratePerOtp: 100,
      fixedAmount: null,
      status: "ACTIVE",
      notes: "Standard OTP rate",
      createdAt: new Date(),
    });
  }
}

export async function getWorkspaceData(date: Date): Promise<WorkspaceData> {
  const db = getFirestoreDb();
  if (!db) {
    return { leaders: [], testers: [], projects: [], performance: [], targets: [], payouts: [], imports: [] };
  }
  const [leaders, testers, projects, performance, targets, payouts, imports] = await Promise.all([
    listTeamLeaders(),
    listTesters(),
    listProjects(),
    listPerformanceByDate(date),
    listActiveTargets(),
    listPayouts(),
    listImports(),
  ]);
  return { leaders, testers, projects, performance, targets, payouts, imports };
}

// ---------------------------------------------------------------------------
// App settings (automation: report schedule + email delivery)
// ---------------------------------------------------------------------------

export interface AppSettings {
  id: number;
  /** "HH:MM" in the configured timezone, e.g. "22:30". */
  reportTime: string;
  /** IANA timezone, e.g. "Asia/Karachi". */
  timezone: string;
  /** Recipient override for the daily report email. */
  adminEmail: string | null;
  smtpHost: string | null;
  smtpPort: number;
  /** Stored as 0/1 in Firestore. */
  smtpSecure: number;
  smtpUser: string | null;
  /** Stored server-side only; never returned to clients. */
  smtpPass: string | null;
  smtpFrom: string | null;
  /** ISO timestamp of the last scheduled auto-report send. */
  lastAutoReport: string | null;
  /** 1 = the 10:30 PM auto-report cron sends emails; 0 = paused. */
  autoReportEnabled: number;
  /** 1 = new registrations need an email OTP code; 0 = accounts are created
   * active without verification, and forgot-password email is paused too.
   * Turned off while SMTP is broken so members can still sign up. */
  emailVerificationEnabled: number;
  updatedAt: Date;
}

const DEFAULT_APP_SETTINGS = {
  reportTime: "22:30",
  timezone: "Asia/Karachi",
  adminEmail: "ffahadmustafaa@gmail.com",
  smtpHost: null as string | null,
  smtpPort: 587,
  smtpSecure: 0,
  smtpUser: null as string | null,
  smtpPass: null as string | null,
  smtpFrom: null as string | null,
  lastAutoReport: null as string | null,
  autoReportEnabled: 1,
  emailVerificationEnabled: 0,
};

/** Singleton settings document (id "1"), created lazily with defaults. */
export async function getAppSettings(): Promise<AppSettings> {
  const db = getFirestoreDb();
  if (!db) return { id: 1, ...DEFAULT_APP_SETTINGS, updatedAt: new Date() };
  const ref = db.collection(COLLECTIONS.appSettings).doc("1");
  const snap = await ref.get();
  if (!snap.exists) {
    const record = { id: 1, ...DEFAULT_APP_SETTINGS, updatedAt: new Date() };
    await ref.set(toFirestoreData(record) as Record<string, unknown>);
    return record;
  }
  const row = fromDoc<AppSettings>(snap as never);
  return { ...DEFAULT_APP_SETTINGS, ...row, id: 1, updatedAt: row.updatedAt ?? new Date() };
}

export async function updateAppSettings(patch: Partial<Omit<AppSettings, "id">>): Promise<AppSettings> {
  const db = getFirestoreDb();
  if (!db) throw new Error("Database is unavailable");
  const ref = db.collection(COLLECTIONS.appSettings).doc("1");
  const clean: Record<string, unknown> = { ...patch, id: 1, updatedAt: new Date() };
  delete clean.smtpPass; // password is handled explicitly below
  if (patch.smtpPass !== undefined) clean.smtpPass = patch.smtpPass;
  await ref.set(toFirestoreData(clean) as Record<string, unknown>, { merge: true });
  return getAppSettings();
}

// ---------------------------------------------------------------------------
// Bitswaresol separated sheets (SMS Gateway history)
// ---------------------------------------------------------------------------

export async function listBitswaresolSheets(): Promise<BitswaresolSheet[]> {
  const rows = await listAll<BitswaresolSheet>("bitswaresolSheets");
  return rows.sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime());
}

export async function getBitswaresolSheet(id: number): Promise<BitswaresolSheet | undefined> {
  return getById<BitswaresolSheet>("bitswaresolSheets", id);
}

/** Save a separated sheet, updating the entry with the same file name if one exists. */
export async function saveBitswaresolSheet(fileName: string, rows: string[][]): Promise<BitswaresolSheet> {
  const existing = (await listBitswaresolSheets()).find((s) => s.fileName === fileName);
  const now = new Date();
  if (existing) {
    await updateOne("bitswaresolSheets", existing.id, { rows, rowCount: rows.length, updatedAt: now });
    return { ...existing, rows, rowCount: rows.length, updatedAt: now };
  }
  const id = await insertOne("bitswaresolSheets", { fileName, rows, rowCount: rows.length, createdAt: now, updatedAt: now });
  return { id, fileName, rows, rowCount: rows.length, createdAt: now, updatedAt: now };
}

export async function deleteBitswaresolSheet(id: number): Promise<void> {
  await deleteOne("bitswaresolSheets", id);
}

// ---------------------------------------------------------------------------
// Portal Reports (one saved daily report per portal + date)
// ---------------------------------------------------------------------------

export async function listPortalReports(portal?: PortalReport["portal"]): Promise<PortalReport[]> {
  const rows = await listAll<PortalReport>("portalReports");
  const filtered = portal ? rows.filter((r) => r.portal === portal) : rows;
  return filtered.sort((a, b) => {
    if (a.date !== b.date) return a.date < b.date ? 1 : -1;
    const aw = a.windowStart ?? "";
    const bw = b.windowStart ?? "";
    if (aw !== bw) return aw < bw ? 1 : -1;
    return b.id - a.id;
  });
}

export async function getPortalReport(id: number): Promise<PortalReport | undefined> {
  return getById<PortalReport>("portalReports", id);
}

/**
 * Save a portal report. RE-CHECK RULE (never silently overwrite history):
 * a report is unique per (portal, date, period) for daily reports, and
 * per (portal, date, period, windowStart) for 3h reports — several 3h
 * windows happen on the same day, so the window is part of the key.
 * Re-checking the same day (or re-running the same window) REPLACES
 * only that report — the same record is updated in place (same id, new
 * updatedAt) — past days/windows are never touched.
 */
export async function savePortalReport(
  report: Omit<PortalReport, "id" | "createdAt" | "updatedAt">,
): Promise<PortalReport> {
  const existing = (await listPortalReports(report.portal)).find(
    (r) =>
      r.date === report.date &&
      r.period === report.period &&
      (report.period !== "3h" || r.windowStart === report.windowStart),
  );
  const now = new Date();
  if (existing) {
    await updateOne("portalReports", existing.id, { ...report, updatedAt: now });
    return { ...existing, ...report, updatedAt: now };
  }
  const id = await insertOne("portalReports", { ...report, createdAt: now, updatedAt: now });
  return { id, ...report, createdAt: now, updatedAt: now };
}

export async function deletePortalReport(id: number): Promise<void> {
  await deleteOne("portalReports", id);
}

// ---------------------------------------------------------------------------
// Portal active sheets (latest uploaded sheet per portal — the 3-hourly
// job checks this sheet) and 3-hourly job progress
// ---------------------------------------------------------------------------

export async function getPortalActiveSheet(portal: PortalReport["portal"]): Promise<PortalActiveSheet | undefined> {
  const db = getFirestoreDb();
  if (!db) return undefined;
  const snap = await db.collection(COLLECTIONS.portalActiveSheets).doc(portal).get();
  if (!snap.exists) return undefined;
  return fromDoc<PortalActiveSheet>(snap as never);
}

export async function listPortalActiveSheets(): Promise<PortalActiveSheet[]> {
  return listAll<PortalActiveSheet>("portalActiveSheets");
}

/** Remove the active sheet for a portal (restores the "no sheet" state). */
export async function deletePortalActiveSheet(portal: PortalReport["portal"]): Promise<void> {
  const db = getFirestoreDb();
  if (!db) return;
  await db.collection(COLLECTIONS.portalActiveSheets).doc(portal).delete();
}

/** Set (replace) the active sheet for a portal — the latest upload wins. */
export async function savePortalActiveSheet(
  portal: PortalReport["portal"],
  sheetName: string,
  rows: Array<{ number: string; tester: string; teamLeader: string }>,
): Promise<PortalActiveSheet> {
  const db = requireDb();
  const now = new Date();
  const clean = rows.map((r) => ({
    number: String(r.number ?? "").replace(/\D/g, ""),
    tester: String(r.tester ?? "").trim(),
    teamLeader: String(r.teamLeader ?? "").trim(),
  }));
  await db
    .collection(COLLECTIONS.portalActiveSheets)
    .doc(portal)
    .set(toFirestoreData({ portal, sheetName, rows: clean, updatedAt: now }) as Record<string, unknown>);
  return { portal, sheetName, rows: clean, updatedAt: now };
}

export async function listPortalReportJobs(portal?: PortalReport["portal"]): Promise<PortalReportJob[]> {
  const rows = await listAll<PortalReportJob>("portalReportJobs");
  const filtered = portal ? rows.filter((j) => j.portal === portal) : rows;
  return filtered.sort((a, b) => b.id - a.id);
}

export async function getPortalReportJob(id: number): Promise<PortalReportJob | undefined> {
  return getById<PortalReportJob>("portalReportJobs", id);
}

export async function insertPortalReportJob(
  job: Omit<PortalReportJob, "id" | "createdAt" | "updatedAt">,
): Promise<PortalReportJob> {
  const now = new Date();
  const id = await insertOne("portalReportJobs", { ...job, createdAt: now, updatedAt: now });
  return { id, ...job, createdAt: now, updatedAt: now };
}

export async function updatePortalReportJob(id: number, patch: Partial<PortalReportJob>): Promise<void> {
  await updateOne("portalReportJobs", id, { ...patch, updatedAt: new Date() });
}

export async function deletePortalReportJob(id: number): Promise<void> {
  await deleteOne("portalReportJobs", id);
}

/** Performance rows within [from, to) — used for assistant date-range questions. */
export async function listPerformanceByDateRange(from: Date, to: Date): Promise<DailyPerformance[]> {
  const db = getFirestoreDb();
  if (!db) return [];
  const start = new Date(from);
  start.setHours(0, 0, 0, 0);
  const end = new Date(to);
  end.setHours(0, 0, 0, 0);
  const snap = await db
    .collection(COLLECTIONS.dailyPerformance)
    .where("businessDate", ">=", Timestamp.fromDate(start))
    .where("businessDate", "<", Timestamp.fromDate(end))
    .get();
  return snap.docs.map((d) => fromDoc<DailyPerformance>(d as never));
}
