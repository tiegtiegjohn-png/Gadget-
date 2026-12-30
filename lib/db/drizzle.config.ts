import { defineConfig } from "drizzle-kit";
import path from "path";

export default defineConfig({
  schema: path.join(__dirname, "./src/schema/index.ts"),
  // Relative on purpose: drizzle-kit mishandles an absolute "out" path.
  out: "./migrations",
  dialect: "postgresql",
  dbCredentials: {
    // Only "push" connects; "generate" works without a database.
    url: process.env.DATABASE_URL ?? "",
  },
});
