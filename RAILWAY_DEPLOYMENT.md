# Railway deployment

The Railway service runs the existing Express API and serves the React/Vite storefront from the same domain. This avoids needing a separate frontend proxy for `/api` requests.

## Railway project settings

1. Create a Railway project and deploy this GitHub repository as a service.
2. Use the repository root as the service root directory. `railway.json` sets the Nixpacks build command to `pnpm run build:railway`, the start command to `pnpm run start:railway`, and the health check to `/api/healthz`.
3. Add a Railway PostgreSQL service or use an existing PostgreSQL database. Set `DATABASE_URL` on the web service to its connection string.
4. Add the environment variables described below, generate a Railway public domain, and wait for the health check to pass.
5. Set `VITE_CLERK_PUBLISHABLE_KEY` in Railway service variables so it is available during the build. Set `CLERK_PUBLISHABLE_KEY` and `CLERK_SECRET_KEY` at runtime for the API. Configure Clerk's allowed domains for the Railway public domain and any custom domain.
6. Configure Clerk and Send Liberty before testing admin email verification. Save a verified sender address in Admin → Settings. Use the Send Liberty **Send test to my admin email** action to verify delivery.

## Required runtime variables

| Variable | Purpose |
| --- | --- |
| `DATABASE_URL` | PostgreSQL database connection |
| `CLERK_SECRET_KEY` | Clerk server authentication |
| `CLERK_PUBLISHABLE_KEY` | Clerk API server configuration |
| `SESSION_SECRET` | HMAC secret for admin email verification codes |
| `SENDLIBERTY_API_KEY` | Send Liberty email API key; required to send verification codes and notification email |
| `NODE_ENV` | Set to `production` |
| `DEFAULT_STORE_SLUG` | Optional; defaults to `gadget-store` |
| `LOG_LEVEL` | Optional; defaults to `info` |

Railway supplies `PORT`; the Express server listens on that port. `VITE_CLERK_PUBLISHABLE_KEY` is a build-time frontend variable. `VITE_CLERK_PROXY_URL` is optional and only needed when the Clerk proxy is configured. `VITE_STORE_SLUG` is optional.

After the first deployment, run `pnpm --filter @workspace/db push` against the Railway database to apply the Drizzle schema. Configure the WhatsApp number and verified Send Liberty sender in the admin settings. This app does not process card payments.

## R2 note

The existing `PRODUCT_IMAGES` R2 binding belongs to the Cloudflare Worker deployment configured in `wrangler.jsonc`. A direct Railway deployment does not provide that binding. Keep the Cloudflare Worker in front of this service if you rely on its R2 image-management routes, and set its `API_ORIGIN` to the Railway API domain; otherwise, use the existing API object-storage configuration for uploads.
