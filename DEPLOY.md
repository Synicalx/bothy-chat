# Deploying Bothy (M8 PWA and Web Push)

This is the fresh-clone deployment path for the **M8 PWA and Web Push** milestone. It deploys the static web app to Cloudflare Pages and the API Worker to Cloudflare Workers, with `/api/*` served from the same origin. It also creates the D1 database and R2 bucket, applies the initial schema, and optionally loads the development seed.

M7 GIFs are complete and pushed. The Worker has the auth, invite, reset, key-delivery, channels, sync, message-send, media-upload/download, and push-subscription API. The browser has real setup, join, login, unlock, waiting, and reset screens, key grants and rotation, the channel sidebar and mobile drawer, admin channel management, unread badges, the decrypted timeline, a working composer with a plaintext outbox, retry, and rotation recovery, encrypted inline images and video, and the client-direct KLIPY GIF picker. M8 adds the installable PWA, the install prompt, a `/settings` screen with read-only Profile details and per-device notification opt-in, and VAPID Web Push. M8 is implemented and covered by automated tests; manual install and notification checks still need a deployed instance with VAPID keys. Retention, exports, and the admin settings/invite/member UI are later milestones.

GIFs are a deliberate privacy exception. The browser calls `api.klipy.com` directly for search and loads GIF media directly from KLIPY's static hosts. The Worker never proxies, caches, downloads, re-uploads, encrypts, or stores GIF media on R2. KLIPY sees each member's IP address and their search and GIF requests, and recipients contact KLIPY directly when rendering a GIF. Uploaded images and video remain end-to-end encrypted.

Push is different again: the Worker sends an empty Web Push request with no payload, so no sender, channel, message text, media, or search query leaves in a notification. The service worker shows one generic notification. Push is not end-to-end encrypted content; it is a wake-up signal. iOS requires installing the PWA to the home screen before notifications work.

All steps below are manual. The `pnpm setup` and `pnpm deploy` helper scripts described in the project design do not exist yet; they are a later milestone. Do not invent or substitute undocumented scripts.

## What you need

- Node.js 26.15.0 or later.
- pnpm, via Corepack (`corepack enable`) or a normal pnpm install.
- A Cloudflare account. The free tier is enough.
- A Cloudflare zone and a hostname for the instance. Examples use `chat.example.com`; replace it everywhere with your own.
- A D1 database. The free tier is enough.
- An R2 bucket for encrypted media blobs. The free tier is enough.
- Optional: a KLIPY API key for the GIF picker. Test keys allow 100 requests per hour; request production access through the KLIPY Partner Panel.
- Optional: a VAPID key pair for Web Push. Generate one with `npx web-push generate-vapid-keys`; both keys are required to enable push.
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

### Bindings now

The API needs D1. Media upload and download use R2, so the copied `wrangler.toml` has active `[[d1_databases]]` and `[[r2_buckets]]` blocks. Fill in:

- `binding = "DB"` — the binding name the Worker code expects.
- `database_name` — `bothy` by default, or your `INSTANCE_SLUG`.
- `database_id` — from the create command below.
- `migrations_dir = "migrations"`.
- `binding = "MEDIA"` — the R2 binding the Worker code expects. Keep this name.
- `bucket_name` and `preview_bucket_name` — the bucket you create below and its preview bucket.

Create the database once in your own account:

```bash
pnpm wrangler d1 create bothy
```

Copy the returned `database_id` into the ignored `wrangler.toml`. If `INSTANCE_SLUG` is not `bothy`, use that name and replace `bothy` in the root `db:migrate:*` scripts; the seed script reads `INSTANCE_SLUG` from the environment.

Create the media bucket once in your own account. R2 bucket names must be lowercase, 3–63 characters, and contain only letters, digits, and hyphens:

```bash
pnpm wrangler r2 bucket create bothy-media
pnpm wrangler r2 bucket create bothy-media-preview
```

Copy the two bucket names into the `[[r2_buckets]]` block. The `bothy-media-example` names in the example file are placeholders only.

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

All seeded key material is random placeholder data, not real crypto. The sealed keys are shape-valid `0x02` hybrid seal blobs but cannot be opened, and the seeded accounts cannot log in. The seed exists to exercise the schema and query layer. Real accounts come from the setup and join screens.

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

- `SETUP_TOKEN` gates first-run admin creation. Keep it long and random. It is only useful until the first account exists.
- `TOTP_ENC_KEY` encrypts stored TOTP secrets. **Set it once.** Changing it without a re-encryption migration makes existing TOTP secrets unreadable, so nobody can log in.
- For local development, set the same names in the ignored `.dev.vars` instead.
- Never put either secret in `[vars]` in `wrangler.toml`.

The API validates required environment values at boot and fails with a clear message when one is missing. A missing `SETUP_TOKEN` should produce an explicit startup/request error, not a 500 at login.

### Optional capabilities

`KLIPY_API_KEY` enables the M7 GIF picker. `VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_KEY` enable M8 Web Push. Both capabilities are optional and hide themselves cleanly when unset.

To enable GIFs, get a key from KLIPY. Test keys allow 100 requests per hour; request production access through the KLIPY Partner Panel. Set it from the repository root:

```bash
pnpm wrangler secret put KLIPY_API_KEY
```

For local development, put the same name in the ignored `.dev.vars` instead.

`KLIPY_API_KEY` is a **public client key**, not a confidential secret. The Worker returns it to the browser through `GET /api/config` as `gifClientKey` so the client can call `api.klipy.com` directly. Because it is public, a `[vars]` entry is also acceptable; the example uses `wrangler secret put` to keep the value out of the ignored `wrangler.toml`. Do not reuse a confidential key for it.

- Without `KLIPY_API_KEY`, `/api/config` reports `gifEnabled: false`, omits `gifProvider` and `gifClientKey`, and the GIF button and picker do not render.
- With a key, the picker uses "Search KLIPY" as the placeholder and displays "Powered by KLIPY" attribution, as KLIPY requires.
- Absence is a clean degradation, not an error.

There is no server-side GIF route, proxy, or cache. Do not add a `/api/gifs/*` route or upload GIF media to R2. GIF URLs in message envelopes are accepted only from KLIPY's media hosts.

#### Web Push (VAPID)

Push needs a P-256 VAPID key pair and a contact subject. Generate the pair locally:

```bash
npx web-push generate-vapid-keys
```

The command prints a public and a private key. Store the private key in a password manager. Do not paste either key into a command-line argument, a shell pipeline, a committed file, or an issue. Upload the private key with Wrangler's interactive prompt from the repository root:

```bash
pnpm wrangler secret put VAPID_PRIVATE_KEY
```

The public key is not a secret, but the example also uploads it as a secret for symmetry:

```bash
pnpm wrangler secret put VAPID_PUBLIC_KEY
```

Set the contact subject as a plain var in `wrangler.toml` `[vars]`, or as a secret if you prefer:

```dotenv
VAPID_SUBJECT=mailto:admin@example.com
```

`VAPID_SUBJECT` must be a `mailto:` or `https:` URL. It is sent to the push service as the operator contact; it is not returned to members. If unset, it defaults to `mailto:admin@<ALLOWED_ORIGIN host>`.

Behavior:

- Both `VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_KEY` are required. With either missing, `/api/config` reports `pushEnabled: false`, omits `vapidPublicKey`, and `/settings` has no Notifications section.
- With both set, `/api/config` returns `pushEnabled: true` and the public `vapidPublicKey`. The public key is meant to be visible to browsers. Never expose the private key or `VAPID_SUBJECT`.
- Push requests have an empty body. The service worker shows one generic notification, using `SERVER_NAME` when it can fetch `/api/config` and "New message" otherwise. No sender, channel, message text, media, or search query is sent through push.
- iOS only delivers Web Push to an installed home-screen app. Members must install Bothy first, then enable notifications in `/settings`.
- Rotating the VAPID pair invalidates existing subscriptions. Members must re-enable notifications on each device. Do not rotate casually.
- Push is best effort. A failed or slow push never delays or fails the message send, and the fan-out is capped at 40 subscriptions per message.

For local development, put the same names in the ignored `.dev.vars` instead. Never put `VAPID_PRIVATE_KEY` in `[vars]`; the public key may be a var, but the example keeps both keys out of the ignored `wrangler.toml`.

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

Expected: HTTP 200 with JSON containing the `SERVER_NAME` you configured (for example `"serverName":"Chat"`) and capability flags. `/api/config` exposes only public branding and capability information, never secrets. With `KLIPY_API_KEY` set, it also returns `"gifEnabled":true`, `"gifProvider":"klipy"`, and the public `"gifClientKey"`. The client key is visible to every browser by design; it is not a server secret. With both VAPID keys set, it returns `"pushEnabled":true` and the public `"vapidPublicKey"`. The VAPID private key and `VAPID_SUBJECT` are never returned.

Also confirm the static app loads at the bare origin:

```bash
curl -sSI https://chat.example.com/
```

Expected: HTTP 200 and an HTML response from Pages.

### First run in the browser

1. Open `https://chat.example.com/`. With no account yet, the app routes to `/setup`.
2. Enter the `SETUP_TOKEN`, choose a username, and set a password of at least 12 characters.
3. Scan the authenticator QR code or enter the secret by hand, then enter the current 6 digit code.
4. After the account is created, sign in with a **fresh** authenticator code. The setup code is already consumed.
5. The first admin login creates server key version 1 and lands on the channel list. Use the `+` button to create the first channel, then send a message from the composer. It should appear in the timeline and on any other open signed-in tab within a poll.
6. If you reload in a new tab, the cached key is used. A cleared device shows the unlock screen and asks for the password only.
7. Open `/settings`. Profile details are read-only. If VAPID is configured, the Notifications section appears; enable it and accept the browser permission prompt. On iOS, install to the home screen first via Share -> Add to Home Screen, then enable notifications. A test message from another account should produce one generic notification with no message content.
8. If the browser offers it, the install banner appears once. Dismissing it is remembered, and it never blocks chat.

A second member needs an invite. The invite API exists, but the admin invite UI arrives with the later admin screens. Until then, create an invite with `POST /api/invites` and a fresh `X-TOTP-Code` header, then open the returned `/join#<code>` link. The new member waits on the waiting screen until an open member with the key lets them in.

Text and encrypted media messaging work in M6. M7 adds a client-direct GIF picker when `KLIPY_API_KEY` is set. GIFs are hotlinked from KLIPY, not stored or end-to-end encrypted by Bothy, and every member's browser contacts KLIPY directly to display them. With no key, the GIF button stays hidden. A media blob missing from R2, or purged later by retention, renders an "expired" placeholder while the message text stays visible.

M8 makes the app installable and adds `/settings`. With VAPID configured, each device can opt into push from `/settings`; notifications are generic and contain no message content. On iOS, install the app to the home screen first. Without VAPID, the Notifications section is absent and the rest of the app works normally.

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
| Setup says "Setup already complete" | An account already exists | Use `/login`; bootstrap is single use |
| Login says the code is wrong right after setup or join | The setup or join flow consumed that TOTP step | Wait for the next code and try again |
| The waiting screen never clears | No open member with a server key is granting access | Ask an existing member to open the app |
| The app asks to unlock after a reload | This device no longer holds the opened server key | Enter the password; TOTP is not needed while the session is valid |
| The GIF button or picker never appears | `KLIPY_API_KEY` is not set on the deployed Worker, or the Worker was not redeployed after setting it | Set the value with `wrangler secret put`, redeploy, and confirm `/api/config` returns `"gifEnabled":true` |
| GIF search stops working after some requests | A KLIPY test key is limited to 100 requests per hour | Request production access through the KLIPY Partner Panel, or use a production key |
| GIFs fail to render while text still works | The browser cannot reach KLIPY's media hosts, or the provider removed the GIF | Check the network; GIFs are hotlinked and are not cached or re-hosted by Bothy |
| The Notifications section never appears | `VAPID_PUBLIC_KEY` or `VAPID_PRIVATE_KEY` is missing or malformed, or the Worker was not redeployed | Set both keys, redeploy, and confirm `/api/config` returns `"pushEnabled":true` and `"vapidPublicKey"` |
| Enabling notifications says permission denied | The browser has blocked notifications for the origin | Allow notifications in the site settings, reload, and enable again |
| iOS shows no notification toggle | The app is not installed to the home screen | Use Share -> Add to Home Screen, open the installed app, then enable notifications in `/settings` |
| A device stops receiving notifications | The push subscription expired or was removed by the provider | Disable and re-enable notifications in `/settings`; the Worker deletes 404/410 subscriptions on the next fan-out |
| Push works for some members but not others | Some devices have stale subscriptions, or push is disabled on that device | Check `/settings` per device; re-enable notifications; confirm both VAPID keys are deployed |
| Push fails for every device | The VAPID public and private keys do not match, or one is malformed | Regenerate the pair with `npx web-push generate-vapid-keys`, redeploy both, and re-enable notifications on each device |
| Notifications stopped after a redeploy | The VAPID pair was rotated, which invalidates existing subscriptions | Re-enable notifications on each device; rotate VAPID keys only deliberately |
| Notifications arrive with no message content | This is by design: push has an empty payload | Open the app to decrypt and read the message; never add content to push |
| `pnpm install --frozen-lockfile` fails in CI | `pnpm-lock.yaml` is missing or out of date | Run `pnpm install` locally and commit the lockfile |

## Secret handling

- Use interactive `wrangler secret put`; never pass a secret as a command-line argument or pipe it in a way that lands in shell history or CI logs.
- Never commit `.env`, `.dev.vars`, `wrangler.toml`, resource IDs, or any secret.
- Never print secret values in deployment output, screenshots, issues, or documentation.
- CI has read-only repository permissions and no Cloudflare credentials. Deployment is manual.
- If a secret leaks, treat the instance as compromised: rotate it, redeploy, and review access. `TOTP_ENC_KEY` is special; changing it requires a planned re-encryption migration.
- `KLIPY_API_KEY` is the exception to the usual secret rule: it is a public client key served through `/api/config`. Rotating it only breaks GIF search until the new value is deployed; it cannot expose messages or accounts.
- `VAPID_PRIVATE_KEY` is a server secret. Upload it with the interactive prompt, never as an argument, and never return it from an endpoint. The matching `VAPID_PUBLIC_KEY` is public by design. Rotating the pair invalidates every existing push subscription, so members must re-enable notifications.
- The seed's key-like values are random placeholders, not real crypto. They are not production secrets, but they must never be used as if they were real key material.

## After M8

M8 adds the installable PWA, the install prompt, the `/settings` screen with read-only Profile details and per-device notification opt-in, and VAPID Web Push. Push requests carry no payload: the Worker sends an empty request, the service worker shows one generic notification, and the message content is read only after the app opens and decrypts it. There is no AES-GCM and no notification preview.

M7 remains the GIF path: search and trending go from the browser to `api.klipy.com` with the public client key from `/api/config`; the chosen GIF is carried in the normally encrypted message envelope as `kind: "gif"` metadata. Recipients load the GIF directly from KLIPY's static hosts. There is no server proxy, cache, download, re-upload, encryption, or R2 row for GIF media.

M6 remains the encrypted attachment path: client-side downscaling and thumbnails, per-file XChaCha20-Poly1305 encryption, `POST /api/media` and `GET /api/media/:id` on R2, inline image/video rendering, over-cap handling, and the expired-media placeholder.

Later milestones add hardening and retention (M9) and the optional setup/deploy scripts (M10). Until then, the honest state is: a tested JSON API, real encrypted onboarding and key delivery, channels you can create and read, encrypted text and media messages you can send and receive, an optional client-direct GIF picker, an installable PWA with generic Web Push, and no server-side plaintext or media access. GIFs are the one exception to end-to-end attachment privacy: KLIPY sees member IPs and GIF requests, and GIF media is not stored by Bothy.
