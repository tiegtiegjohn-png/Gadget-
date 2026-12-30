// Applies database migrations, then makes sure the default store exists.
// Runs before every API deploy and is safe to run repeatedly.
import path from "node:path";
import { eq } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { db, pool, storesTable } from "@workspace/db";

async function main(): Promise<void> {
  // build.mjs copies lib/db/migrations next to the bundle.
  await migrate(db, { migrationsFolder: path.join(__dirname, "migrations") });

  const slug = process.env.DEFAULT_STORE_SLUG || "gadget-store";
  const ownerEmail = process.env.STORE_OWNER_EMAIL?.trim().toLowerCase() || null;
  await db.insert(storesTable).values({ slug, name: "Gadget Store", ownerEmail }).onConflictDoNothing();

  const [store] = await db.select().from(storesTable).where(eq(storesTable.slug, slug)).limit(1);
  if (store && !store.ownerEmail) {
    if (ownerEmail) {
      await db.update(storesTable).set({ ownerEmail }).where(eq(storesTable.id, store.id));
    } else {
      console.warn("STORE_OWNER_EMAIL is not set: nobody can open the admin dashboard yet.");
    }
  }
  console.log("Database is up to date");
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
