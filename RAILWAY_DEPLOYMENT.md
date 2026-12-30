# Deploying on Railway

The whole application runs on Railway from this GitHub repository. Cloudflare is used only for R2 image storage.

| Service | What it does | Public |
| --- | --- | --- |
| `web` | Serves the React app and forwards `/api/*` to `api` over Railway's private network | Yes |
| `api` | Express API, database migrations, R2, SendLiberty | No |
| `Postgres` | Database | No |

The browser only talks to `web`, so sign-in and admin cookies stay on one domain and no CORS setup is needed.

## 1. Collect the keys

| Variable | Where to get it |
| --- | --- |
| `STORE_OWNER_EMAIL` | The email you sign in with to manage the store |
| `EMAIL_FROM_ADDRESS` | The sender address connected in SendLiberty |
| `SENDLIBERTY_API_KEY` | SendLiberty dashboard (connect the sender Gmail account there too) |
| `R2_ACCOUNT_ID` | Cloudflare dashboard, R2 overview |
| `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` | R2, Manage API tokens, create a token with Object Read & Write on the bucket |
| `R2_BUCKET_NAME` | The name of your existing image bucket |

The bucket can stay private; the API serves the images.

## 2. Create the services

Connect GitHub to Railway, create or open your project, and add the variables above under **Project Settings, Shared Variables**. Then use one of the two options.

### Option A: apply the included configuration

`.railway/railway.ts` describes all three resources. It needs Railway CLI 5.42.1 or newer. From the repository:

```sh
pnpm install
railway login
railway link
railway config plan
railway config apply
```

Read the plan before applying. In a project that already has resources, anything the plan would delete or replace needs your attention first.

Railway does not read this file on each deploy. After editing it, run `plan` and `apply` again.

### Option B: set up in the dashboard

Add a PostgreSQL database named `Postgres`. Add two services from this repository, branch `main`. Leave **Root Directory** as `/` for both, because this is a pnpm workspace.

| Setting | `api` | `web` |
| --- | --- | --- |
| Build command | `pnpm run build:api` | `pnpm run build:web` |
| Pre-deploy command | `pnpm --filter @workspace/api-server run migrate` | none |
| Start command | `node --enable-source-maps artifacts/api-server/dist/index.mjs` | `node artifacts/gadget-store/dist/server.mjs` |
| Healthcheck path | `/api/healthz` | `/healthz` |

`api` variables:

```
NODE_ENV=production
PORT=8080
DATABASE_URL=${{Postgres.DATABASE_URL}}
SESSION_SECRET=${{secret(64)}}
DEFAULT_STORE_SLUG=gadget-store
STORE_OWNER_EMAIL=${{shared.STORE_OWNER_EMAIL}}
APP_URL=https://${{web.RAILWAY_PUBLIC_DOMAIN}}
EMAIL_FROM_ADDRESS=${{shared.EMAIL_FROM_ADDRESS}}
SENDLIBERTY_API_KEY=${{shared.SENDLIBERTY_API_KEY}}
R2_ACCOUNT_ID=${{shared.R2_ACCOUNT_ID}}
R2_ACCESS_KEY_ID=${{shared.R2_ACCESS_KEY_ID}}
R2_SECRET_ACCESS_KEY=${{shared.R2_SECRET_ACCESS_KEY}}
R2_BUCKET_NAME=${{shared.R2_BUCKET_NAME}}
```

`web` variables:

```
NODE_ENV=production
API_ORIGIN=http://${{api.RAILWAY_PRIVATE_DOMAIN}}:${{api.PORT}}
```

## 3. Add the public address

On `web` only, open **Settings, Networking** and generate a domain, or add your custom domain and create the DNS records Railway shows. `api` needs no domain.

Then redeploy `api`, so that `APP_URL` picks up the address. Sign-up and password reset refuse to send email until it does. If you use a custom domain, set `APP_URL` to `https://your-domain`.

## 4. First sign-in

1. Open the site and create an account with the `STORE_OWNER_EMAIL` address.
2. Click the link in the verification email, then log in. This account is an administrator.
3. Open `/admin`, then enter the code sent by email.
4. In **Settings**, enter the WhatsApp number (with country code) and the sender details, then send a test email.
5. Add categories and products.

Verification links and admin codes are sent through SendLiberty, so email has to work before anyone can sign in.

## Accounts

Accounts live in PostgreSQL. Passwords are stored as scrypt hashes, and sessions are HttpOnly cookies that last 30 days.

- Everyone who signs up is a customer. The store owner and active `store_members` rows (matched by email) are administrators.
- Administrators also enter an emailed code before the dashboard opens.
- Accounts from the previous sign-in provider are not transferred. Those people sign up again with the same email; orders, reviews and support tickets are unaffected.

## Automatic deployments

A push or merge to `main` redeploys the services whose files changed. Check that each service shows branch `main` under **Settings, Source**. To hold deploys until GitHub checks pass, turn on **Wait for CI**.

## Moving existing data

- **Database:** migrations create the tables on an empty database and are safe on one created earlier with `drizzle-kit push`. Existing rows are not copied for you; use `pg_dump` and `pg_restore`.
- **Images:** images already in your R2 bucket under `uploads/` keep working. Images kept in Replit object storage have to be uploaded again.

## Schema changes

Edit `lib/db/src/schema`, run `DATABASE_URL=... pnpm run db:generate`, and commit the new file in `lib/db/migrations`. It is applied before the next `api` deploy.

## Local development

```sh
cp .env.example .env   # fill in the values
set -a; . ./.env; set +a
pnpm install
pnpm run build:api && pnpm --filter @workspace/api-server run migrate
pnpm --filter @workspace/api-server run start
PORT=5173 pnpm --filter @workspace/gadget-store run dev   # second terminal, after loading .env there too
```
