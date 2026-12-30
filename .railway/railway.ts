// Railway Infrastructure as Code for the whole application.
// Preview with `railway config plan`, then `railway config apply`.
import { defineRailway, github, postgres, preserve, project, service } from "railway/iac";

const REPO = "tiegtiegjohn-png/Gadget-";

export default defineRailway((ctx) => {
  const db = postgres("Postgres");
  const source = github(REPO, { branch: "main" });
  // Changes under these paths redeploy a service.
  const sharedPaths = ["/lib/**", "/package.json", "/pnpm-lock.yaml", "/pnpm-workspace.yaml", "/tsconfig*.json"];

  const api = service("api", {
    source,
    build: {
      buildCommand: "pnpm run build:api",
      watchPatterns: ["/artifacts/api-server/**", ...sharedPaths],
    },
    preDeploy: "pnpm --filter @workspace/api-server run migrate",
    start: "node --enable-source-maps artifacts/api-server/dist/index.mjs",
    healthcheck: "/api/healthz",
    env: {
      NODE_ENV: "production",
      PORT: "8080",
      DATABASE_URL: db.env.DATABASE_URL,
      SESSION_SECRET: { generator: "${{secret(64)}}", isSealed: true },
      DEFAULT_STORE_SLUG: "gadget-store",
      STORE_OWNER_EMAIL: ctx.shared.STORE_OWNER_EMAIL,
      CLERK_SECRET_KEY: ctx.shared.CLERK_SECRET_KEY,
      CLERK_PUBLISHABLE_KEY: ctx.shared.CLERK_PUBLISHABLE_KEY,
      SENDLIBERTY_API_KEY: ctx.shared.SENDLIBERTY_API_KEY,
      R2_ACCOUNT_ID: ctx.shared.R2_ACCOUNT_ID,
      R2_ACCESS_KEY_ID: ctx.shared.R2_ACCESS_KEY_ID,
      R2_SECRET_ACCESS_KEY: ctx.shared.R2_SECRET_ACCESS_KEY,
      R2_BUCKET_NAME: ctx.shared.R2_BUCKET_NAME,
      // Set in the dashboard only if another origin must call the API.
      CORS_ORIGINS: preserve(),
    },
  });

  const web = service("web", {
    source,
    build: {
      buildCommand: "pnpm run build:web",
      watchPatterns: ["/artifacts/gadget-store/**", "/attached_assets/**", ...sharedPaths],
    },
    start: "node artifacts/gadget-store/dist/server.mjs",
    healthcheck: "/healthz",
    env: {
      NODE_ENV: "production",
      API_ORIGIN: "http://${{api.RAILWAY_PRIVATE_DOMAIN}}:${{api.PORT}}",
      // Read at build time by Vite.
      VITE_CLERK_PUBLISHABLE_KEY: ctx.shared.CLERK_PUBLISHABLE_KEY,
    },
  });

  return project(ctx.projectName ?? "tieg-gadget-store", { resources: [db, api, web] });
});
