# Bothy

Bothy is a private chat server for a small group. Many accounts, many channels, one server. Text and uploaded media are end-to-end encrypted; GIFs are hotlinked from KLIPY as a deliberate exception. It runs as a PWA on Cloudflare's free tier. It is closer to a small private Discord than a two-person IRC: a channel list, a member list, and invites by code. No presence, no calls, no open signup.

Bothy is also re-deployable. Anyone can clone this repository, point it at their own Cloudflare account, fill in one `.env`, and run their own independent server. The application code is the same for everyone; only configuration differs. A fresh clone provisions and deploys with `pnpm run setup` and `pnpm run deploy`, and every automated step has a manual fallback in [DEPLOY.md](DEPLOY.md).

## Status: M11 Admin Invites UI and Join Gating

M7 GIFs are complete and pushed (`aec6635`), with CI green. M8 PWA and Web Push is complete and pushed (`025078e`), with CI green; manual install and notification checks on real iOS and Android devices still need a deployed instance with VAPID keys. M9 hardening, retention, and local data controls is complete and pushed (`c470154`); automated tests pass, and CI confirmation plus the deployed acceptance walk (header scan, cron trigger, real-device export/clear) are still pending. M10 Self-Hosting, Packaging, and Final Deploy Docs is done and pushed (`38fab15`), with a follow-up CSP fix (`786e11e`) that allows `'wasm-unsafe-eval'` so client Argon2id and libsodium work; the clean-instance acceptance walk is still pending. The current milestone is **M11 Admin Invites UI and Join Gating**, implemented and awaiting final verification.

M11 adds the admin invite screen and the join gate. Automated tests, typecheck, build, and the deployed acceptance walk still need to be recorded before M11 is called done.

What M11 adds:

- `/settings` gets an **Invites** section, visible only to admins. The create form takes a duration in hours (integer 1–24, default 24) and a fresh 6-digit `X-TOTP-Code`. There is no email field and no sending step.
- On success, the one-time URL `https://<origin>/join#<code>` is shown once with a copy button and a warning that it cannot be shown again. The list below shows created and expiry times and an active, used, revoked, or expired status, without codes. Unused invites can be revoked.
- `POST /api/invites` now takes `{ expiresInHours?: number }` (1–24, default 24), not days. `INVITE_TTL_HOURS=24`, `INVITE_MIN_HOURS=1`, and `INVITE_MAX_HOURS=24` replace the old day constants. Invite codes remain single-use, stored only as hashes, and delivered only as fragment links.
- `/api/config` adds `joinEnabled: boolean`, true while at least one unused, unrevoked, unexpired invite exists. This is a deliberate small metadata disclosure so `/join` can show an inactive card instead of a dead form.
- With no fragment code, `/join` shows "Joining is closed. No active invite. Ask an admin for an invite link." when `joinEnabled` is false, and the existing "Invite link missing." state when it is true. A supplied code is still validated normally, so a valid link joins even if the cached flag is stale; used, revoked, and expired codes show the existing invalid state.
- Admin member management (promote, remove, reset), the admin settings and audit UI, the avatar UI, and the self-password-change UI remain absent.

What M10 adds:

- `scripts/setup.ts`, run as `pnpm run setup`, is the provisioning and configuration path. It loads `.env`, requires `SETUP_TOKEN`, `TOTP_ENC_KEY`, and `ALLOWED_ORIGIN`, and reads optional `INSTANCE_SLUG` (default `bothy`), `SERVER_NAME` (default `Chat`), `ALLOW_SELF_PASSWORD_CHANGE` (default `false`), `KLIPY_API_KEY`, `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, and `VAPID_SUBJECT`.
- `pnpm run setup` checks Wrangler login, then idempotently creates or reuses the D1 database `<slug>`, the R2 buckets `<slug>-media` and `<slug>-media-preview`, and the Pages project `<slug>`. It writes the git-ignored `wrangler.toml` from `wrangler.example.toml` with the real IDs, buckets, vars, and active retention cron, and no secrets. It applies remote migrations and uploads `SETUP_TOKEN`, `TOTP_ENC_KEY`, optional `KLIPY_API_KEY`, and optional `VAPID_PRIVATE_KEY` through `wrangler secret put` stdin. Secrets never appear in arguments, logs, or generated files. It prints the app origin and `<origin>/setup`.
- `pnpm run setup --dry-run` validates `.env` and Wrangler login and prints the intended actions without creating, changing, migrating, or uploading anything. `pnpm run setup --force` overwrites an existing `wrangler.toml`; without it, setup refuses to overwrite an existing generated file and exits.
- `scripts/deploy.ts`, run as `pnpm run deploy`, builds the web app, deploys the API Worker, deploys the Pages project, and prints the app and setup URLs. It does not upload secrets or apply migrations.
- `pnpm check:repo` scans tracked files for committed instance files (`.env`, `.dev.vars`, `wrangler.toml`), obvious private-key material, secret assignments outside tests and placeholders, Cloudflare account and D1 IDs, and optional operator-specific forbidden terms from `REPO_FORBIDDEN_TERMS`. CI runs the same scan.
- The M10 audit covers capability flags and branding end to end. `gifEnabled` false removes the GIF button, picker, and empty grid; `pushEnabled` false removes the Notifications section. Both are true only when their public keys are present. `SERVER_NAME` from `/api/config` brands the setup, join, login, reset, unlock, waiting, chat, sidebar, and settings screens and the push notification title. The PWA manifest may use the neutral `Bothy` fallback because the manifest is built before runtime config is available.
- Attaching the custom domain to Pages and the `/api/*` Worker route is still a one-time Cloudflare dashboard step, documented in [DEPLOY.md](DEPLOY.md). The scripts provision and deploy resources, not DNS or route wiring.

What M9 adds:

- Security headers on every Worker response: JSON keeps `Cache-Control: no-store`, and all responses send `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `X-Frame-Options: DENY`, a restrictive `Content-Security-Policy`, `Permissions-Policy: camera=(), microphone=(), geolocation=()`, and `Strict-Transport-Security: max-age=31536000; includeSubDomains`. Media downloads keep `Cache-Control: private, max-age=31536000, immutable` and `Content-Type: application/octet-stream`.
- A Pages `_headers` file (`apps/web/public/_headers`) with the same baseline plus the app CSP: same-origin scripts and fonts, inline styles for React, KLIPY image hosts, client-direct `api.klipy.com` connections, blob media, and frame denial.
- A daily retention cron (`17 3 * * *`) is enabled in `wrangler.example.toml`, so it is copied into `wrangler.toml`. It runs batched, `MEDIA_RETENTION_BATCH_SIZE` (50) rows per pass, and the next run continues if a pass does not drain everything.
- Media retention: uploaded media older than `MEDIA_RETENTION_DAYS` (90) with `deleted_at IS NULL` and `kind != 'avatar'` is removed from R2 and marked deleted. Avatars are never purged, and text messages are never deleted.
- The same cron removes expired `login_pending` and `password_resets` rows, `rate_limits` windows older than one day, and `admin_audit` rows older than `AUDIT_RETENTION_DAYS` (180).
- `/settings` adds a local export: one unencrypted JSON file with this device's messages, channels, members, read state, and cached media (base64), plus `exportedAt`, `schemaVersion`, `serverName`, and `username`. It excludes key material, server keys, tokens, TOTP secrets, and the outbox. The confirmation says the file is unencrypted.
- `/settings` adds "Log out and clear this device": a confirmation, a wipe of every IndexedDB store including the key cache, then logout. The server account is not deleted and the static service-worker precache is untouched.
- Removal and reset are end-to-end: removal disables the account, drops sessions, deletes push subscriptions, and sets rotation pending; reset replaces credentials and keys, deletes seals and push subscriptions, drops sessions, and history returns through normal grants.
- The rate-limit acceptance check is 429 with `Retry-After` per policy, not a load test. Optional Cloudflare WAF, rate-limit, and geo rules are documented as operator outer layers and are not built into the Worker.

What M8 adds:

- A Vite PWA build (`vite-plugin-pwa`) with a web app manifest, icons, and a custom service worker that precaches the static app shell only.
- An install prompt shown once when the app is not standalone: a Chromium install button via `beforeinstallprompt`, or iOS Safari "Share -> Add to Home Screen" guidance. It is dismissible and never blocks chat.
- `/settings` with read-only Profile details (server, username, role), logout, and a Notifications section only when push is enabled.
- `POST` and `DELETE /api/push/subscribe` for per-device Web Push subscriptions, with endpoint validation, a 10-per-account cap, and owner-only updates.
- VAPID (ES256 P-256) push from the Worker after a genuinely new message, sent to active subscribers except the sender with `ctx.waitUntil`. The fan-out is capped at 40 subscriptions per message, and 404/410 responses delete the stale subscription.
- **Push has no content.** Requests carry an empty body, so no sender, channel, message text, media, or search query is sent through push. The service worker shows one generic notification: the instance name plus "New message" when `/api/config` is reachable, otherwise "New message", with the body "Open the app to read it."

What exists from M0 to M7:

- A pnpm workspace with `apps/web` (Vite + React + TypeScript), `apps/api` (Cloudflare Worker), and `packages/shared`.
- The full D1 schema in `migrations/0001_init.sql`, typed query helpers, root migration commands, and a resettable development seed.
- Server auth: setup-token bootstrap, invite registration, salt lookup, password login, TOTP login, sessions, logout, and step-up TOTP.
- Admin/invite/member API: invite create/validate/revoke, member list/role/removal, admin-issued password reset, optional self-service password change, and the admin audit log.
- TOTP-at-rest XChaCha20-Poly1305 via `@noble/ciphers`, hashed 32-byte tokens, same-origin/mutation-header checks, strict body caps, zod validation, and per-route rate limits.
- Client crypto in `packages/shared/crypto`: Argon2id, HKDF-SHA256, XChaCha20-Poly1305 `0x01` blobs, hybrid X25519 + ML-KEM-768 bundles, X-Wing `0x02` seals with AAD binding, the published X-Wing test vector, and envelope validation.
- Server key delivery in `/api/keys`, `/api/keys/pending`, `POST /api/keys`, and `POST /api/keys/rotate`, with multi-version grants, the rotation compare-and-swap, and `grantsPending` in `/api/sync`.
- Browser onboarding: setup, join, login, unlock, waiting, and reset screens; a local IndexedDB key cache; automatic grant and rotation maintenance from any open client.
- Channels: `GET`/`POST /api/channels` and `PATCH /api/channels/:id`, admin-only create/rename/topic/reorder/archive, audit rows, and `configVersion` bumps. The web app has the sidebar and mobile drawer, channel switching, local unread badges, and admin create/edit dialogs.
- Messaging: `POST /api/messages` with channel/archive/key-version/seal checks and idempotent retries. The web app builds and encrypts the envelope at send time, keeps a plaintext outbox, retries with backoff, re-encrypts after a rotation, drains on reconnect, and renders pending, failed, decrypt-error, and grouped timeline states.
- Media: client-side image downscaling and thumbnail generation, a per-file random key encrypted with the shared `0x01` framing, `POST /api/media` and `GET /api/media/:id` on R2, inline image/video/thumbnail rendering, over-cap handling (downscale images, reject oversized video), and an honest expired-media placeholder.
- The `/api/sync` cursor client pages through history, stores decrypted messages locally, refreshes the channel/member mirror when `configVersion` changes, and runs the grant loop when `grantsPending` is set.
- `wrangler.example.toml`, `.env.example`, this README, [DEPLOY.md](DEPLOY.md), [AGENTS.md](AGENTS.md), and CI.

M7 scope (complete):

- A client-direct KLIPY GIF picker: search and trending come from `api.klipy.com`, and the selected media is loaded from KLIPY's static hosts.
- `GET /api/config` returns `gifEnabled`, `gifProvider: "klipy"`, and a public `gifClientKey` only when `KLIPY_API_KEY` is set.
- GIF messages use `kind: "gif"` in the normal encrypted envelope, with provider metadata (`provider`, `id`, `url`, `previewUrl`, `width`, `height`, optional `title`). The server sees only ciphertext.
- Envelope validation accepts only `https` KLIPY media hosts. There is no `/api/gifs/search` route and no server-side GIF cache, proxy, download, re-upload, or R2 row.

**GIFs are a deliberate privacy exception.** Unlike uploaded images and video, GIFs are not end-to-end encrypted and are not stored by Bothy. KLIPY sees each member's IP address and their search and GIF requests, and every recipient's browser contacts KLIPY directly to render the GIF. The encrypted envelope still hides the surrounding message and the selected GIF metadata from the server. Members who need every attachment to be E2E encrypted should use the image and video uploader; GIFs are not available offline unless the browser has already cached them.

What does **not** exist yet: the admin member management UI (promote, remove, reset), the admin settings and audit UI, the avatar UI, and the self-password-change UI. M10 adds the setup/deploy/check scripts and the final deploy docs, not an admin UI. M11 adds only the **Invites** section to `/settings`, visible to admins; there is no member-management screen and no audit screen. The M9 `/settings` screen still carries read-only Profile details, the local plaintext export, and "Log out and clear this device". Do not assume any of the missing UI works based on the design described below. It is later work.

## Requirements

- **Node.js 26.15.0 or later**
- **pnpm**, via Corepack (`corepack enable`) or a normal pnpm install. The exact version is pinned by the root `packageManager` field.
- A Cloudflare account for deployment. The free tier is sufficient, including the R2 bucket used for encrypted media from M6.
- A Cloudflare zone and hostname for the deployment. Pages and the Worker must share one origin, for example `chat.example.com`.

No global Wrangler install is needed; it is run through pnpm.

## Architecture

Bothy uses a static frontend plus a small JSON API. There is no server-side rendering.

```text
Browser (PWA)
  ├── static app shell from Cloudflare Pages
  ├── service worker (app-shell precache, generic push notification)
  ├── KLIPY GIF search and media (client-direct, only when enabled)
  ├── local IndexedDB store (key cache, channels, members, messages, media, read state, outbox)
  └── client-side crypto (Argon2id, HKDF, XChaCha20, X25519, ML-KEM-768, X-Wing)
             │ HTTPS, ciphertext and opaque seals only
             ▼
Cloudflare edge
  ├── Pages ............... static hashed assets, `_headers`, no dynamic HTML
  └── Worker on /api/*
        ├── D1 ............. accounts, channels, sessions, ciphertext rows, push subscriptions
        ├── R2 ............. encrypted media blobs (from M6)
        ├── Cron ........... daily batched retention sweep
        └── Web Push ....... VAPID-signed, empty-payload notifications
```

Key architectural rules:

- **Same origin.** Pages serves the app; the Worker serves `/api/*` on the same hostname. The Worker sends no CORS headers.
- **Env-only instance configuration.** Server name, origin, and secrets come from environment variables and are read once at boot. There are no in-app instance settings and no source edits per deployment.
- **The server never sees plaintext.** Message encryption and key handling happen in the browser. The Worker stores ciphertext and opaque blobs. Server-side crypto is limited to TOTP-secret encryption at rest, token hashing, and VAPID signing.
- **GIFs are the one non-E2E attachment path.** The browser calls KLIPY directly for both search and media. Uploaded images and video stay client-encrypted in R2, and the GIF metadata still travels inside the encrypted envelope.
- **Push carries no content.** The Worker sends an empty Web Push request, never a payload. The service worker shows a generic notification; the message content stays in the encrypted envelope and is read after the app opens. This deliberately avoids payload encryption and any AES-GCM use.
- **The service worker caches only the static app shell.** `/api/*` responses, ciphertext, decrypted data, and media are never cached by Workbox. IndexedDB remains the local data store.
- **Hardening is explicit.** Every JSON response is `no-store` and `nosniff`; every response carries HSTS, `Referrer-Policy: no-referrer`, frame denial, a restrictive CSP, and a closed `Permissions-Policy`. Pages ships its own CSP through `_headers`.
- **Retention is bounded and batched.** The daily cron purges media older than 90 days and expired auth, rate-limit, and audit rows. It never deletes accounts, channels, keys, unexpired media, avatars, or text messages.
- **Free-tier sized.** The design targets roughly 15 to 25 daily active people on Cloudflare's free plan. Push fan-out is capped at 40 subscriptions per message to leave headroom under the subrequest limit, and retention runs in batches of 50 to stay inside the CPU budget.
- **Self-hosting is scripted and idempotent.** `pnpm run setup` provisions or reuses D1, two R2 buckets, and the Pages project; writes `wrangler.toml`; migrates; and uploads secrets through stdin. `pnpm run deploy` builds and deploys the Worker and Pages app. Both are optional: every step has a manual fallback in [DEPLOY.md](DEPLOY.md). Neither script edits source, and neither prints secret values.
- **Capabilities, branding, and join gating come from config.** `/api/config` is the only source for `serverName`, `gifEnabled`, `pushEnabled`, and `joinEnabled`. Missing optional keys hide the feature completely. `joinEnabled` is derived from D1, not env: it is true while at least one unused, unrevoked, unexpired invite exists, and `/join` shows an inactive card when it is false. Renaming a server is an env change and a redeploy, not a code change. The build-time PWA manifest keeps a neutral `Bothy` fallback.

### Repository layout

```text
.
├── apps/
│   ├── api/                 # Cloudflare Worker, entry at apps/api/src/index.ts
│   └── web/                 # Vite React PWA, static build in apps/web/dist
├── migrations/
│   └── 0001_init.sql        # initial D1 schema, forward-only
├── packages/
│   └── shared/              # shared types, envelope, config constants, client crypto
├── scripts/
│   ├── setup.ts             # provision resources, generate wrangler.toml, migrate, upload secrets
│   ├── deploy.ts            # build and deploy the API Worker and Pages app
│   └── seed.ts              # destructive development seed
├── .github/workflows/ci.yml # typecheck, test, build, and repo scan on push and PR
├── .env.example             # every config value, commented
├── wrangler.example.toml    # binding placeholders; `pnpm run setup` generates wrangler.toml from it
├── README.md
├── DEPLOY.md
└── AGENTS.md
```

`wrangler.toml`, `.env`, and `.dev.vars` are git-ignored. A fresh clone intentionally has none of them. `pnpm run setup` creates the ignored `wrangler.toml`; `pnpm run deploy` never creates or uploads secrets.

## Configuration

All per-deployment values are environment variables. The required ones are:

| Name | Required | Default | Purpose |
| --- | --- | --- | --- |
| `SERVER_NAME` | No | `Chat` | Branding shown in the UI and returned by `/api/config` |
| `INSTANCE_SLUG` | No | `bothy` | D1 database name and prefix for Cloudflare resource names; not user-visible. Keep it in `.env` because `pnpm run deploy` requires it |
| `SETUP_TOKEN` | Yes | none | Gates first-run admin creation until the first account exists |
| `TOTP_ENC_KEY` | Yes | none | Encrypts stored TOTP secrets at rest; set once |
| `ALLOWED_ORIGIN` | Yes | none | Exact app origin, for example `https://chat.example.com` |

Optional values enable optional capabilities:

| Name | Purpose |
| --- | --- |
| `KLIPY_API_KEY` | Enables the M7 client-direct GIF picker. This is a **public client key**, not a secret: the Worker returns it through `/api/config` as `gifClientKey` so the browser can call `api.klipy.com` directly. |
| `ALLOW_SELF_PASSWORD_CHANGE` | Enables the self-service password change screen. Admin-issued reset works regardless. |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` | Enable M8 Web Push. Both are required. Generate a P-256 pair with `npx web-push generate-vapid-keys`. The public key is returned through `/api/config` as `vapidPublicKey`; the private key is a server secret. |
| `VAPID_SUBJECT` | Contact for push services, as a `mailto:` or `https:` URL. Defaults to `mailto:admin@<ALLOWED_ORIGIN host>`. Not returned to clients. |

When an optional value is absent, the capability stays hidden; it is never a broken button. `/api/config` returns `gifEnabled: false` and omits the provider key when `KLIPY_API_KEY` is unset, so the GIF button, picker, and empty grid do not render. Without both VAPID keys, `pushEnabled` is false, `vapidPublicKey` is omitted, and the Notifications section does not render. The M10 audit covers this end to end: branding comes from `serverName` on the setup, join, login, reset, unlock, waiting, chat, sidebar, and settings screens and in the push notification title, and each capability hides itself when its keys are absent. The PWA manifest may use the neutral `Bothy` fallback because it is built before runtime config exists.

`joinEnabled` is not an env value and not a capability key. It is computed from D1 on each `GET /api/config` and is true only while at least one unused, unrevoked, unexpired invite exists. The published boolean tells the join page whether anyone can currently be invited; it never exposes a code or who created an invite. A valid `/join#<code>` link still works when the cached flag is stale, because the code is validated server-side on submit.

Treat `KLIPY_API_KEY` as public configuration. It is visible in the browser and in `/api/config`; do not reuse a confidential key for it. Test keys are limited to 100 requests per hour. Production access is requested through the KLIPY Partner Panel.

**Push sends no content.** The Worker sends an empty request through the push service, with no sender, channel, message text, media, or search query. The service worker shows one generic notification ("New message", with the instance name when `/api/config` is reachable) and the body "Open the app to read it." There is no payload encryption and no AES-GCM. iOS requires installing the PWA to the home screen before notifications work.

The API validates its environment at boot and refuses to serve with a clear error if a required value is missing. A half-configured Worker should not answer requests.

## Commands

Run these from the repository root. Before `pnpm dev`, complete the local configuration and Wrangler steps in DEPLOY.md so the ignored `.dev.vars` and `wrangler.toml` exist; a fresh clone intentionally has neither.

Use `pnpm run setup` and `pnpm run deploy` for the scripts. Bare `pnpm setup` and `pnpm deploy` are pnpm's own built-in commands, not this project's scripts.

| Command | What it does |
| --- | --- |
| `pnpm install` | Install all workspace dependencies |
| `pnpm run setup` | Provision or reuse Cloudflare resources, generate `wrangler.toml`, apply remote migrations, and upload secrets from `.env` |
| `pnpm run setup --dry-run` | Validate `.env` and Wrangler login, print intended actions, and make no changes. It works even when `wrangler.toml` already exists; no `--force` is needed because nothing is written |
| `pnpm run setup --force` | Regenerate an existing `wrangler.toml` from `.env` and `wrangler.example.toml` |
| `pnpm run deploy` | Build the web app, deploy the API Worker, deploy the Pages app, and print the app and setup URLs |
| `pnpm check:repo` | Scan tracked files for committed instance files, secret-like values, and hardcoded Cloudflare IDs |
| `pnpm dev` | Run the web dev server and the API Worker locally |
| `pnpm build` | Build all workspace packages |
| `pnpm typecheck` | Type-check the workspace with strict TypeScript |
| `pnpm test` | Run the test suites |
| `pnpm db:migrate:local` | Apply migrations to the local D1 database |
| `pnpm db:migrate:remote` | Apply migrations to the remote D1 database (prompts) |
| `pnpm seed` | Destructively reset and seed the local D1 database |
| `pnpm seed -- --remote --yes` | Destructively reset and seed the remote D1 database |
| `pnpm --filter @bothy/web build` | Build only the static web app into `apps/web/dist` |
| `pnpm --filter @bothy/api run deploy` | Deploy the API Worker |

## Local database and seed

The app uses D1 for auth, key delivery, channels, messages, and the schema. The root `wrangler.toml` must contain an active `[[d1_databases]]` block with `binding = "DB"`, a `database_name`, and the `database_id` from your Cloudflare account. Media uploads and downloads also need an active `[[r2_buckets]]` block with `binding = "MEDIA"` and both a bucket and preview bucket name. GIFs do not use R2: they are hotlinked from KLIPY and never stored by Bothy.

On a deployment, `pnpm run setup` creates the database, both buckets, the Pages project, and the generated `wrangler.toml`, then applies migrations and uploads secrets. The manual equivalent, for a new database and buckets, is:

```bash
pnpm wrangler d1 create bothy
pnpm wrangler r2 bucket create bothy-media
pnpm wrangler r2 bucket create bothy-media-preview
```

Copy the returned ID into the ignored `wrangler.toml`. The default database and resource prefix are `bothy`. If your `INSTANCE_SLUG` is different, use that name when creating the database, buckets, and Pages project, and regenerate or edit `wrangler.toml` to match. The seed script reads `INSTANCE_SLUG` from the environment; the root `db:migrate:*` scripts use `bothy`, so for a different slug run `pnpm wrangler d1 migrations apply <slug> --remote --config wrangler.toml`.

Apply the schema locally, then seed:

```bash
pnpm db:migrate:local
pnpm seed
```

`pnpm seed` is destructive. It deletes every row in dependency-safe order and then inserts the development data. It is safe to rerun locally. It creates:

- admin `alex`
- members `sam`, `riley`, and `jordan`
- channels `general`, `random`, and `media` with topics and positions
- settings for key version 1, rotation state `idle`, server creation time, and config version 1
- one `server_keys` row for each account at key version 1

All key-like values are random placeholders, not real crypto. The sealed keys are shape-valid `0x02` hybrid seal blobs (version `0x02`, suite `0x01`, 1194 bytes) so the rows have production framing, but they cannot be opened. Never use them for decryption tests or real data, and do not expect the seeded accounts to log in. Real accounts are created through the setup, join, and reset screens.

Remote migrations and seeding are explicit and destructive:

```bash
pnpm db:migrate:remote
pnpm seed -- --remote --yes
```

Remote seeding refuses to run without `--yes`. Never run it against an instance with real accounts or messages. The seed script uses `INSTANCE_SLUG` for the database name, defaulting to `bothy`.

## Deploying

For a fresh clone, the M10 fast path is:

1. Create `.env` from `.env.example` and fill in the required values. `SETUP_TOKEN`, `TOTP_ENC_KEY`, and `ALLOWED_ORIGIN` are required. Keep `INSTANCE_SLUG` in `.env` because `pnpm run deploy` requires it; setup defaults it to `bothy` if absent. Optional values enable GIFs, push, and self-service password change.
2. Run `pnpm run setup --dry-run` to validate `.env` and your Wrangler login without changing anything.
3. Run `pnpm run setup`. It creates or reuses the D1 database, both R2 buckets, and the Pages project; writes the ignored `wrangler.toml`; applies remote migrations; and uploads the required and optional secrets through `wrangler secret put` stdin. It prints the app origin and `<origin>/setup`.
4. Run `pnpm run deploy`. It requires `INSTANCE_SLUG` and `ALLOWED_ORIGIN` in `.env`, builds the web app, deploys the API Worker, deploys Pages, and prints the app and setup URLs. It does not upload secrets or apply migrations.
5. Attach the custom domain to the Pages project and the `/api/*` route to the Worker. This remains a one-time Cloudflare dashboard step; the scripts do not manage DNS or routes.
6. Open `<origin>/setup`, enter `SETUP_TOKEN`, and create the admin. Then create a channel, and create an invite in `/settings` → **Invites** with a fresh TOTP code and a duration of 1–24 hours.

Resource provisioning and migrations are idempotent, but a re-run must pass `--force` because the generated config already exists. `--force` regenerates `wrangler.toml` from `.env` and reuses existing D1, R2, and Pages resources without deleting data. Secrets are read from `.env` and passed to Wrangler on stdin; they never appear in command arguments, logs, the generated config, or the printed URLs. Both VAPID keys are required for push; `KLIPY_API_KEY` is a public client key, not a confidential secret. Missing optional values hide the capability cleanly.

`pnpm run deploy` never uploads secrets and never runs migrations. A deploy that follows an env change does not update the deployed secrets; rerun the secret step, `pnpm run setup`, or the manual `wrangler secret put` commands.

Every automated step has a manual fallback in [DEPLOY.md](DEPLOY.md), and no deployment requires editing source files. That manual path is the guarantee if a script is unavailable, a resource name already exists in another account, or the operator wants to inspect each command.

CI runs typecheck, tests, build, and `pnpm check:repo`. The repository scan fails on tracked `.env`, `.dev.vars`, `wrangler.toml`, or key files; obvious private-key markers; secret assignments outside tests and placeholders; and Cloudflare account or D1 IDs. An optional operator-specific list in `REPO_FORBIDDEN_TERMS` catches personal names or domains. Never bypass or weaken the scan to make a deploy work.

To upgrade an existing instance:

```bash
git pull
pnpm install
pnpm check:repo
pnpm typecheck && pnpm test && pnpm build
pnpm db:migrate:remote
pnpm run deploy
```

Migrations are forward-only. Back up D1 before an upgrade that touches data. For backups, use `pnpm wrangler d1 export bothy --remote --output backup.sql`; R2 holds encrypted media blobs only. A `/settings` export is a plaintext convenience copy of one device, not a server backup. Restore into fresh resources, regenerate or edit the bindings, apply migrations, set secrets, and deploy; the retention cron resumes and does not resurrect purged media.

The daily retention cron (`17 3 * * *`) is active in the generated config. It purges media older than 90 days in batches of 50, plus expired auth rows, old rate-limit windows, and audit rows older than 180 days. It never deletes text, accounts, channels, keys, avatars, or unexpired media. Optional Cloudflare WAF, rate-limit, and geo rules are documented as operator outer layers; they are not built into the Worker. Push never carries message content, and GIFs remain the deliberate KLIPY privacy exception.

## Working on the code

See [AGENTS.md](AGENTS.md) for the fixed project rules: milestone order, scope limits, configuration and typing rules, crypto constraints, logging restrictions, API hardening, and Cloudflare environment setup. It is written to be self-contained for coding agents.

## License

No license has been chosen yet. Do not assume permission to redistribute.
