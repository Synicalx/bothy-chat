# Deploying Bothy (M0)

This is the fresh-clone deployment path for the **M0 skeleton**. It deploys the static web shell to Cloudflare Pages and the API Worker to Cloudflare Workers, with `/api/*` served from the same origin.

M0 is deliberately small: the deployed Worker only serves `GET /api/health` and `GET /api/config`. There is no setup screen, login, account creation, channel, or messaging yet. Those arrive in later milestones. Do not expect a usable chat server after following this guide.

All steps below are manual. The `pnpm setup` and `pnpm deploy` helper scripts described in the project design do not exist in M0; they are a later milestone. Do not invent or substitute undocumented scripts.

## What you need

- Node.js 26.15.0 or later.
- pnpm, via Corepack (`corepack enable`) or a normal pnpm install.
- A Cloudflare account. The free tier is enough.
- A Cloudflare zone and a hostname for the instance. Examples use `chat.example.com`; replace it everywhere with your own.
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

### Bindings in M0

`wrangler.example.toml` contains D1 and R2 binding placeholders. **They may remain commented out during M0**, because `/api/health` and `/api/config` do not use D1 or R2. Do not create databases or buckets just to satisfy M0.

Later milestones will require real resource IDs:

- D1 database ID for the `DB` binding.
- R2 bucket name for the `MEDIA` binding.

When those milestones arrive, create the resources in your own account, uncomment the bindings, and fill in the IDs. Resource IDs are instance-specific and must never be committed.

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

`TENOR_API_KEY`, `VAPID_PUBLIC_KEY`, and `VAPID_PRIVATE_KEY` are optional and belong to later milestones. Do not set them for M0. When those features are implemented:

- Without `TENOR_API_KEY`, the GIF picker stays hidden.
- Without both VAPID keys, push stays hidden.
- Absence is a clean degradation, not an error.

`TENOR_API_KEY` and `VAPID_PRIVATE_KEY` are secrets and belong in Wrangler secrets. `VAPID_PUBLIC_KEY` is a public value and can be a `[vars]` entry. No GIF or push code exists in M0.

## 5. Typecheck, test, and build

```bash
pnpm typecheck
pnpm test
pnpm build
```

All three must pass before deploying. `pnpm build` builds the workspace, including the static web app in `apps/web/dist`.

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

## Troubleshooting

| Symptom | Likely cause | Fix |
| --- | --- | --- |
| Worker fails at boot with a missing-value error | `SETUP_TOKEN`, `TOTP_ENC_KEY`, or `ALLOWED_ORIGIN` is absent | Upload the secret with `wrangler secret put`, set the var, redeploy |
| `/api/health` returns 404 on the custom domain | No Worker route for `/api/*`, or the route points at the wrong Worker | Add or correct the route under the Worker's triggers |
| `/` returns the Worker or a 404 | Pages custom domain is missing or the route is too broad | Attach `chat.example.com` to Pages; restrict the Worker route to `/api/*` |
| Pages serves the app but `/api/*` returns HTML | `/api/*` is falling through to Pages | Fix route precedence and confirm the Worker is deployed |
| `wrangler` cannot find configuration | Commands were run outside the repository root or `wrangler.toml` was not created | `cd` to the repo root and copy `wrangler.example.toml` to `wrangler.toml` |
| `pnpm install --frozen-lockfile` fails in CI | `pnpm-lock.yaml` is missing or out of date | Run `pnpm install` locally and commit the lockfile |

## Secret handling

- Use interactive `wrangler secret put`; never pass a secret as a command-line argument or pipe it in a way that lands in shell history or CI logs.
- Never commit `.env`, `.dev.vars`, `wrangler.toml`, resource IDs, or any secret.
- Never print secret values in deployment output, screenshots, issues, or documentation.
- CI in M0 has read-only repository permissions and no Cloudflare credentials. Deployment is manual.
- If a secret leaks, treat the instance as compromised: rotate it, redeploy, and review access. `TOTP_ENC_KEY` is special; changing it requires a planned re-encryption migration.

## After M0

When later milestones land, this guide will grow to cover migrations, D1/R2 bindings, the first-run setup flow, channels, invites, and the optional setup/deploy scripts. Until then, the honest state is: static shell plus two public API routes.
