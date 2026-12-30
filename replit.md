# Gadget Store

A multi-tenant electronics storefront with a customer shopping flow and a protected store-admin workspace.

## Run & Operate

- `pnpm --filter @workspace/api-server run dev` — run the API server (port 5000)
- `pnpm --filter @workspace/gadget-store run dev` — run the storefront
- `pnpm run typecheck` — full typecheck across all packages
- `pnpm run build` — typecheck + build all packages
- `pnpm --filter @workspace/api-spec run codegen` — regenerate API hooks and Zod schemas from the OpenAPI spec, then typecheck
- `pnpm run db:generate` — create a migration after a schema change
- `pnpm --filter @workspace/db run push` — push DB schema changes (dev only)
- Hosting: Railway, see `RAILWAY_DEPLOYMENT.md`
- Required env: `DATABASE_URL` — Postgres connection string

## Stack

- pnpm workspaces, Node.js 24, TypeScript 5.9
- Frontend: React, Vite, TanStack Query, Wouter
- API: Express 5
- DB: PostgreSQL + Drizzle ORM
- Validation: Zod (`zod/v4`), `drizzle-zod`
- API codegen: Orval (from OpenAPI spec)
- Authentication: built in (email and password, sessions in PostgreSQL); see `artifacts/api-server/src/lib/auth.ts`
- Build: esbuild (CJS bundle)

## Where things live

- `artifacts/gadget-store/src/App.tsx` — customer storefront and admin screens
- `artifacts/gadget-store/src/index.css` — storefront and dashboard styles
- `artifacts/api-server/src/routes/store.ts` — tenant-aware catalog, cart, WhatsApp orders, support, and admin API
- `lib/db/src/schema/store.ts` — store, catalog, cart, order, support, and admin tables
- `lib/api-spec/openapi.yaml` — API source of truth; generated hooks and validators are under `lib/api-client-react/src/generated` and `lib/api-zod/src/generated`

## Architecture decisions

- Store requests are scoped by `x-store-slug`; the database supports multiple stores, with `gadget-store` as the current default.
- Prices and delivery fees are stored as minor currency units; the store owns its currency and flat delivery fee.
- Customer orders are saved with server-calculated prices and sent to the store through WhatsApp; administrators confirm payment before fulfillment.
- Customer support conversations use private access tokens; store admins reply through administrator-only routes.
- Transactional email uses the Send Liberty REST API from the server; the API key is the `SENDLIBERTY_API_KEY` environment variable on the API service, while sender details are store settings.

## Product

- Customers can browse and search products, manage a guest cart, submit an order request, privately track orders, and contact support.
- Store staff can review orders and support conversations, reply to customers, and create or edit products.
- The admin dashboard is protected by sign-in, a store-owner/member check and an emailed code.

## User preferences

- Use the custom backend and Send Liberty for email. Customers order and coordinate payment directly with the store over WhatsApp; the site does not collect card details or process online payments.

## Gotchas

- After OpenAPI code generation, the helper rewrites the Zod package barrel to avoid duplicate path-parameter type exports before typechecking.
- An order is not paid merely because it exists; an authorized administrator must confirm the WhatsApp payment before fulfillment.
- Send Liberty requires an API key and a sender Gmail account connected in its provider dashboard; the app’s admin settings only store the sender identity.

## Pointers

- See the `pnpm-workspace` skill for workspace structure, TypeScript setup, and package details
