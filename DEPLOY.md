# Deploying Bothy (M2 auth API)

This is the fresh-clone deployment path for the **M2 auth API** milestone. It deploys the static web shell to Cloudflare Pages and the API Worker to Cloudflare Workers, with `/api/*` served from the same origin. It also creates the D1 database, applies the initial schema, and optionally loads the development seed.

M2 is still not a usable chat server. The Worker now has the server auth and admin API, but there is no browser setup/join/login UI, key bundle, channel UI, or messaging yet. The seeded preview is a development-only aid and is not built into the static app. Later milestones add the rest. Do not expect a working chat server after following this guide.

All steps below are manual. The `pnpm setup` and `pnpm deploy` helper scripts described in the project design do not exist yet; they are a later milestone. Do not invent or substitute undocumented scripts.

## What you need

- Node.js 26.15.0 or later.
- pnpm, via Corepack (`corepack enable`) or a normal pnpm install.
- A Cloudflare account. The free tier is enough.
- A Cloudflare zone and a hostname for the instance. Examples use `chat.example.com`; replace it everywhere with your own.
- A D1 database for M2. The free tier is enough.
- No global Wrangler install is required. Commands below use the Wrangler dependency through pnpm.

## 1. Clone and install

```bash
git clone <your-repo-url> bothy
cd bothy
corepack enable
pnpm install
```

`pnpm install` also creates the lockfile on a fresh checkout. Commit `pnpm-lock.yaml` if it is not already tracked; CI installs with `--frozen-lockfile`.

## 2. Create local configuration

Two local files are needed and both are git-ignored:

- `.env` for local scripts and tooling.
- `.dev.vars` for the local Worker (`wrangler dev` reads it).

```bash
cp .env.example .env
cp .env.example .dev.vars
```

Fill in non-secret values in both files. At minimum:

```dotenv
SERVER_NAME=Chat
INSTANCE_SLUG=bothy
ALLOWED_ORIGIN=https://chat.example.com
```

`SERVER_NAME` is branding only. `INSTANCE_SLUG` is a prefix for Cloudflare resource names and is not user-visible. `ALLOWED_ORIGIN` must be the exact deployed origin, including scheme, with no trailing slash.

Required secrets (`SETUP_TOKEN`, `TOTP_ENC_KEY`) must be present for the API to boot. For local development, put development-only values in `.dev.vars`. For the deployed Worker, set them with Wrangler secrets in step 4, not in `.env`.

Never commit `.env` or `.dev.vars`. Both are already covered by `.gitignore`.

## 3. Create the Wrangler configuration

```bash
cp wrangler.example.toml wrangler.toml
```

`wrangler.toml` is git-ignored and is the real configuration for this instance. Fill in instance-specific, non-secret values:

- The Worker name.
- `account_id` if Wrangler reports that more than one Cloudflare account is available. Keep the real ID only in this ignored file; never commit it.
- `[vars]` entries such as `SERVER_NAME`, `INSTANCE_SLUG`, and `ALLOWED_ORIGIN`.
- A compatibility date if the example leaves it as a placeholder.

The Wrangler config lives at the repository root and points at `apps/api/src/index.ts` as the Worker entry. Do not move it into `apps/api`.

### Bindings in M2

M2 needs D1. The copied `wrangler.toml` has an active `[[d1_databases]]` block. Fill in:

- `binding = "DB"` — the binding name the Worker code expects.
- `database_name` — `bothy` by default, or your `INSTANCE_SLUG`.
- `database_id` — from the create command below.
- `migrations_dir = "migrations"`.

Create the database once in your own account:

```bash
pnpm wrangler d1 create bothy
```

Copy the returned `database_id` into the ignored `wrangler.toml`. If `INSTANCE_SLUG` is not `bothy`, use that name and replace `bothy` in the root `db:migrate:*` scripts; the seed script reads `INSTANCE_SLUG` from the environment.

The R2 `MEDIA` binding stays commented until the media milestone. Do not create a bucket for M2.

Resource IDs are instance-specific and must never be committed.

### Apply the schema and development seed

Apply the schema to the local D1 database used by `pnpm dev`:

```bash
pnpm db:migrate:local
```

For a fresh deployed instance, apply the schema to the remote database:

```bash
pnpm db:migrate:remote
```

Wrangler prompts before applying remote migrations. Check the database name in the prompt.

The development seed is optional. It is destructive: it deletes every row in the target database and then inserts one admin, three members, three channels, settings, and one server key version per account.

Local:

```bash
pnpm seed
```

Remote (explicit confirmation required):

```bash
pnpm seed -- --remote --yes
```

Never run the seed against an instance with real accounts or messages. Remote seeding refuses to run without `--yes`.

All seeded key material is random placeholder data, not real crypto. The sealed keys are shape-valid `0x02` hybrid seal blobs but cannot be opened.

After a successful seed, `apps/web/.seed-preview.json` is written. It is git-ignored. The Vite dev server serves it at `/seed-preview.json`, and the development web app renders a read-only "Seeded preview" card. The file is outside `public/`, so it is never copied into `apps/web/dist`, and the production app does not fetch or render it. Do not add it to `public/` or upload it to Pages.

## 4. Upload the required secrets

Generate two independent random values, ideally into a password manager. Do not paste secrets into command-line arguments, shell history, issue trackers, or logs. If you generate them in a terminal, paste the value only into the hidden Wrangler prompt.

```bash
openssl rand -base64 32   # use for SETUP_TOKEN
openssl rand -base64 32   # use for TOTP_ENC_KEY
```

Upload each one with Wrangler's interactive prompt from the repository root:

```bash
pnpm wrangler secret put SETUP_TOKEN
pnpm wrangler secret put TOTP_ENC_KEY
```

Wrangler asks for the value and stores it encrypted. The value is not passed as a command-line argument and should not be echoed into a log.

Notes:

- `SETUP_TOKEN` gates first-run admin creation in a later milestone. Keep it long and random.
- `TOTP_ENC_KEY` encrypts stored TOTP secrets in a later milestone. **Set it once.** Changing it without a re-encryption migration makes existing TOTP secrets unreadable, so nobody can log in.
- For local development, set the same names in the ignored `.dev.vars` instead.
- Never put either secret in `[vars]` in `wrangler.toml`.

The API validates required environment values at boot and fails with a clear message when one is missing. A missing `SETUP_TOKEN` should produce an explicit startup/request error, not a 500 at login.

### Optional capabilities

`TENOR_API_KEY`, `VAPID_PUBLIC_KEY`, and `VAPID_PRIVATE_KEY` are optional and belong to later milestones. Do not set them for M2. When those features are implemented:

- Without `TENOR_API_KEY`, the GIF picker stays hidden.
- Without both VAPID keys, push stays hidden.
- Absence is a clean degradation, not an error.

`TENOR_API_KEY` and `VAPID_PRIVATE_KEY` are secrets and belong in Wrangler secrets. `VAPID_PUBLIC_KEY` is a public value and can be a `[vars]` entry. No GIF or push code exists in M2.

## 5. Typecheck, test, and build

```bash
pnpm typecheck
pnpm test
pnpm build
```

All three must pass before deploying. `pnpm build` builds the workspace, including the static web app in `apps/web/dist`.

Confirm the development-only seed preview did not enter the production build:

```bash
test ! -e apps/web/dist/seed-preview.json
test ! -e apps/web/dist/.seed-preview.json
find apps/web/dist -name '*seed-preview.json' -print
```

The second command must print nothing. The preview is served only by the Vite dev server from `apps/web/.seed-preview.json`, outside `public/`.

If a root command is unavailable in your checkout, use the package-scoped equivalents, for example:

```bash
pnpm --filter @bothy/web build
```

Do not skip a failing check to get a deployment out.

## 6. Deploy the API Worker

Authenticate Wrangler interactively first:

```bash
pnpm wrangler login
```

Then deploy the Worker:

```bash
pnpm --filter @bothy/api run deploy
```

This uses the root `wrangler.toml` and its `main` entry at `apps/api/src/index.ts`. Manual fallback from the repository root:

```bash
pnpm wrangler deploy
```

The Worker is not useful on its own until it is routed to the same hostname as the web app. The example sets `workers_dev = false` so production does not expose a second public API origin. If you need a temporary `*.workers.dev` URL before the custom domain exists, set it to `true`, test, then set it back to `false` and redeploy.

## 7. Build and deploy the static web app

Build the static assets:

```bash
pnpm --filter @bothy/web build
```

Create the Pages project once, if it does not exist:

```bash
pnpm wrangler pages project create <pages-project> --production-branch main
```

Deploy the built directory:

```bash
pnpm wrangler pages deploy apps/web/dist --project-name <pages-project>
```

Wrangler may warn that `wrangler.toml` lacks `pages_build_output_dir`. The command supplies `apps/web/dist` explicitly, so that warning is safe to ignore for this Pages deployment.

`<pages-project>` is your own project name, for example `bothy-example`. The output directory is `apps/web/dist`; do not deploy the repository root.

Manual fallback: create the Pages project and upload the same `apps/web/dist` directory through the Cloudflare dashboard. The result must be the same static build.

## 8. Configure same-origin routing

The app and the API must share one origin. Do not put the API on a different hostname and do not add CORS.

Target setup for `https://chat.example.com`:

1. **Pages:** attach the custom domain `chat.example.com` to the Pages project. If Cloudflare does not create the DNS record automatically, add a proxied CNAME for `chat` pointing at the project's `*.pages.dev` hostname (for example `bothy-dd8.pages.dev`). Wait for Pages to show the domain as active.
2. **Worker:** add a Workers route for `chat.example.com/api/*` pointing at the deployed Worker. In the dashboard this is under the Worker's **Settings → Triggers → Routes**.
3. **Origin config:** set `ALLOWED_ORIGIN=https://chat.example.com` in `wrangler.toml` `[vars]` and redeploy the Worker if you changed it.

Result:

```text
https://chat.example.com/          -> Pages static app
https://chat.example.com/api/*     -> API Worker
```

Workers routes take precedence over the Pages custom domain for matching paths, so `/api/*` reaches the Worker while everything else is served by Pages.

Do not configure a separate `api.example.com`. It would be cross-origin and would break the same-origin security model in later milestones. Do not add CORS headers to work around it.

## 9. Verify the deployment

Check health:

```bash
curl -sS https://chat.example.com/api/health
```

Expected: HTTP 200 with `{"ok":true}`.

Check config:

```bash
curl -sS https://chat.example.com/api/config
```

Expected: HTTP 200 with JSON containing the `SERVER_NAME` you configured (for example `"serverName":"Chat"`) and capability flags. `/api/config` exposes only public branding and capability information, never secrets.

Also confirm the static app loads at the bare origin:

```bash
curl -sSI https://chat.example.com/
```

Expected: HTTP 200 and an HTML response from Pages.

The development seed preview must not be available in production. Pages uses an SPA fallback, so an unknown path may return `index.html` with HTTP 200. Check that the response is not the seed JSON:

```bash
curl -sS https://chat.example.com/seed-preview.json | grep -q '"generatedAt"' \
  && echo "unexpected seed preview" \
  || echo "ok: no seed preview"
```

Expected: `ok: no seed preview`. Also confirm `apps/web/dist` contains no `.seed-preview.json`, as shown in step 5. The production app does not request this path.

## Troubleshooting

| Symptom | Likely cause | Fix |
| --- | --- | --- |
| Worker fails at boot with a missing-value error | `SETUP_TOKEN`, `TOTP_ENC_KEY`, or `ALLOWED_ORIGIN` is absent | Upload the secret with `wrangler secret put`, set the var, redeploy |
| `/api/health` returns 404 on the custom domain | No Worker route for `/api/*`, or the route points at the wrong Worker | Add or correct the route under the Worker's triggers |
| `/` returns the Worker or a 404 | Pages custom domain is missing or the route is too broad | Attach `chat.example.com` to Pages; restrict the Worker route to `/api/*` |
| Pages serves the app but `/api/*` returns HTML | `/api/*` is falling through to Pages | Fix route precedence and confirm the Worker is deployed |
| `wrangler` cannot find configuration | Commands were run outside the repository root or `wrangler.toml` was not created | `cd` to the repo root and copy `wrangler.example.toml` to `wrangler.toml` |
| `pnpm db:migrate:local` says the D1 binding is missing | The `[[d1_databases]]` block is missing, commented, or still has placeholder IDs | Fill in the real `database_name` and `database_id`, rerun |
| Migrations apply to the wrong database | `database_name` or `INSTANCE_SLUG` does not match the intended D1 database | Check `wrangler.toml` and the Wrangler prompt, then rerun against the correct name |
| Seed refuses to run remotely | `--yes` was omitted | Use `pnpm seed -- --remote --yes` only on a database you can destroy |
| The seeded preview card does not appear | The seed was not run, the dev server is not running, or `apps/web/.seed-preview.json` is missing | Run `pnpm seed`, check the file, and use `pnpm dev`; a production build intentionally has no preview |
| `pnpm install --frozen-lockfile` fails in CI | `pnpm-lock.yaml` is missing or out of date | Run `pnpm install` locally and commit the lockfile |

## Secret handling

- Use interactive `wrangler secret put`; never pass a secret as a command-line argument or pipe it in a way that lands in shell history or CI logs.
- Never commit `.env`, `.dev.vars`, `wrangler.toml`, resource IDs, or any secret.
- Never print secret values in deployment output, screenshots, issues, or documentation.
- CI in M2 has read-only repository permissions and no Cloudflare credentials. Deployment is manual.
- If a secret leaks, treat the instance as compromised: rotate it, redeploy, and review access. `TOTP_ENC_KEY` is special; changing it requires a planned re-encryption migration.
- The seed's key-like values are random placeholders, not real crypto. They are not production secrets, but they must never be used as if they were real key material.
- `apps/web/.seed-preview.json` contains only development seed names and topics. It is git-ignored and must not be deployed to Pages or copied into `public/`.

## After M2

M2 adds the server auth and admin API on top of the D1 schema: setup-token bootstrap, invite registration, password/TOTP login, sessions, invite/member administration, password reset, optional self-service password change, step-up TOTP, audit, and rate limits. There is still no browser onboarding or chat UI.

Later milestones will add the client key bundle and setup/join/login screens (M3), channels and sync (M4), messaging (M5), media, GIFs, push, retention, and the optional setup/deploy scripts. Until then, the honest state is: static shell, a tested JSON auth API, a production D1 schema that is empty unless you seeded a throwaway instance, and a development-only preview.
