import { Router, type IRouter, type Request, type Response } from "express";
import { eq } from "drizzle-orm";
import {
  LogInBody,
  ResetPasswordBody,
  SignUpBody,
  RequestPasswordResetBody,
  ResendVerificationBody,
  VerifyEmailBody,
} from "@workspace/api-zod";
import { db, usersTable } from "@workspace/db";
import {
  clearLimit,
  clientIp,
  consumeToken,
  endSession,
  getSessionUser,
  hashPassword,
  issueToken,
  publicUser,
  revokeSessions,
  startSession,
  verifyPassword,
  withinLimit,
} from "../lib/auth.js";
import { resolveStore, senderAddress, type Store } from "../lib/storeContext.js";
import { escapeEmailHtml, isSendLibertyConfigured, sendLibertyEmail } from "../services/sendliberty.js";

const router: IRouter = Router();
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const TOO_MANY = "Too many attempts. Wait a while and try again.";

// Compared against when no account exists, so both cases take as long.
const dummyHash = hashPassword("no-such-account");

const normalizeEmail = (email: string) => email.trim().toLowerCase();

/** Links in emails come from configuration, never from request headers. */
function appUrl(): string | null {
  const configured = process.env.APP_URL?.trim().replace(/\/+$/, "");
  if (configured && /^https?:\/\/[^/]+/.test(configured)) return configured;
  return process.env.NODE_ENV === "production" ? null : "http://localhost:5173";
}

type Mailer = { store: Store; from: string; baseUrl: string };

async function mailer(req: Request, res: Response): Promise<Mailer | null> {
  const store = await resolveStore(req, res);
  if (!store) return null;
  const from = senderAddress(store);
  const baseUrl = appUrl();
  if (!isSendLibertyConfigured() || !from || !baseUrl) {
    req.log.error({ sendLiberty: isSendLibertyConfigured(), sender: Boolean(from), appUrl: Boolean(baseUrl) },
      "Account email is not configured");
    res.status(503).json({ error: "Account email is not set up yet. Please contact the store." });
    return null;
  }
  return { store, from, baseUrl };
}

/** Sent without waiting, so response times do not reveal which accounts exist. */
function send(req: Request, { store, from }: Mailer, to: string, subject: string, message: string, link?: { url: string; label: string }): void {
  const footer = "If you did not request this, you can ignore this email.";
  void sendLibertyEmail({
    fromName: store.emailFromName,
    fromEmail: from,
    to,
    subject: `${store.name}: ${subject}`,
    text: [message, link?.url, footer].filter(Boolean).join("\n\n"),
    html: `<p>${escapeEmailHtml(message)}</p>${link ? `<p><a href="${escapeEmailHtml(link.url)}">${escapeEmailHtml(link.label)}</a></p>` : ""}<p>${footer}</p>`,
  }).then((status) => {
    if (status !== "sent") req.log.error({ status }, "Account email was not sent");
  });
}

async function sendVerification(req: Request, mail: Mailer, userId: number, email: string): Promise<void> {
  const token = await issueToken(userId, "verify");
  // The token sits after "#", which browsers never send to servers or in referrers.
  send(req, mail, email, "verify your email", "Confirm your email address to finish creating your account. This link works for 24 hours.",
    { url: `${mail.baseUrl}/verify-email#token=${token}`, label: "Verify my email" });
}

async function mayEmail(req: Request, email: string): Promise<boolean> {
  return await withinLimit(`mail-ip:${clientIp(req)}`, 20, HOUR)
    && await withinLimit(`mail:${email}`, 5, HOUR);
}

router.use("/auth", (req, res, next) => {
  res.setHeader("Cache-Control", "no-store");
  // Pasted addresses often carry stray spaces, which validation would reject.
  if (typeof req.body?.email === "string") req.body.email = req.body.email.trim();
  next();
});

router.get("/auth/session", async (req, res): Promise<void> => {
  const user = await getSessionUser(req);
  res.json({ user: user ? await publicUser(user) : null });
});

router.post("/auth/signup", async (req, res): Promise<void> => {
  const body = SignUpBody.safeParse(req.body);
  if (!body.success) {
    res.status(400).json({ error: "Enter your name, a valid email and a password of 8 to 128 characters" });
    return;
  }
  const email = normalizeEmail(body.data.email);
  const mail = await mailer(req, res);
  if (!mail) return;
  if (!(await mayEmail(req, email))) {
    res.status(429).json({ error: TOO_MANY });
    return;
  }
  const passwordHash = await hashPassword(body.data.password);
  const name = body.data.name.trim();
  const [created] = await db.insert(usersTable).values({ email, name, passwordHash }).onConflictDoNothing().returning();
  if (created) {
    await sendVerification(req, mail, created.id, email);
  } else {
    const [existing] = await db.select().from(usersTable).where(eq(usersTable.email, email)).limit(1);
    if (existing && !existing.emailVerifiedAt) {
      // Nobody has proved they own this address yet: the latest signup wins.
      await db.update(usersTable).set({ name, passwordHash, updatedAt: new Date() }).where(eq(usersTable.id, existing.id));
      await sendVerification(req, mail, existing.id, email);
    } else if (existing) {
      send(req, mail, email, "you already have an account", "Someone tried to create an account with this email, but one already exists. Log in, or use the forgot password link.",
        { url: `${mail.baseUrl}/forgot-password`, label: "Reset my password" });
    }
  }
  res.status(202).json({ message: "Check your email for a link to verify your account." });
});

router.post("/auth/resend-verification", async (req, res): Promise<void> => {
  const body = ResendVerificationBody.safeParse(req.body);
  if (!body.success) {
    res.status(400).json({ error: "Enter a valid email address" });
    return;
  }
  const email = normalizeEmail(body.data.email);
  const mail = await mailer(req, res);
  if (!mail) return;
  if (!(await mayEmail(req, email))) {
    res.status(429).json({ error: TOO_MANY });
    return;
  }
  const [user] = await db.select().from(usersTable).where(eq(usersTable.email, email)).limit(1);
  if (user && !user.emailVerifiedAt) await sendVerification(req, mail, user.id, email);
  res.status(202).json({ message: "If that account still needs verifying, a new link is on its way." });
});

router.post("/auth/verify-email", async (req, res): Promise<void> => {
  const body = VerifyEmailBody.safeParse(req.body);
  const userId = body.success ? await consumeToken(body.data.token, "verify") : null;
  if (!userId) {
    res.status(400).json({ error: "This verification link is invalid or has expired" });
    return;
  }
  await db.update(usersTable).set({ emailVerifiedAt: new Date(), updatedAt: new Date() }).where(eq(usersTable.id, userId));
  res.json({ message: "Your email is verified. You can log in now." });
});

router.post("/auth/login", async (req, res): Promise<void> => {
  const body = LogInBody.safeParse(req.body);
  if (!body.success) {
    res.status(400).json({ error: "Enter your email and password" });
    return;
  }
  const email = normalizeEmail(body.data.email);
  const ip = clientIp(req);
  const pairKey = `login:${ip}:${email}`;
  if (!(await withinLimit(`login-ip:${ip}`, 50, 15 * MINUTE))
    || !(await withinLimit(pairKey, 10, 15 * MINUTE))
    || !(await withinLimit(`login-email:${email}`, 100, HOUR))) {
    res.status(429).json({ error: TOO_MANY });
    return;
  }
  const [user] = await db.select().from(usersTable).where(eq(usersTable.email, email)).limit(1);
  const matches = await verifyPassword(body.data.password, user?.passwordHash ?? await dummyHash);
  if (!user || !matches) {
    res.status(401).json({ error: "Incorrect email or password" });
    return;
  }
  if (!user.emailVerifiedAt) {
    res.status(403).json({ error: "Verify your email before logging in", code: "email_not_verified" });
    return;
  }
  await clearLimit(pairKey);
  await startSession(req, res, user.id);
  res.json({ user: await publicUser(user) });
});

router.post("/auth/logout", async (req, res): Promise<void> => {
  await endSession(req, res);
  res.status(204).end();
});

router.post("/auth/forgot-password", async (req, res): Promise<void> => {
  const body = RequestPasswordResetBody.safeParse(req.body);
  if (!body.success) {
    res.status(400).json({ error: "Enter a valid email address" });
    return;
  }
  const email = normalizeEmail(body.data.email);
  const mail = await mailer(req, res);
  if (!mail) return;
  if (!(await mayEmail(req, email))) {
    res.status(429).json({ error: TOO_MANY });
    return;
  }
  const [user] = await db.select().from(usersTable).where(eq(usersTable.email, email)).limit(1);
  if (user) {
    const token = await issueToken(user.id, "reset");
    send(req, mail, email, "reset your password", "Choose a new password for your account. This link works for 1 hour.",
      { url: `${mail.baseUrl}/reset-password#token=${token}`, label: "Reset my password" });
  }
  res.status(202).json({ message: "If an account uses that email, a reset link is on its way." });
});

router.post("/auth/reset-password", async (req, res): Promise<void> => {
  const body = ResetPasswordBody.safeParse(req.body);
  if (!body.success) {
    res.status(400).json({ error: "Choose a password of 8 to 128 characters" });
    return;
  }
  const userId = await consumeToken(body.data.token, "reset");
  if (!userId) {
    res.status(400).json({ error: "This reset link is invalid or has expired" });
    return;
  }
  const [user] = await db.select().from(usersTable).where(eq(usersTable.id, userId)).limit(1);
  await db.update(usersTable).set({
    passwordHash: await hashPassword(body.data.password),
    // Using an emailed link also proves the address.
    emailVerifiedAt: user?.emailVerifiedAt ?? new Date(),
    updatedAt: new Date(),
  }).where(eq(usersTable.id, userId));
  await revokeSessions(userId);
  res.json({ message: "Your password has been changed. Log in with the new one." });
});

export default router;
