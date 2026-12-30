import { createHash, randomBytes, scrypt, timingSafeEqual, type ScryptOptions } from "node:crypto";
import type { CookieOptions, Request, Response } from "express";
import { and, eq, sql } from "drizzle-orm";
import {
  adminVerificationChallengesTable,
  adminVerificationSessionsTable,
  authRateLimitsTable,
  authSessionsTable,
  authTokensTable,
  db,
  storeMembersTable,
  storesTable,
  usersTable,
  type UserRole,
} from "@workspace/db";

export const SESSION_COOKIE = "gadget_session";
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const TOKEN_TTL_MS = { verify: 24 * 60 * 60 * 1000, reset: 60 * 60 * 1000 } as const;

export type User = typeof usersTable.$inferSelect;

// scrypt parameters are stored with each hash so they can be raised later.
const SCRYPT = { N: 2 ** 15, r: 8, p: 3 };
const KEY_LENGTH = 64;

function derive(password: string, salt: Buffer, options: ScryptOptions): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password.normalize("NFKC"), salt, KEY_LENGTH, { ...options, maxmem: 128 * 1024 * 1024 },
      (error, key) => (error ? reject(error) : resolve(key)));
  });
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await derive(password, salt, SCRYPT);
  return ["scrypt", SCRYPT.N, SCRYPT.r, SCRYPT.p, salt.toString("base64"), key.toString("base64")].join("$");
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [scheme, N, r, p, salt, key] = stored.split("$");
  if (scheme !== "scrypt" || !salt || !key) return false;
  const expected = Buffer.from(key, "base64");
  const actual = await derive(password, Buffer.from(salt, "base64"), { N: Number(N), r: Number(r), p: Number(p) });
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

export function hashSecret(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function cookieOptions(req: Request): CookieOptions {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production" || req.get("x-forwarded-proto")?.split(",")[0] === "https",
    sameSite: "lax",
    path: "/api",
  };
}

export async function startSession(req: Request, res: Response, userId: number): Promise<void> {
  await endSession(req, res);
  const token = randomBytes(32).toString("hex");
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS);
  await db.insert(authSessionsTable).values({ tokenHash: hashSecret(token), userId, expiresAt });
  res.cookie(SESSION_COOKIE, token, { ...cookieOptions(req), expires: expiresAt });
}

function sessionToken(req: Request): string | null {
  const token: unknown = req.cookies?.[SESSION_COOKIE];
  return typeof token === "string" && token.length === 64 ? token : null;
}

export async function endSession(req: Request, res: Response): Promise<void> {
  const token = sessionToken(req);
  if (token) await db.delete(authSessionsTable).where(eq(authSessionsTable.tokenHash, hashSecret(token)));
  res.clearCookie(SESSION_COOKIE, cookieOptions(req));
}

/** Signs a user out everywhere, including verified admin sessions. */
export async function revokeSessions(userId: number): Promise<void> {
  const id = String(userId);
  await db.delete(authSessionsTable).where(eq(authSessionsTable.userId, userId));
  await db.delete(adminVerificationSessionsTable).where(eq(adminVerificationSessionsTable.userId, id));
  await db.delete(adminVerificationChallengesTable).where(eq(adminVerificationChallengesTable.userId, id));
}

/**
 * "admin" means the email owns a store or is an active member of one. The role is
 * recalculated on use so that adding or removing staff takes effect at once.
 */
async function syncRole(user: User): Promise<User> {
  const [owned] = await db.select({ id: storesTable.id }).from(storesTable)
    .where(sql`lower(trim(${storesTable.ownerEmail})) = ${user.email}`).limit(1);
  const [member] = owned ? [] : await db.select({ id: storeMembersTable.id }).from(storeMembersTable)
    .where(and(sql`lower(trim(${storeMembersTable.email})) = ${user.email}`, eq(storeMembersTable.active, true))).limit(1);
  const role: UserRole = owned || member ? "admin" : "customer";
  if (role === user.role) return user;
  await db.update(usersTable).set({ role, updatedAt: new Date() }).where(eq(usersTable.id, user.id));
  return { ...user, role };
}

export async function getSessionUser(req: Request): Promise<User | null> {
  const token = sessionToken(req);
  if (!token) return null;
  const [row] = await db.select({ user: usersTable, expiresAt: authSessionsTable.expiresAt })
    .from(authSessionsTable)
    .innerJoin(usersTable, eq(usersTable.id, authSessionsTable.userId))
    .where(eq(authSessionsTable.tokenHash, hashSecret(token)))
    .limit(1);
  if (!row || row.expiresAt.getTime() <= Date.now() || !row.user.emailVerifiedAt) return null;
  return syncRole(row.user);
}

export async function publicUser(user: User) {
  const { id, name, email, role } = await syncRole(user);
  return { id, name, email, role };
}

/** Creates a single-use emailed token, replacing earlier ones of the same kind. */
export async function issueToken(userId: number, purpose: "verify" | "reset"): Promise<string> {
  const token = randomBytes(32).toString("hex");
  await db.delete(authTokensTable).where(and(eq(authTokensTable.userId, userId), eq(authTokensTable.purpose, purpose)));
  await db.insert(authTokensTable).values({
    tokenHash: hashSecret(token),
    userId,
    purpose,
    expiresAt: new Date(Date.now() + TOKEN_TTL_MS[purpose]),
  });
  return token;
}

/** Deleting while reading means two requests can never both use one token. */
export async function consumeToken(token: string, purpose: "verify" | "reset"): Promise<number | null> {
  const [row] = await db.delete(authTokensTable)
    .where(and(eq(authTokensTable.tokenHash, hashSecret(token)), eq(authTokensTable.purpose, purpose)))
    .returning();
  return row && row.expiresAt.getTime() > Date.now() ? row.userId : null;
}

/** Counts an attempt and reports whether it is still within the limit. */
export async function withinLimit(key: string, max: number, windowMs: number): Promise<boolean> {
  const resetAt = new Date(Date.now() + windowMs);
  const expired = sql`${authRateLimitsTable.resetAt} < now()`;
  const [row] = await db.insert(authRateLimitsTable)
    .values({ key: hashSecret(key), count: 1, resetAt })
    .onConflictDoUpdate({
      target: authRateLimitsTable.key,
      set: {
        count: sql`case when ${expired} then 1 else ${authRateLimitsTable.count} + 1 end`,
        resetAt: sql`case when ${expired} then excluded.reset_at else ${authRateLimitsTable.resetAt} end`,
      },
    })
    .returning();
  return (row?.count ?? 1) <= max;
}

export async function clearLimit(key: string): Promise<void> {
  await db.delete(authRateLimitsTable).where(eq(authRateLimitsTable.key, hashSecret(key)));
}

/** Railway's edge sets X-Real-IP and the web service passes it on. */
export function clientIp(req: Request): string {
  return req.get("x-real-ip") ?? req.socket.remoteAddress ?? "unknown";
}
