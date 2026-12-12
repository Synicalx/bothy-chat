# Deploying Bothy (M11 Admin Invites UI and Join Gating)

This is the fresh-clone deployment path for **M11 Admin Invites UI and Join Gating**. It deploys the static web app to Cloudflare Pages and the API Worker to Cloudflare Workers, with `/api/*` served from the same origin. It creates the D1 database and both R2 buckets, generates the instance Wrangler config, applies the schema, uploads secrets, and leaves the instance ready for first-run setup.

There are two paths:

- **Fast path.** Fill in one `.env`, then run `pnpm run setup` and `pnpm run deploy`. This is the intended path for a person or an agent. Bare `pnpm setup` and `pnpm deploy` are pnpm's own built-in commands, not this project's scripts.
- **Manual fallback.** Every automated step has an equivalent command below. Use it if a script is unavailable, a resource already exists in another account, or you want to inspect each action.

Neither path edits source files. The only per-instance values are environment variables, the generated git-ignored `wrangler.toml`, and the deployed secrets. Attaching the custom domain and the `/api/*` route remains a one-time Cloudflare dashboard step because the scripts do not manage DNS or routes.

M7 GIFs and M8 PWA/Web Push are complete and pushed (`025078e` for M8), with CI green; manual install and notification checks on a deployed device still need an instance with VAPID keys. M9 hardening, retention, and local data controls is complete and pushed at `c470154`; automated tests pass, and CI confirmation plus the deployed acceptance walk (header scan, cron trigger, real-device export/clear) are still pending. M10 self-hosting, packaging, and final deploy docs is done and pushed at `38fab15`, with a follow-up CSP fix at `786e11e` that allows `'wasm-unsafe-eval'` so client Argon2id and libsodium work; the clean-instance M10 acceptance walk — admin, channel, invite, second member grant, message round trip, upgrade, backup, and CI scan — is still pending and must be recorded before M10 is called done. M11 is implemented and awaiting final verification; do not describe the invite UI or join gate as verified until typecheck, tests, build, and the deployed walk are recorded.

GIFs are a deliberate privacy exception. The browser calls `api.klipy.com` directly for search and loads GIF media directly from KLIPY's static hosts. The Worker never proxies, caches, downloads, re-uploads, encrypts, or stores GIF media on R2. KLIPY sees each member's IP address and their search and GIF requests, and recipients contact KLIPY directly when rendering a GIF. Uploaded images and video remain end-to-end encrypted.

Push is different again: the Worker sends an empty Web Push request with no payload, so no sender, channel, message text, media, or search query leaves in a notification. The service worker shows one generic notification. Push is not end-to-end encrypted content; it is a wake-up signal. iOS requires installing the PWA to the home screen before notifications work.

## What you need

- Node.js 26.15.0 or later.
- pnpm, via Corepack (`corepack enable`) or a normal pnpm install.
- A Cloudflare account. The free tier is enough.
- A Cloudflare zone and a hostname for the instance. Examples use `chat.example.com`; replace it everywhere with your own. The app and API must share one origin, so a custom hostname is required for a working deployment.
- A D1 database. The free tier is enough.
- Two R2 buckets: one for encrypted media blobs and one for Wrangler's preview binding. The free tier is enough.
- Optional: a KLIPY API key for the GIF picker. Test keys allow 100 requests per hour; request production access through the KLIPY Partner Panel.
- Optional: a VAPID key pair for Web Push. Generate one with `npx web-push generate-vapid-keys`; both keys are required to enable push.
- No global Wrangler install is required. Commands below use the Wrangler dependency through pnpm.

## Fast path (M10)

### 1. Clone and install

```bash
git clone <your-repo-url> bothy
cd bothy
corepack enable
pnpm install
```

`pnpm install` also creates the lockfile on a fresh checkout. Commit `pnpm-lock.yaml` if it is not already tracked; CI installs with `--frozen-lockfile`.

### 2. Create `.env`

```bash
cp .env.example .env
```

Fill in the required values:

```dotenv
SERVER_NAME=Chat
INSTANCE_SLUG=bothy
SETUP_TOKEN=<long-random-value>
TOTP_ENC_KEY=<base64-encoded-32-bytes>
ALLOWED_ORIGIN=https://chat.example.com
```

Generate the two required secrets with `openssl rand -base64 32` and keep them in a password manager. Do not paste them into shell history. `SETUP_TOKEN` gates first-run admin creation. `TOTP_ENC_KEY` encrypts stored TOTP secrets and must be set once; changing it without re-encrypting existing rows locks every account out.

Optional values enable optional capabilities:

```dotenv
# Public KLIPY client key. Not a confidential secret.
KLIPY_API_KEY=<klipy-client-key>

# Both are required to enable push. Keep the private key secret.
VAPID_PUBLIC_KEY=<public-key>
VAPID_PRIVATE_KEY=<private-key>
VAPID_SUBJECT=mailto:admin@example.com

# Default false. Admin reset works regardless.
ALLOW_SELF_PASSWORD_CHANGE=false
```

`INSTANCE_SLUG` defaults to `bothy` and becomes the prefix for the D1 database (`<slug>`), the R2 buckets (`<slug>-media` and `<slug>-media-preview`), and the Pages project (`<slug>`). It is not user-visible. `pnpm run deploy` requires `INSTANCE_SLUG` to be present in `.env`, so keep the line even though setup can default it. `SERVER_NAME` is branding only. `ALLOWED_ORIGIN` must be the exact deployed origin, including scheme, with no trailing slash. Set it to the custom domain before running setup; changing it later requires updating the generated config or rerunning setup with `--force`, then deploying.

`.env` is git-ignored. Never commit it. The local Worker still reads `.dev.vars` for `pnpm dev`; see the manual fallback for local development.

### 3. Validate, then provision

Run a dry run first:

```bash
pnpm run setup --dry-run
```

The dry run validates `.env` and the Wrangler login, then prints the resources it would check, the config it would write, the migrations it would apply, and the secret names it would upload. It makes no changes and never prints a secret value.

Then run the real setup:

```bash
pnpm run setup
```

`pnpm run setup`:

1. Loads `.env` and fails loudly if `SETUP_TOKEN`, `TOTP_ENC_KEY`, or `ALLOWED_ORIGIN` is missing or malformed.
2. Checks that Wrangler is logged in.
3. Creates or reuses the D1 database `<slug>`.
4. Creates or reuses the R2 buckets `<slug>-media` and `<slug>-media-preview`.
5. Creates or reuses the Pages project `<slug>`.
6. Writes the git-ignored `wrangler.toml` from `wrangler.example.toml`, with the real database ID, bucket names, Worker name `<slug>-api`, vars, and the active retention cron, and no secrets.
7. Applies the migrations to the remote D1 database.
8. Uploads `SETUP_TOKEN`, `TOTP_ENC_KEY`, optional `KLIPY_API_KEY`, and optional `VAPID_PRIVATE_KEY` through `wrangler secret put` stdin.
9. Prints the app origin and `<origin>/setup`.

The script is idempotent for resources and migrations when re-run with `--force`. An existing `wrangler.toml` is not overwritten by default: setup refuses and exits unless you pass `--force`, which regenerates it from `.env` and `wrangler.example.toml` and then reuses the existing resources. `--force` does not delete databases, buckets, objects, or Pages projects.

Secret values are read from `.env` and written to Wrangler on stdin. They are never printed, never placed in `wrangler.toml`, and never passed as command-line arguments. If setup fails after a secret upload, fix the cause and rerun; do not paste the secret into a shell command to recover.

### 4. Deploy

```bash
pnpm run deploy
```

`pnpm run deploy` requires `INSTANCE_SLUG` and `ALLOWED_ORIGIN` in `.env`. It builds the web app, deploys the API Worker, deploys the Pages project, and prints the app and setup URLs. It does **not** upload secrets, apply migrations, or create resources. That separation is deliberate: a deploy should not silently change data or credentials.

Both scripts read only the repository-root `.env`; exported shell variables do not silently override it. A deploy that follows an env change still needs the secret or migration step run separately.

If the Worker name or bindings need adjustment, edit only the ignored `wrangler.toml`, then redeploy. If you change `.env` and want the generated config to pick it up, rerun `pnpm run setup --force` or edit `wrangler.toml` directly.

### 5. Wire the same origin

The scripts create and deploy the resources but leave DNS and routing to you:

1. **Pages:** attach the custom domain `chat.example.com` to the Pages project. If Cloudflare does not create the DNS record automatically, add a proxied CNAME for `chat` pointing at the project's `*.pages.dev` hostname. Wait for Pages to show the domain as active.
2. **Worker:** add a Workers route for `chat.example.com/api/*` pointing at the deployed Worker. In the dashboard this is under the Worker's **Settings → Triggers → Routes**.
3. **Origin config:** confirm `ALLOWED_ORIGIN=https://chat.example.com` in the generated `wrangler.toml` `[vars]`. If you changed it, redeploy the Worker.

Result:

```text
https://chat.example.com/          -> Pages static app
https://chat.example.com/api/*     -> API Worker
```

Workers routes take precedence over the Pages custom domain for matching paths, so `/api/*` reaches the Worker while everything else is served by Pages. Do not configure a separate `api.example.com`: it would be cross-origin and break the same-origin security model. Do not add CORS headers to work around it.

### 6. First run

Open `<origin>/setup`, enter `SETUP_TOKEN`, and create the admin account. Then create a channel, and create the first invite in `/settings` → **Invites**. The full walkthrough is under **First run in the browser** below.

## What setup and deploy do not do

- They do not manage DNS, attach a Pages custom domain, or create the Worker route. Do those in the Cloudflare dashboard.
- `pnpm run deploy` does not upload secrets or apply migrations. Run setup or the manual secret/migration commands after changing them.
- They do not seed production data. The development seed is destructive and is only for local or disposable databases.
- They do not edit source files, add per-instance source branches, or write a second config file outside the ignored `wrangler.toml`.
- They do not store secrets in command arguments, logs, the generated config, or printed URLs.

## Manual fallback (every step)

### 1. Clone and install

```bash
git clone <your-repo-url> bothy
cd bothy
corepack enable
pnpm install
```

### 2. Create local configuration

Two local files are needed and both are git-ignored:

- `.env` for setup, migrations, seed, and deploy tooling.
- `.dev.vars` for the local Worker (`wrangler dev` reads it).

```bash
cp .env.example .env
cp .env.example .dev.vars
```

Fill in non-secret values in both files:

```dotenv
SERVER_NAME=Chat
INSTANCE_SLUG=bothy
ALLOWED_ORIGIN=https://chat.example.com
```

At minimum, the deployed Worker needs `SETUP_TOKEN`, `TOTP_ENC_KEY`, and `ALLOWED_ORIGIN`. For local development, put development-only secrets in `.dev.vars`, and set `ALLOWED_ORIGIN` to the local app origin the browser actually uses (for example `http://localhost:5173`). For the deployed Worker, set secrets with Wrangler in step 6, not in `.env` or `[vars]`.

Never commit `.env` or `.dev.vars`. Both are covered by `.gitignore`.

### 3. Create the Wrangler configuration

```bash
cp wrangler.example.toml wrangler.toml
```

`wrangler.toml` is git-ignored and is the real configuration for this instance. Fill in instance-specific, non-secret values:

- The Worker name.
- `account_id` if Wrangler reports that more than one Cloudflare account is available. Keep the real ID only in this ignored file; never commit it.
- `[vars]` entries such as `SERVER_NAME`, `INSTANCE_SLUG`, `ALLOW_SELF_PASSWORD_CHANGE`, and `ALLOWED_ORIGIN`.
- A compatibility date if the example leaves it as a placeholder.
- The D1 and R2 bindings from the next section.
- The `[triggers]` cron block from the retention section.

The Wrangler config lives at the repository root and points at `apps/api/src/index.ts` as the Worker entry. Do not move it into `apps/api`.

`pnpm run setup` generates this file for you. This manual copy is the fallback and the way to inspect or hand-edit values.

### 4. Create D1, R2, and Pages

Create the database once in your own account:

```bash
pnpm wrangler d1 create bothy
```

If `INSTANCE_SLUG` is not `bothy`, use that name instead. Copy the returned `database_id` into the ignored `wrangler.toml`:

```toml
[[d1_databases]]
binding = "DB"
database_name = "bothy"
database_id = "<returned-database-id>"
migrations_dir = "migrations"
```

Create both buckets once. R2 bucket names must be lowercase, 3–63 characters, and contain only letters, digits, and hyphens:

```bash
pnpm wrangler r2 bucket create bothy-media
pnpm wrangler r2 bucket create bothy-media-preview
```

Copy both names into the binding block:

```toml
[[r2_buckets]]
binding = "MEDIA"
bucket_name = "bothy-media"
preview_bucket_name = "bothy-media-preview"
```

The `MEDIA` binding is required from M6. The preview bucket name is required by the Wrangler binding shape; it is not a second application store. `bothy-media-example` in the example file is a placeholder only. Resource IDs are instance-specific and must never be committed.

Create the Pages project once:

```bash
pnpm wrangler pages project create <pages-project> --production-branch main
```

`<pages-project>` is your project name, for example `bothy-example`. `pnpm run setup` uses `<slug>`.

### 5. Confirm the retention cron

The copied `wrangler.toml` includes the daily trigger from the example. Confirm it is present so the deployed Worker runs the retention sweep:

```toml
[triggers]
crons = ["17 3 * * *"]
```

The cron runs once a day at 03:17 UTC. It is batched at `MEDIA_RETENTION_BATCH_SIZE` (50) rows per pass, so a large backlog may take several daily runs to drain. That is expected: the sweep is idempotent and the next run continues where the last one stopped. It removes:

- Uploaded media older than `MEDIA_RETENTION_DAYS` (90) whose `deleted_at` is null and whose `kind` is not `avatar`: the R2 object is deleted and the row is marked deleted.
- Expired `login_pending` and `password_resets` rows.
- `rate_limits` rows whose window is more than one day old.
- `admin_audit` rows older than `AUDIT_RETENTION_DAYS` (180).

It never deletes accounts, channels, keys, unexpired media, avatars, or text messages. GIFs are provider-hosted and have no R2 object, so retention never touches them. If the trigger is absent, the app still works; media and old rows simply accumulate until a trigger is added. Local development does not need it.

### 6. Apply migrations and upload secrets

Apply the schema to the local D1 database used by `pnpm dev`:

```bash
pnpm db:migrate:local
```

For the deployed instance, apply the schema to the remote database:

```bash
pnpm db:migrate:remote
```

The root `db:migrate:remote` script targets the database named `bothy`. If `INSTANCE_SLUG` differs, run the explicit command and check the prompt:

```bash
pnpm wrangler d1 migrations apply <slug> --remote --config wrangler.toml
```

Wrangler prompts before applying remote migrations. Check the database name in the prompt.

Generate the required secrets:

```bash
openssl rand -base64 32   # use for SETUP_TOKEN
openssl rand -base64 32   # use for TOTP_ENC_KEY
```

Upload each one with Wrangler's interactive prompt from the repository root:

```bash
pnpm wrangler secret put SETUP_TOKEN
pnpm wrangler secret put TOTP_ENC_KEY
```

Wrangler asks for the value and stores it encrypted. The value is not passed as a command-line argument and should not be echoed into a log. `pnpm run setup` performs the same upload by writing the value to Wrangler's stdin; that is why a scripted deploy can upload secrets without exposing them.

Notes:

- `SETUP_TOKEN` gates first-run admin creation. Keep it long and random. It is only useful until the first account exists.
- `TOTP_ENC_KEY` encrypts stored TOTP secrets. **Set it once.** Changing it without a re-encryption migration makes existing TOTP secrets unreadable, so nobody can log in.
- For local development, set the same names in the ignored `.dev.vars` instead.
- Never put either secret in `[vars]` in `wrangler.toml`.

The API validates required environment values at boot and fails with a clear message when one is missing. A missing `SETUP_TOKEN` should produce an explicit startup/request error, not a 500 at login.

### 7. Optional capabilities

`KLIPY_API_KEY` enables the M7 GIF picker. `VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_KEY` enable M8 Web Push. Both capabilities are optional and hide themselves cleanly when unset.

#### GIFs (KLIPY)

Get a client key from KLIPY. Test keys allow 100 requests per hour; request production access through the KLIPY Partner Panel. Upload it from the repository root:

```bash
pnpm wrangler secret put KLIPY_API_KEY
```

For local development, put the same name in the ignored `.dev.vars` instead.

`KLIPY_API_KEY` is a **public client key**, not a confidential secret. The Worker returns it to the browser through `GET /api/config` as `gifClientKey` so the client can call `api.klipy.com` directly. `pnpm run setup` uploads it as a secret to keep the value out of the ignored `wrangler.toml`, not because it authenticates anything. Do not reuse a confidential key for it.

- Without `KLIPY_API_KEY`, `/api/config` reports `gifEnabled: false`, omits `gifProvider` and `gifClientKey`, and no GIF button, picker, or empty grid renders.
- With a key, the picker uses "Search KLIPY" as the placeholder and displays "Powered by KLIPY" attribution, as KLIPY requires.
- Absence is a clean degradation, not an error.

There is no server-side GIF route, proxy, or cache. Do not add a `/api/gifs/*` route or upload GIF media to R2. GIF URLs in message envelopes are accepted only from KLIPY's media hosts.

#### Web Push (VAPID)

Push needs a P-256 VAPID key pair and a contact subject. Generate the pair locally:

```bash
npx web-push generate-vapid-keys
```

The command prints a public and a private key. Store the private key in a password manager. Do not paste either key into a command-line argument, a shell pipeline, a committed file, or an issue. Upload the private key with Wrangler's interactive prompt:

```bash
pnpm wrangler secret put VAPID_PRIVATE_KEY
```

The public key is not a secret, but the example uploads it as a secret for symmetry; it can also be a `[vars]` entry:

```bash
pnpm wrangler secret put VAPID_PUBLIC_KEY
```

`pnpm run setup` writes `VAPID_PUBLIC_KEY` and `VAPID_SUBJECT` as vars in the generated config when present, and uploads `VAPID_PRIVATE_KEY` through stdin.

Set the contact subject as a plain var in `wrangler.toml` `[vars]`, or as a secret if you prefer:

```dotenv
VAPID_SUBJECT=mailto:admin@example.com
```

`VAPID_SUBJECT` must be a `mailto:` or `https:` URL. It is sent to the push service as the operator contact; it is not returned to members. If unset, it defaults to `mailto:admin@<ALLOWED_ORIGIN host>`.

Behavior:

- Both `VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_KEY` are required. With either missing, `/api/config` reports `pushEnabled: false`, omits `vapidPublicKey`, and `/settings` has no Notifications section.
- With both set, `/api/config` returns `pushEnabled: true` and the public `vapidPublicKey`. The public key is meant to be visible to browsers. Never expose the private key or `VAPID_SUBJECT`.
- Push requests have an empty body. The service worker shows one generic notification, using `SERVER_NAME` when it can fetch `/api/config` and "New message" otherwise. No sender, channel, message text, media, or search query is sent through push.
- iOS only delivers Web Push to an installed home-screen app. Members must install the app first, then enable notifications in `/settings`.
- Rotating the VAPID pair invalidates existing subscriptions. Members must re-enable notifications on each device. Do not rotate casually.
- Push is best effort. A failed or slow push never delays or fails the message send, and the fan-out is capped at 40 subscriptions per message.

For local development, put the same names in the ignored `.dev.vars` instead. Never put `VAPID_PRIVATE_KEY` in `[vars]`; the public key may be a var.

### 8. Typecheck, test, build, and scan

```bash
pnpm typecheck
pnpm test
pnpm build
pnpm check:repo
```

All four must pass before deploying. `pnpm build` builds the workspace, including the static web app in `apps/web/dist`. `pnpm check:repo` scans tracked files for committed instance files, private-key markers, secret-like assignments outside tests and placeholders, Cloudflare account and D1 IDs, and optional operator-specific forbidden terms from `REPO_FORBIDDEN_TERMS`. CI runs the same scan.

If a root command is unavailable in your checkout, use the package-scoped equivalents, for example:

```bash
pnpm --filter @bothy/web build
```

Do not skip a failing check to get a deployment out. Do not weaken the repository scan.

### 9. Deploy the API Worker

Authenticate Wrangler interactively first if `pnpm run setup` has not done so:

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

`pnpm run deploy` runs this step for you after building the web app. The Worker is not useful on its own until it is routed to the same hostname as the web app. The example sets `workers_dev = false` so production does not expose a second public API origin. If you need a temporary `*.workers.dev` URL before the custom domain exists, set it to `true`, test, then set it back to `false` and redeploy.

### 10. Build and deploy the static web app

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

The build copies `apps/web/public/_headers` into `apps/web/dist/_headers`. Pages applies it automatically on deploy, so the static app sends the same baseline security headers as the API plus a working app CSP. Do not add a second `_headers` file at the repository root, and do not weaken the CSP to make a shortcut work.

`<pages-project>` is your own project name, for example `bothy-example`. The output directory is `apps/web/dist`; do not deploy the repository root.

Manual fallback: create the Pages project and upload the same `apps/web/dist` directory through the Cloudflare dashboard. The result must be the same static build.

`pnpm run deploy` builds and runs both deploy steps for you. It does not create the Pages project, apply migrations, or upload secrets.

### 11. Configure same-origin routing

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

Do not configure a separate `api.example.com`. It would be cross-origin and would break the same-origin security model. Do not add CORS headers to work around it.

### 12. Verify the deployment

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

- With `KLIPY_API_KEY` set: `"gifEnabled":true`, `"gifProvider":"klipy"`, and the public `"gifClientKey"`.
- Without it: `"gifEnabled":false`; `gifProvider` and `gifClientKey` are absent.
- With both VAPID keys set: `"pushEnabled":true` and the public `"vapidPublicKey"`.
- Without them: `"pushEnabled":false`; `vapidPublicKey` is absent.
- `"joinEnabled"` is true while at least one unused, unrevoked, unexpired invite exists, and false otherwise. It publishes only that boolean, never a code.
- The VAPID private key and `VAPID_SUBJECT` are never returned.

Also confirm the static app loads at the bare origin:

```bash
curl -sSI https://chat.example.com/
```

Expected: HTTP 200 and an HTML response from Pages.

### Security headers

Check the JSON API headers with a GET request (the API does not document `HEAD`):

```bash
curl -sS -D - -o /dev/null https://chat.example.com/api/health
```

Expected: `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `X-Frame-Options: DENY`, a restrictive `Content-Security-Policy`, `Permissions-Policy: camera=(), microphone=(), geolocation=()`, and `Strict-Transport-Security: max-age=31536000; includeSubDomains`. There must be no `Access-Control-Allow-Origin` header.

Check the static app headers:

```bash
curl -sSI https://chat.example.com/
```

Expected: the same baseline, plus the app CSP that allows same-origin scripts, React inline styles, KLIPY image hosts, and client-direct `api.klipy.com` connections. If these headers are missing, the Pages build did not include `_headers`; rebuild and redeploy `apps/web/dist`.

Check a media response after sending an encrypted image or video. Use the browser's Network panel on the media request, or a throwaway cookie jar file; never paste a session cookie into a command-line argument or shell history. Expected headers: `Content-Type: application/octet-stream`, `Cache-Control: private, max-age=31536000, immutable`, `X-Content-Type-Options: nosniff`, HSTS, `Referrer-Policy: no-referrer`, frame denial, the restrictive CSP, and the closed `Permissions-Policy`.

### Retention and audit

Retention cannot be observed by waiting in a fresh deployment. Confirm the trigger in the Cloudflare dashboard under the Worker's **Settings → Triggers → Cron Triggers**, where `17 3 * * *` should appear after the Worker deploy. To exercise the scheduled handler locally, use `pnpm wrangler dev --test-scheduled` and request the scheduled test URL that Wrangler prints. The sweep must be safe to run repeatedly: a second run removes nothing new and does not touch text, accounts, channels, keys, avatars, or unexpired media.

With an admin session, confirm the audit read endpoint returns newest-first entries and caps the page. Use the browser's Network panel or an authenticated client, not a session cookie pasted into a shell command. Expected: JSON `entries` with actor, action, target, and time, never message content, keys, tokens, codes, or bodies. Entries older than 180 days are removed by the cron; the endpoint itself does not delete anything.

## First run in the browser

1. Open `https://chat.example.com/`. With no account yet, the app routes to `/setup`.
2. Enter the `SETUP_TOKEN`, choose a username, and set a password of at least 12 characters.
3. Scan the authenticator QR code or enter the secret by hand, then enter the current 6 digit code.
4. After the account is created, sign in with a **fresh** authenticator code. The setup code is already consumed.
5. The first admin login creates server key version 1 and lands on the channel list. Use the `+` button to create the first channel, then send a message from the composer. It should appear in the timeline and on any other open signed-in tab within a poll.
6. Open `/settings` → **Invites**. This section is visible only to admins. Choose a duration in hours (an integer from 1 to 24, default 24), enter a fresh 6-digit `X-TOTP-Code`, and create the invite. The one-time URL `https://chat.example.com/join#<code>` appears once with a copy button and a warning that it cannot be shown again. There is no email field and the app sends nothing; share the link yourself over a channel you trust. The list shows created and expiry times and an active, used, revoked, or expired status, but never a code.
7. `/settings` Profile details are read-only. If VAPID is configured, the Notifications section appears; enable it and accept the browser permission prompt. On iOS, install to the home screen first via Share -> Add to Home Screen, then enable notifications. A test message from another account should produce one generic notification with no message content.
8. If the browser offers it, the install banner appears once. Dismissing it is remembered, and it never blocks chat.
9. In `/settings`, choose **Export this device** and confirm. The browser downloads `bothy-export-YYYY-MM-DD.json`, an unencrypted local snapshot of this device's messages, channels, members, read state, and cached media. Check that it contains no key material, server keys, tokens, TOTP secrets, or outbox entries, and store it accordingly because anyone who opens it can read it.
10. Choose **Log out and clear this device** and confirm. Every local IndexedDB store, including the key cache, is emptied and the session is signed out. The server account and messages remain. Reopening the app asks you to log in and then unlock, which proves the local wipe and the key re-delivery path both work.
11. Return to `/settings` → **Invites**. An unused invite can be revoked from the list; revocation is immediate and a used invite cannot be revoked. With no active invite, `GET /api/config` reports `"joinEnabled":false` and `/join` shows "Joining is closed. No active invite. Ask an admin for an invite link." When `joinEnabled` is true and no fragment code is supplied, `/join` keeps the existing "Invite link missing." state. A valid `/join#<code>` link still opens the form even if a cached `joinEnabled` value is stale, because the code is validated server-side.

A second member joins with the copied invite link. `/join` reads the code from the fragment, validates it in a POST body, and asks for username, password, and authenticator. On success the member lands on `/waiting` until an open member with the key grants access. Used, revoked, and expired codes show the existing invalid state.

The invite API remains the manual fallback: `POST /api/invites` with `{ "expiresInHours": 24 }` and a fresh `X-TOTP-Code` header returns the one-time code, and `DELETE /api/invites/:id` revokes an unused invite. The UI and the API both cap the duration at 24 hours, and neither sends email.

The M11 acceptance walk must cover this sequence on a clean instance: create an invite of 1 to 24 hours from `/settings` with step-up, copy the one-time URL, confirm the list shows statuses without codes, revoke an unused invite, confirm `/join` is inactive when no invite exists, join with a valid link, and confirm expired, used, and revoked codes are rejected. It also confirms the 24 hour maximum, the absence of email, and tests for all of it. The M10 acceptance walk remains separately pending: admin, channel, invite, second member grant, message round trip, upgrade, backup, and CI scan. Record both; do not describe either milestone as verified before its walk.

## Upgrades

```bash
git pull
pnpm install
pnpm check:repo
pnpm typecheck
pnpm test
pnpm build
pnpm db:migrate:remote
pnpm run deploy
```

- Migrations are forward only. Back up first if the upgrade touches data.
- If `INSTANCE_SLUG` is not `bothy`, use `pnpm wrangler d1 migrations apply <slug> --remote --config wrangler.toml`.
- On a fresh clone, `pnpm run setup --dry-run` is a safe way to confirm `.env` and Wrangler login before upgrading. It also works on an existing instance with a `wrangler.toml`; a dry run never writes, so it does not need `--force`. `pnpm run setup` itself reapplies migrations and secrets, but refuses to overwrite an existing `wrangler.toml` unless you pass `--force`; use the explicit migration and deploy commands for a normal upgrade.
- Skip a version at your own risk. Migrations run in order.
- Nothing in the app phones home or checks for updates.

Before deploying an upgrade, verify the changelog or diff for a new migration. If you keep a custom `wrangler.toml`, compare it with `wrangler.example.toml` for new bindings, vars, or compatibility dates, but never copy a real ID or secret from the example.

## Backups

- Database: `pnpm wrangler d1 export bothy --remote --output backup.sql`. If the slug differs, name the database explicitly and keep the output path outside the repository.
- Media: the R2 buckets hold ciphertext only. Losing them loses cached media, not message text. Mirror them with `rclone` if you care.
- No keys are in the database, so a backup alone cannot read message bodies. Keep the backups anyway, or history is gone.
- A member's `/settings` export is a plaintext local copy, not a server backup. It is unencrypted and limited to what that device cached, and it excludes key material, tokens, and the outbox. Do not use it to replace D1 or R2 backups.
- A backup contains ciphertext and metadata. Treat it like the database itself, not like a plaintext archive.
- Restoring into a fresh account works. Point the bindings at the new resources, apply migrations, set secrets, and deploy. The daily retention cron resumes on the restored data; it will not resurrect purged media. Walk the restore on a second clean instance before relying on it.

## Troubleshooting

| Symptom | Likely cause | Fix |
| --- | --- | --- |
| `pnpm run setup` says Wrangler is not logged in | No Wrangler session | Run `pnpm wrangler login` interactively, then rerun `pnpm run setup` |
| `pnpm run setup` refuses because `.env` is incomplete | A required value is missing or malformed | Fill `SETUP_TOKEN`, `TOTP_ENC_KEY`, and `ALLOWED_ORIGIN` in `.env`; never pass a secret as an argument |
| `pnpm run setup` says a resource name exists in another account | The slug collides with resources outside this account, or Wrangler is pointed at the wrong account | Choose a different `INSTANCE_SLUG` in `.env`, or log in to the intended account and rerun |
| Wrangler reports multiple accounts | The account cannot be chosen implicitly | Select the account in Wrangler's login/config or set `account_id` in the ignored `wrangler.toml`; never commit it |
| `pnpm run setup` refuses to overwrite `wrangler.toml` | An existing file is present and `--force` was not passed | Inspect the file. Rerun with `--force` only if you want it regenerated from `.env` |
| `pnpm run deploy` cannot find configuration | Setup did not run or `wrangler.toml` is missing | Run `pnpm run setup` (or the manual config steps) and retry |
| `pnpm run deploy` succeeds but secrets are stale | Deploy deliberately does not upload secrets | Rerun `pnpm run setup`, or upload the changed secret with `wrangler secret put` |
| Worker fails at boot with a missing-value error | `SETUP_TOKEN`, `TOTP_ENC_KEY`, or `ALLOWED_ORIGIN` is absent | Upload the secret with `wrangler secret put`, set the var, redeploy |
| `/api/health` returns 404 on the custom domain | No Worker route for `/api/*`, or the route points at the wrong Worker | Add or correct the route under the Worker's triggers |
| `/` returns the Worker or a 404 | Pages custom domain is missing or the route is too broad | Attach `chat.example.com` to Pages; restrict the Worker route to `/api/*` |
| Pages serves the app but `/api/*` returns HTML | `/api/*` is falling through to Pages | Fix route precedence and confirm the Worker is deployed |
| `/api/config` shows `Chat` instead of your `SERVER_NAME` | `.env` changed but the generated config or Worker was not redeployed | Regenerate or edit `wrangler.toml`, then `pnpm run deploy` |
| The GIF button or picker appears when you did not configure GIFs | `gifEnabled` came from a key still present in the Worker env | Remove `KLIPY_API_KEY` from the secrets/vars, redeploy, and confirm `"gifEnabled":false` |
| The Notifications section never appears | `VAPID_PUBLIC_KEY` or `VAPID_PRIVATE_KEY` is missing or malformed, or the Worker was not redeployed | Set both keys, redeploy, and confirm `/api/config` returns `"pushEnabled":true` and `"vapidPublicKey"` |
| `pnpm check:repo` fails in CI | A tracked file contains a secret, a real ID, or a forbidden term | Remove it from the tracked file, rotate any real secret, and keep placeholders or test fixtures only. Do not weaken the scan. Set `REPO_FORBIDDEN_TERMS` only in the environment, never as a committed value |
| `pnpm db:migrate:local` says the D1 binding is missing | The `[[d1_databases]]` block is missing, commented, or still has placeholder IDs | Fill in the real `database_name` and `database_id`, rerun |
| Migrations apply to the wrong database | `database_name` or `INSTANCE_SLUG` does not match the intended D1 database | Check `wrangler.toml` and the Wrangler prompt, then rerun against the correct name |
| Seed refuses to run remotely | `--yes` was omitted | Use `pnpm seed -- --remote --yes` only on a database you can destroy |
| Setup says "Setup already complete" | An account already exists | Use `/login`; bootstrap is single use |
| Login says the code is wrong right after setup or join | The setup or join flow consumed that TOTP step | Wait for the next code and try again |
| The Invites section does not appear in `/settings` | The signed-in account is a member, not an admin | Sign in as an admin; the section is hidden for members |
| Invite creation rejects the duration | The value is not an integer from 1 to 24 | Use whole hours between 1 and 24; the default is 24 |
| `/join` says "Joining is closed" | `GET /api/config` reports `joinEnabled:false`, so no unused, unrevoked, unexpired invite exists | Create an invite in `/settings` → **Invites** and share the one-time link |
| An invite link says it is no longer valid | The code was used, revoked, or has expired (24 hours maximum) | Ask an admin to create a new invite; codes are single use |
| The invite list shows no code or URL | Codes are shown once at creation and stored only as hashes | Create a new invite if the link was lost; old codes cannot be recovered |
| A valid invite link shows the form even when the join page looked closed | The cached `joinEnabled` value was stale | This is expected; a valid code is validated server-side and still joins |
| The waiting screen never clears | No open member with a server key is granting access | Ask an existing member to open the app |
| The app asks to unlock after a reload | This device no longer holds the opened server key | Enter the password; TOTP is not needed while the session is valid |
| GIF search stops working after some requests | A KLIPY test key is limited to 100 requests per hour | Request production access through the KLIPY Partner Panel, or use a production key |
| GIFs fail to render while text still works | The browser cannot reach KLIPY's media hosts, or the provider removed the GIF | Check the network; GIFs are hotlinked and are not cached or re-hosted by Bothy |
| Enabling notifications says permission denied | The browser has blocked notifications for the origin | Allow notifications in the site settings, reload, and enable again |
| iOS shows no notification toggle | The app is not installed to the home screen | Use Share -> Add to Home Screen, open the installed app, then enable notifications in `/settings` |
| A device stops receiving notifications | The push subscription expired or was removed by the provider | Disable and re-enable notifications in `/settings`; the Worker deletes 404/410 subscriptions on the next fan-out |
| Push fails for every device | The VAPID public and private keys do not match, or one is malformed | Regenerate the pair with `npx web-push generate-vapid-keys`, redeploy both, and re-enable notifications on each device |
| Notifications stopped after a redeploy | The VAPID pair was rotated, which invalidates existing subscriptions | Re-enable notifications on each device; rotate VAPID keys only deliberately |
| Notifications arrive with no message content | This is by design: push has an empty payload | Open the app to decrypt and read the message; never add content to push |
| Security headers are missing on the static app | `apps/web/public/_headers` was not copied into the build, or Pages was not redeployed | Rebuild `apps/web/dist`, confirm `_headers` exists there, and redeploy the Pages project |
| Media responses lack HSTS or the restrictive CSP | The Worker was not redeployed after the M9 header change | Redeploy the Worker and recheck a media response |
| Old media is never purged | The `[triggers]` cron block is missing from `wrangler.toml`, or the Worker was not redeployed | Confirm the active `[triggers] crons = ["17 3 * * *"]` block from `wrangler.example.toml` is present, redeploy, and confirm the trigger under the Worker's Settings → Triggers |
| The retention sweep seems to remove only some rows | The pass is batched at 50 rows by design | Wait for the next daily run; do not raise the batch size without checking the CPU budget |
| Export does not download | The browser blocked the object URL or the click | Allow downloads for the origin and try again; the file is generated locally and never uploaded |
| Export file contains no media | This device never cached those blobs, or they were already cleared | Export only includes media cached locally; the server still holds unexpired encrypted blobs |
| Clear-device logs out but data reappears | The app was reopened from a different browser profile or storage partition | Clear that profile too; clear-device only wipes the current origin's IndexedDB |
| `pnpm install --frozen-lockfile` fails in CI | `pnpm-lock.yaml` is missing or out of date | Run `pnpm install` locally and commit the lockfile |

## Secret handling

- `pnpm run setup` reads secrets from the git-ignored `.env` and writes them to `wrangler secret put` on stdin. It must never print them, put them in argv, or write them into `wrangler.toml`, the printed URLs, or an error message. `--dry-run` prints actions only.
- The manual path uses interactive `wrangler secret put`; never pass a secret as a command-line argument or pipe it in a way that lands in shell history or CI logs.
- Never commit `.env`, `.dev.vars`, `wrangler.toml`, resource IDs, or any secret.
- Never print secret values in deployment output, screenshots, issues, or documentation.
- `pnpm check:repo` and CI fail on tracked instance files, obvious private-key markers, secret-like assignments outside tests and placeholders, and Cloudflare account or D1 IDs. Optional operator-specific forbidden terms come from `REPO_FORBIDDEN_TERMS`. A real secret that reaches a tracked file must be rotated, not just deleted.
- CI has read-only repository permissions and no Cloudflare credentials. Deployment is manual; there is no deployment job in CI.
- If a secret leaks, treat the instance as compromised: rotate it, redeploy, and review access. `TOTP_ENC_KEY` is special; changing it requires a planned re-encryption migration.
- `KLIPY_API_KEY` is the exception to the usual secret rule: it is a public client key served through `/api/config`. Rotating it only breaks GIF search until the new value is deployed; it cannot expose messages or accounts.
- `VAPID_PRIVATE_KEY` is a server secret. Upload it through stdin or the interactive prompt, never as an argument, and never return it from an endpoint. The matching `VAPID_PUBLIC_KEY` is public by design. Rotating the pair invalidates every existing push subscription, so members must re-enable notifications.
- The seed's key-like values are random placeholders, not real crypto. They are not production secrets, but they must never be used as if they were real key material.
- A local export is **not encrypted**. It contains decrypted messages and cached media for the exporting account, so treat the download like the device itself. Do not upload it to a shared drive, paste it into a ticket, or send it through chat. The export excludes key material, server keys, tokens, TOTP secrets, and the outbox.

## Optional edge rules (WAF and rate limiting)

The Worker enforces same-origin checks, method and content-type allowlists, body caps, auth, roles, step-up TOTP, rate limits, and audit rows by itself. Cloudflare WAF, bot, geo, and rate-limiting rules are optional outer layers on your own account. They do not replace the Worker controls: a stolen session passes the WAF.

- **Rate limiting.** The Worker already limits every route, with 429 plus `Retry-After`. A Cloudflare rate-limiting rule is useful only if the instance attracts attention; tune it to your expected traffic so normal polling is not blocked.
- **WAF and bot rules.** Managed rules and bot fight mode are reasonable. Test that they do not block the Pages assets or the `/api/*` Worker route.
- **Geo restriction.** A WAF rule can allow only your country. Country lookup is IP based, so a member on a VPN may look foreign. The app has no country logic.
- **Access.** Do not put Cloudflare Access in front of Pages; it breaks the app's own login. Protect the Cloudflare account itself with strong credentials and MFA instead.

Document any rule you add. A rule that silently blocks `/api/*` looks like an app outage.

## After M11

M11 adds the admin invite screen and join gate. `/settings` has an **Invites** section visible only to admins: create with a duration in hours (integer 1–24, default 24) and a fresh 6-digit `X-TOTP-Code`, then copy the one-time `https://<origin>/join#<code>` URL. The list shows created and expiry times and an active, used, revoked, or expired status, without codes. An unused invite can be revoked. `POST /api/invites` takes `expiresInHours` (1–24, default 24), the old day constants are gone, and codes remain single-use, hash-only, and fragment-only. `GET /api/config` publishes `joinEnabled`, true while at least one active invite exists; `/join` shows an inactive card when it is false, while a valid code still joins even if the cached flag is stale. There is no email. Admin member management, admin settings, audit, avatar, and self-password-change UI remain out of scope. M11 verification is pending until typecheck, tests, build, and the deployed walk are recorded.

M10 adds the self-hosting path: `pnpm run setup` provisions or reuses D1, both R2 buckets, and Pages; generates the ignored `wrangler.toml`; migrates; and uploads secrets through stdin. `pnpm run deploy` builds and deploys the Worker and Pages app. `pnpm check:repo` and CI scan for committed instance files, secret material, and hardcoded Cloudflare IDs. Capability flags hide GIFs and push cleanly when their keys are absent, branding comes from `SERVER_NAME` through `/api/config`, and the PWA manifest keeps a neutral `Bothy` fallback. The clean-instance acceptance walk and final verification remain pending, so treat M10 as in progress.

M9 remains the hardening and retention layer: every Worker JSON response is `no-store` and `nosniff`, every response carries HSTS, `Referrer-Policy: no-referrer`, frame denial, a restrictive CSP, and a closed `Permissions-Policy`; Pages ships its own CSP through `_headers`. A daily cron at 03:17 UTC purges uploaded media older than 90 days in batches of 50, plus expired login and reset rows, old rate-limit windows, and audit rows older than 180 days. It never deletes text, accounts, channels, keys, avatars, or unexpired media. `/settings` can export this device's local data as unencrypted JSON or log out and clear the device without deleting the server account.

M8 remains the PWA and push path: the installable app shell, the dismissible install prompt, the `/settings` Notifications section, and VAPID Web Push with an empty payload. Push requests carry no content; the service worker shows one generic notification, and the message is read only after the app opens and decrypts it. There is no AES-GCM and no notification preview.

M7 remains the GIF path: search and trending go from the browser to `api.klipy.com` with the public client key from `/api/config`; the chosen GIF is carried in the normally encrypted message envelope as `kind: "gif"` metadata. Recipients load the GIF directly from KLIPY's static hosts. There is no server proxy, cache, download, re-upload, encryption, or R2 row for GIF media.

M6 remains the encrypted attachment path: client-side downscaling and thumbnails, per-file XChaCha20-Poly1305 encryption, `POST /api/media` and `GET /api/media/:id` on R2, inline image/video rendering, over-cap handling, and the expired-media placeholder.

The admin **Invites** UI exists in M11. The admin member management UI (promote, remove, reset), the admin settings and audit UI, the avatar UI, and the self-password-change UI are still not implemented. `/settings` carries read-only Profile details, per-device notifications, the Invites section for admins, the local export, logout, and clear-device. GIFs remain the one exception to end-to-end attachment privacy: KLIPY sees member IPs and GIF requests, and GIF media is not stored by Bothy.
