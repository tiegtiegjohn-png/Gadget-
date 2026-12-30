import type { Request, Response } from "express";
import { eq } from "drizzle-orm";
import { db, storesTable } from "@workspace/db";

export type Store = typeof storesTable.$inferSelect;

function getStoreSlug(req: Request): string {
  // Image PUT and <img> requests cannot send headers, so they use the query string.
  const fromQuery = typeof req.query.storeSlug === "string" ? req.query.storeSlug : undefined;
  const supplied = (req.get("x-store-slug") ?? fromQuery)?.trim().toLowerCase();
  const slug = supplied || process.env.DEFAULT_STORE_SLUG || "gadget-store";
  return /^[a-z0-9][a-z0-9-]{1,62}$/.test(slug) ? slug : "";
}

export async function resolveStore(req: Request, res: Response): Promise<Store | null> {
  const slug = getStoreSlug(req);
  if (!slug) {
    res.status(400).json({ error: "Invalid store identifier" });
    return null;
  }
  const [store] = await db.select().from(storesTable).where(eq(storesTable.slug, slug)).limit(1);
  if (!store) {
    res.status(404).json({ error: "Store not found" });
    return null;
  }
  return store;
}

export function isRealEmail(value: string | null | undefined): value is string {
  const email = value?.trim().toLowerCase();
  return Boolean(email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && !/@example\.(com|org|net)$/.test(email));
}

/** The address account and admin emails are sent from. */
export function senderAddress(store: Store): string | null {
  const sender = [store.emailFromEmail, process.env.EMAIL_FROM_ADDRESS, store.ownerEmail].find(isRealEmail);
  return sender?.trim().toLowerCase() ?? null;
}
