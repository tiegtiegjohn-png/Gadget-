# Cloudflare deployment

## Architecture

The storefront is a React/Vite application deployed as a Cloudflare Worker with static assets. The Worker also handles product-image routes through the `PRODUCT_IMAGES` R2 binding and proxies `/api/*` requests to the existing Express/PostgreSQL API. The Express API is Node.js-based and must remain hosted separately; this project does not deploy that backend as a Worker.

## GitHub-connected Worker build

In Cloudflare Workers Builds, connect the repository and use:

| Setting | Value |
| --- | --- |
| Production branch | `main` |
| Root directory | `/` |
| Build command | `pnpm run build:cloudflare` |
| Deploy command | `npx wrangler deploy` |
| Build output directory | Leave unset; `wrangler.jsonc` points to `artifacts/gadget-store/dist/public` |

The build command compiles the Vite storefront. Wrangler deploys the Worker entrypoint at `cloudflare/worker.ts`, serves the built assets, and applies the SPA fallback. The repository's `pnpm-lock.yaml` selects pnpm for dependency installation.

## Cloudflare resources and variables

1. Create an R2 bucket named `tieg-gadget-product-images` (or change the bucket name in `wrangler.jsonc`). The `PRODUCT_IMAGES` binding is configured there; do not add R2 credentials to application code.
2. In the Worker settings, add the `API_ORIGIN` variable as the HTTPS origin of the separately hosted Express API, for example `https://api.example.com`. Use only the origin, without `/api` or a path. This origin must not be the storefront domain. The Worker returns `503` for API requests until it is configured.
3. Configure the frontend build variable `VITE_CLERK_PUBLISHABLE_KEY` in the Cloudflare build environment. Add `VITE_CLERK_PROXY_URL` only when the existing Clerk proxy is configured. `VITE_STORE_SLUG` is optional and defaults to `gadget-store`.
4. Add the custom domain to this Worker in Cloudflare after the domain is active in the account. No application-specific custom-domain code is needed.

## Express API environment

Set these in the hosting provider for the Express API:

| Variable | Purpose |
| --- | --- |
| `DATABASE_URL` | PostgreSQL connection string; required by Drizzle and the API |
| `CLERK_SECRET_KEY` | Server-side Clerk authentication |
| `CLERK_PUBLISHABLE_KEY` | Clerk frontend-origin configuration used by the API |
| `SESSION_SECRET` | HMAC secret for admin verification codes |
| `SENDLIBERTY_API_KEY` | Send Liberty transactional email API key |
| `NODE_ENV` | Set to `production` in production |
| `DEFAULT_STORE_SLUG` | Optional; defaults to `gadget-store` |
| `LOG_LEVEL` | Optional logger level; defaults to `info` |
| `PORT` | Optional HTTP listen port; supplied by the API host when required |

`PUBLIC_OBJECT_SEARCH_PATHS` and `PRIVATE_OBJECT_DIR` are only for the legacy Replit object-storage integration; product-image operations on Cloudflare use the Worker R2 binding. Online payment gateway secrets are no longer used. Do not configure or collect card details.

Run the database schema push from the repository with `DATABASE_URL` set:

```sh
pnpm --filter @workspace/db push
```

This adds the `whatsapp_number` store setting. Configure the store's WhatsApp number in Admin → Settings using an international number with country code (for example `+2348012345678`); the API rejects invalid numbers and does not create WhatsApp orders until a valid number is saved. Preserve existing store, customer, and order records.

The API origin must permit requests from the storefront domain and pass Clerk cookies/headers through the Worker. Verify the API host's CORS and trusted proxy settings for the deployed storefront domain before opening the store.
