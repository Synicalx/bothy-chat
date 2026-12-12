# AGENTS.md

Rules for coding agents working in this repository. Read this before changing code. It is self-contained: do not rely on design documents outside the repo at implementation time, and never copy those documents into the repo.

## What Bothy is

Bothy is a private chat server for a small group. Text and uploaded media are end-to-end encrypted; GIFs are hotlinked from KLIPY as a deliberate privacy exception. Many accounts, many channels, one server. It runs as a PWA with a static frontend on Cloudflare Pages and a JSON API on Cloudflare Workers. Every deployment is independent; the same code is configured per instance through environment variables. There is no open signup, no hosted service, and no server-side access to message plaintext.

## Current status: M11 Admin Invites UI and Join Gating

The repository is at M11. M7 GIFs and M8 PWA/Web Push are complete and pushed; M8 is at `025078e` with CI green, and manual install and notification checks on a deployed device are still pending. M9 hardening, retention, and local data controls is complete and pushed at `c470154`; automated tests pass, and CI confirmation plus the deployed acceptance walk are still pending. M10 self-hosting, packaging, and final deploy docs is done and pushed at `38fab15`, with a follow-up CSP fix at `786e11e` that allows `'wasm-unsafe-eval'` so client Argon2id and libsodium work; the clean-instance M10 acceptance walk is still pending. M11 admin invites and join gating is implemented and awaiting final verification. It is a working text, inline-media, and GIF chat server: real accounts, encrypted text and media messages, channels, and history. It contains the workspace skeleton, the full D1 schema and typed queries, migrations and seed tooling, server auth (setup-token bootstrap, invite registration, salt, password/TOTP login, sessions, logout, step-up), admin invite/member/reset/audit routes, rate limits, API hardening, the health/config routes, CI, the shared client crypto module (X-Wing, hybrid bundles, Argon2id/HKDF, `0x01`/`0x02` framing, envelope types), server key delivery and rotation, the browser setup/join/login/unlock/waiting/reset onboarding, channel CRUD with archive/order, the `/api/sync` cursor, the local channel/message cache, the sidebar and mobile drawer, unread badges, a decrypted timeline with sender grouping, the `POST /api/messages` send path, the plaintext outbox with retry/backoff and rotation re-encryption, pending and failed states, and the composer. M6 adds client-side image downscaling and thumbnails, per-file media encryption, `POST /api/media` and `GET /api/media/:id` backed by R2, inline image and video rendering, over-cap handling, and the expired-media placeholder.

M7 adds the client-direct KLIPY GIF picker. The browser calls `api.klipy.com` directly for search and trending, and loads GIF media directly from KLIPY's static hosts. `/api/config` returns `gifEnabled`, `gifProvider: "klipy"`, and a public `gifClientKey` only when `KLIPY_API_KEY` is set. GIF messages still travel inside the normal encrypted envelope as `kind: "gif"`, so the server sees only ciphertext. There is no `/api/gifs/search` route, no server proxy or cache, and no R2 storage for GIFs. M7 is implemented and covered by tests; keep it that way when changing the picker.

M8 adds the installable PWA and Web Push. `vite-plugin-pwa` builds the manifest and injects the app shell into `apps/web/src/sw.ts`, which precaches only static build assets and handles `push` and `notificationclick`. `/api/config` returns `pushEnabled` and a public `vapidPublicKey` only when both VAPID keys are configured. `POST` and `DELETE /api/push/subscribe` store per-device subscriptions in `push_subscriptions`; a genuinely new message schedules an empty-payload push fan-out with `ctx.waitUntil` to active subscribers except the sender, capped at `PUSH_FANOUT_MAX` (40). `/settings` shows read-only Profile details and a Notifications section when push is enabled. The install prompt is dismissible, shown once, and never blocks chat. M8 is implemented and covered by automated tests; manual install and notification checks still need a deployed instance.

M9 adds hardening, retention, and local data control. Every Worker response now carries HSTS, `Referrer-Policy: no-referrer`, frame denial, a restrictive CSP, a closed `Permissions-Policy`, and `nosniff`; JSON stays `no-store`, and media keeps its private immutable cache header. `apps/web/public/_headers` gives Pages the same baseline plus the app CSP. A daily cron (`17 3 * * *`) runs a batched retention sweep: media older than 90 days is deleted from R2 and marked deleted, avatars are never purged, text is never deleted, and expired auth rows, old rate-limit windows, and audit rows older than 180 days are removed. `/settings` gains a plaintext local export and "Log out and clear this device". M9 is implemented and covered by automated tests; the deployed acceptance walk (header scan, cron trigger, real-device export/clear) is still pending.

M10 adds the self-hosting path and final deploy docs. `scripts/setup.ts` (`pnpm run setup`) loads `.env`, requires `SETUP_TOKEN`, `TOTP_ENC_KEY`, and `ALLOWED_ORIGIN`, and reads optional `INSTANCE_SLUG` (default `bothy`), `SERVER_NAME` (default `Chat`), `ALLOW_SELF_PASSWORD_CHANGE` (default `false`), `KLIPY_API_KEY`, `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, and `VAPID_SUBJECT`. It checks Wrangler login; idempotently creates or reuses D1 `<slug>`, R2 `<slug>-media` and `<slug>-media-preview`, and the Pages project `<slug>`; writes the ignored `wrangler.toml` from `wrangler.example.toml` with real IDs, buckets, vars, and the active cron but no secrets; applies remote migrations; and uploads the required and optional secrets through `wrangler secret put` stdin. It prints the app origin and `<origin>/setup`. `--dry-run` validates and prints intended actions without mutations; `--force` regenerates an existing `wrangler.toml` (without it, a real setup refuses to overwrite and exits). `scripts/deploy.ts` (`pnpm run deploy`) requires `INSTANCE_SLUG` and `ALLOWED_ORIGIN` in `.env`, builds the web app, deploys the API Worker and Pages app, and prints the app and setup URLs; it never uploads secrets or applies migrations. `pnpm check:repo` scans tracked files for committed instance files, private-key markers, secret assignments outside tests/placeholders, Cloudflare account and D1 IDs, and optional operator forbidden terms; CI runs it. The PWA manifest may keep the neutral `Bothy` fallback, but every runtime screen and the push title uses `SERVER_NAME` from `/api/config`. M10 is implemented and covered by automated tests; the clean-instance acceptance walk and final verification are still pending.

M11 adds the admin invites UI and join gating. `/settings` gets an **Invites** section visible only to admins: a create form with a duration in hours (integer 1–24, default 24) and a fresh 6-digit `X-TOTP-Code`, then a one-time `https://<origin>/join#<code>` URL shown once with a copy button and a warning, followed by a list of invites without codes showing created and expiry times and an active, used, revoked, or expired status. Unused invites can be revoked. `POST /api/invites` takes `{ expiresInHours?: number }` (1–24, default 24); `INVITE_TTL_HOURS` (24), `INVITE_MIN_HOURS` (1), and `INVITE_MAX_HOURS` (24) replace the old day constants. Invite codes remain single-use, stored only as SHA-256 hashes, and delivered only as fragment links, with no email. `GET /api/config` adds `joinEnabled: boolean`, true while at least one unused, unrevoked, unexpired invite exists. `/join` with no fragment code shows a closed/inactive card when `joinEnabled` is false and the existing "Invite link missing." state when it is true; a supplied code is still validated normally, so a valid link joins even when the cached flag is stale, and used, revoked, or expired codes show the existing invalid state. Automated verification is still pending; do not describe M11 as done until it is recorded.

**GIFs are a deliberate privacy exception.** KLIPY sees each member's IP address and their search and GIF requests, recipients contact KLIPY directly, and GIF media is neither end-to-end encrypted nor stored by Bothy. Uploaded images and video remain E2E encrypted. Say this plainly in docs and UI copy; do not imply GIFs get the M6 protection.

**Push carries no message content.** Push requests have an empty body and no encrypted payload. The service worker shows one generic notification using `SERVER_NAME` when it can fetch `/api/config`, otherwise "New message", with a generic body. The server never sends a sender, channel, or message body through push. Do not add a payload, AES-GCM encryption, or notification previews.

The admin member management UI (promote, remove, reset), the admin settings and audit UI, the avatar UI, and the self-password-change UI are **not implemented**. M11 adds only the admin **Invites** section to `/settings`; it does not add member management or audit screens. The M9 `/settings` screen also keeps read-only Profile details, per-device notification opt-in, a local plaintext export, logout, and clear-device. M10 adds only the setup/deploy/check scripts and final docs; the scripts are CLI-only and add no UI. Do not claim missing features work, do not assume their endpoints exist, and do not build later-milestone features unless the task explicitly asks for that milestone.

## Milestone order

Build milestones in order. Do not skip ahead, and do not mix a later milestone into an earlier one.

| Milestone | Scope |
| --- | --- |
| M0 | Skeleton: workspace, health/config routes, env parsing, docs, CI |
| M1 | Database: migrations for all tables, typed queries, seed data |
| M2 | Accounts, auth, roles, invites, sessions, TOTP, rate limits, API hardening |
| M3 | Keys, grants, rotation, hybrid key bundles, reset re-keying |
| M4 | Channels and sync cursor |
| M5 | Messaging and outbox |
| M6 | Encrypted media |
| M7 | GIF picker (client-direct KLIPY) |
| M8 | PWA install, settings, and Web Push (VAPID, empty payload) |
| M9 | Hardening, retention, moderation, audit, exports |
| M10 | Self-hosting scripts, packaging, final deploy docs |
| M11 | Admin invites UI and join gating (settings invites, 1–24h TTL, `joinEnabled`) |

Each milestone has acceptance criteria. Do not mark one done until its criteria are tested. Do not add out-of-scope features, even small ones. At the end of each completed milestone/phase, commit the verified work and push it to `main`; monitor GitHub Actions and fix any failure before treating the phase as complete. Never commit or push incomplete, failing, or unreviewed work.

## Out of scope

Do not add: a hosted service or billing, open signup, multiple servers in one deployment, private/per-channel membership or keys, direct messages, voice/video, presence, typing indicators, reactions, message editing, server-side password or private-key recovery, server-side rendering, or any feature not in the current milestone. In M11, do not add admin member management (promote, remove, reset), admin settings, an audit UI, avatar upload, self-password-change UI, or email delivery. Only the invites UI is in scope.

## Repository layout and commands

```text
apps/web/                 Vite + React + TypeScript PWA; build output apps/web/dist
apps/api/                 Cloudflare Worker; entry apps/api/src/index.ts
packages/shared/          Shared types, envelope, config constants, client crypto
migrations/               Forward-only D1 migrations; 0001_init.sql is M1
scripts/setup.ts          Idempotent provisioning and config generation (Node 26 TypeScript)
scripts/deploy.ts         Build and deploy the API Worker and Pages app
scripts/seed.ts           Destructive development seed (Node 26 TypeScript)
wrangler.toml             Generated/local, git-ignored; root config points at apps/api/src/index.ts
wrangler.example.toml     Committed binding placeholders
```

`apps/web/` now has a real onboarding flow. There is no seeded preview surface: the M1 preview was removed when browser onboarding landed.

Node.js 26.15.0 or later is required. `scripts/setup.ts`, `scripts/deploy.ts`, and `scripts/seed.ts` run directly with `node`; they have no build step and add no dependencies.

Run from the repository root:

```bash
pnpm install
pnpm run setup
pnpm run setup --dry-run
pnpm run setup --force
pnpm run deploy
pnpm check:repo
pnpm dev
pnpm build
pnpm typecheck
pnpm test
pnpm db:migrate:local
pnpm db:migrate:remote
pnpm seed
pnpm seed -- --remote --yes
pnpm --filter @bothy/web build
pnpm --filter @bothy/api run deploy
```

Package names are `@bothy/web`, `@bothy/api`, and `@bothy/shared`. The Wrangler config stays at the repository root; do not move it into `apps/api`.

## Configuration rules

- **Env only.** All instance configuration comes from environment variables, parsed once at boot into a typed config object. No in-app instance settings, no per-instance source edits.
- **No hardcoded instance values.** Never hardcode a real domain, personal name, Cloudflare account ID, database ID, bucket name, or secret. Use `chat.example.com` and obvious placeholders in docs and examples.
- **All tunables in `packages/shared/config.ts`.** Poll intervals, page sizes, limits, TTLs, crypto suite identifiers, rate-limit policies, and every other build constant live there. Routes and components must not hardcode their own numbers.
- Required values fail loudly at boot with a clear message. A half-configured Worker must not serve requests.
- Never commit `.env`, `.dev.vars`, `wrangler.toml`, generated resource IDs, or secrets. `.gitignore` covers the local files.
- The D1 database name comes from `INSTANCE_SLUG`, defaulting to `bothy`. `pnpm run setup` uses the slug for D1, both R2 buckets, and Pages, and writes the real bindings into the ignored `wrangler.toml`. The root `db:migrate:*` scripts still name `bothy`; if the slug differs, use the documented explicit `pnpm wrangler d1 migrations apply <slug> --remote --config wrangler.toml` command instead of editing scripts. The seed script reads `INSTANCE_SLUG` from the environment.

## Development seed

- `scripts/seed.ts` is development-only. It resets the target database before inserting the M1 fixtures.
- Local seeding is the default. Remote seeding requires an explicit `--remote --yes`; never make remote destructive seeding the default, and never run it against an instance with real data.
- The seed never prints generated key material. Seeded key-like values are random placeholders, not real crypto. The sealed keys are shape-valid `0x02` hybrid seal blobs (version `0x02`, suite `0x01`, 1194 bytes) so rows look real, but they cannot be opened. Do not use them in decryption tests or production, and do not expect the seeded accounts to log in.
- The seed exists to exercise the schema and query layer. Real accounts come from the setup, join, and reset screens.
- There is no seeded preview in the web app. The M1 preview files and Vite middleware were removed when the real onboarding screens landed.

## TypeScript and validation

- `strict: true` everywhere.
- **No `any`.** Use `unknown` plus validation.
- Shared envelope and API types belong in `packages/shared`.
- **Zod validates every request before any database access.** Bodies, queries, and params. Unknown fields are rejected.
- Role checks live in one middleware, not scattered through routes.
- Env is parsed once; no raw `env.X` reads scattered through route code.
- Do not add a dependency without a one-line reason in the pull request. Pin crypto libraries.

## Crypto rules (binding now)

- **One shared crypto module.** All primitives and envelope handling go through it. No ad hoc crypto in components, routes, or utilities. Thin wrappers are acceptable; alternate implementations are not.
- **No AES-GCM anywhere**, client or server. Server-side at-rest encryption uses the same XChaCha20-Poly1305 framing as the client. The client uses `libsodium-wrappers`; the Worker uses `@noble/ciphers` for TOTP at rest because Workers blocks libsodium's dynamic WASM. The cipher, nonce size, and `0x01` framing are identical.
- **No `crypto_box_seal` and no classical-only key delivery.** Server keys are sealed with hybrid X-Wing (X25519 + ML-KEM-768), never X25519 alone.
- **Suite is `xwing-v1`.** There is no operator setting for it; changing it is a code change plus migration.
- **Framing:** `0x01` is the symmetric XChaCha20-Poly1305 blob format (also used for the wrapped private bundle and TOTP secrets at rest). `0x02` is the hybrid seal, with suite byte `0x01` for `xwing-v1`, X-Wing ciphertext, nonce, and ciphertext. A `0x02` seal is bound to its key version and account through AAD. Do not improvise framing, reuse a version byte, or hand-roll the X-Wing combiner; follow the published specification and test vectors.
- **Plaintext outbox.** The local outbox stores the plaintext envelope and encrypts at send time, so a key rotation mid-queue can re-encrypt instead of failing. Never send plaintext to the server.
- The server never sees passwords, message plaintext, private keys, or per-file media keys. Do not add a server-side recovery backdoor.
- Every invariant needs a unit test, including suite mismatch, tamper rejection, and rotation races.

## GIF rules (M7)

- **GIFs are the one deliberate non-E2E attachment path.** Do not proxy, cache, download, re-host, encrypt, or store GIF media. The browser searches and loads it from KLIPY; only the message envelope is encrypted. Uploaded images and video keep the M6 per-file encryption.
- **The provider key is deliberately client-visible.** `KLIPY_API_KEY` is a public client key returned by `GET /api/config` as `gifClientKey` only when it is set. It is not a secret and must not authenticate anything. Do not send it to the provider from the Worker, treat it as confidential, or reuse a confidential key for it.
- **Validate GIF URLs against the allowlist.** Envelope `url` and `previewUrl` must be `https` and their hostname must exactly match an entry in `GIF_MEDIA_HOSTS` from `packages/shared/config.ts` (`static.klipy.com`, `static1.klipy.com`, `static2.klipy.com`). No arbitrary origin, redirect, `data:` URL, or Bothy/R2 URL.
- **Envelope shape.** `kind: "gif"` with `{ provider: "klipy", id, url, previewUrl, width, height, title? }`. It is encrypted like text and media; the server sees only ciphertext and must never receive the search query or selected GIF metadata.
- **No server GIF surface.** There is no `/api/gifs/search` route, no `gifs` rate-limit policy, and no GIF upload/read path on R2. Do not add one.

## PWA and push rules (M8)

- **PWA caches only the static app shell.** The service worker precaches hashed build assets through Workbox. Never cache `/api/*` responses, authenticated data, message ciphertext, decrypted content, or media in the service worker. IndexedDB remains the local data store.
- **Empty push payloads only.** Push requests carry no body and no encrypted payload. Do not add AES-GCM or any payload encryption. The service worker shows one generic notification: a title built from `SERVER_NAME` when `/api/config` is reachable (fallback "New message") and a generic body. Never include a sender, channel name, message text, media, or search query.
- **VAPID is ES256 P-256.** `VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_KEY` are both required to enable push. `VAPID_SUBJECT` is a `mailto:` or `https:` contact and defaults to `mailto:admin@<ALLOWED_ORIGIN host>`. The private key is a secret; the public key is deliberately exposed through `GET /api/config` as `vapidPublicKey` only when `pushEnabled` is true. Never return the private key or `VAPID_SUBJECT`.
- **Validate push endpoints.** `POST /api/push/subscribe` accepts only absolute `https` endpoints up to `PUSH_ENDPOINT_MAX_LENGTH` (2048) with no credentials, no IP literal, and no `localhost`, `.local`, `.internal`, or `home.arpa` host. The Worker posts only to that endpoint and never follows redirects. This rejects the obvious SSRF targets; it does not resolve DNS.
- **Subscription limits and ownership.** `PUSH_SUBSCRIPTIONS_MAX` is 10 per account. An existing endpoint refreshes its keys for the same account; another account may never take over an endpoint. `DELETE` removes only the caller's row and is idempotent. Removal and reset delete the account's subscriptions; keep that behavior.
- **Fan-out is bounded and best effort.** Only a genuinely new message insert triggers push, never an idempotent repeat. Active subscribers are notified except the sender, disabled accounts are excluded, and the fan-out is capped at `PUSH_FANOUT_MAX` (40) per message to stay under the free-plan subrequest ceiling. Send through `ctx.waitUntil`; a push failure must never delay or fail the message. Delete a subscription on 404 or 410.
- **Settings scope is fixed.** `/settings` has read-only Profile details, a Notifications section only when `pushEnabled`, an **Invites** section only for admins, a local plaintext export, logout, and clear-device. It may show iOS "Share -> Add to Home Screen" guidance when push is unavailable because the app is not installed. Admin member management, admin settings, audit, avatar upload, and self-password-change UI remain out of scope.
- **Install prompt is unobtrusive.** Show it once, only when not standalone, with a Chromium install button or iOS Safari instructions. It is dismissible and must never block chat.
- **Feature flags hide push cleanly.** Missing VAPID config means no `pushEnabled`, no `vapidPublicKey`, no Notifications section, and no broken control.

## Hardening, retention, and local data rules (M9)

- **Headers are mandatory on every response.** Worker JSON sends `Cache-Control: no-store`; every Worker response sends `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `X-Frame-Options: DENY`, a restrictive `Content-Security-Policy`, `Permissions-Policy: camera=(), microphone=(), geolocation=()`, and `Strict-Transport-Security: max-age=31536000; includeSubDomains`. Media responses keep `Cache-Control: private, max-age=31536000, immutable` and `Content-Type: application/octet-stream` while adding the same baseline. Pages gets `apps/web/public/_headers` with the same baseline plus the working app CSP. The app CSP's `script-src` must include `'wasm-unsafe-eval'` because Argon2id and libsodium use WebAssembly; do not use full `'unsafe-eval'`. Do not weaken or duplicate these in route code.
- **Never cache `/api/*`.** The Pages CSP and the service worker must not cache API responses, authenticated data, message ciphertext, decrypted content, or media. IndexedDB is the local store.
- **Retention is bounded and batched.** The daily cron (`17 3 * * *`) purges media older than `MEDIA_RETENTION_DAYS` (90) where `deleted_at IS NULL` and `kind != 'avatar'`, in batches of `MEDIA_RETENTION_BATCH_SIZE` (50). A pass need not drain everything; the next run continues. It also deletes expired `login_pending` and `password_resets` rows, `rate_limits` windows older than one day, and `admin_audit` rows older than `AUDIT_RETENTION_DAYS` (180).
- **Never delete text, accounts, channels, keys, avatars, or unexpired media.** Retention removes R2 objects and marks `media.deleted_at`; it does not delete message rows. Avatars are never purged. The sweep must be idempotent.
- **Audit retention, not a new UI.** The admin audit read endpoint (`GET /api/audit`, admin only, newest first, limit 100 default/200 max) already exists. M9 adds the 180-day retention only. Do not build an audit UI or invent new admin endpoints.
- **Removal and reset stay end-to-end.** Removal disables the account, drops sessions, deletes push subscriptions, and sets rotation pending. Reset replaces credentials and keys, deletes seals and push subscriptions, drops sessions, and history returns through normal grants. Do not add server-side recovery or a new admin UI.
- **Export is plaintext JSON, local only.** `/settings` exports messages, channels, members, read state, and cached media (base64), plus `exportedAt`, `schemaVersion`, `serverName`, and `username`. It excludes key material, server keys, tokens, TOTP secrets, and the outbox. The confirmation must say the file is unencrypted. There is no server export endpoint.
- **Clear-device is local only.** The confirmation clears every IndexedDB store, including the key cache, then logs out. It must not delete the server account, and it must not touch the service worker's static app-shell precache. There is no server-side account deletion endpoint.
- **Rate limits are tested, not load tested.** Verify 429 plus `Retry-After` per policy. Optional Cloudflare WAF, rate-limit, and geo rules are operator outer layers; document them, do not build them into the Worker.
- **Logs stay redacted.** Log only request metadata. Never log bodies, tokens, codes, keys, push endpoints, media, or message content.

## Self-hosting and packaging rules (M10)

- **Scripts are CLI-only.** `pnpm run setup`, `pnpm run deploy`, and `pnpm check:repo` are developer/operator commands. Bare `pnpm setup` and `pnpm deploy` are pnpm built-ins, so documentation and tests must use `pnpm run`. Do not add a runtime endpoint, an in-app settings screen, or a hosted service for them. An instance is configured only through `.env` and environment variables; no deployment requires editing source files.
- **Setup is idempotent and validates first.** `scripts/setup.ts` must load `.env`, require `SETUP_TOKEN`, `TOTP_ENC_KEY`, and `ALLOWED_ORIGIN`, and fail loudly before creating anything when a value is missing or malformed. It creates or reuses D1 `<slug>`, R2 `<slug>-media` and `<slug>-media-preview`, and the Pages project `<slug>`, using `INSTANCE_SLUG` (default `bothy`). Re-running must not duplicate or destroy resources. `--dry-run` validates env and Wrangler login and prints intended actions with no mutations, including when `wrangler.toml` already exists; it never needs `--force`. `--force` may overwrite only the generated `wrangler.toml`; it must not delete data. Without `--force`, an existing `wrangler.toml` is never overwritten by a real setup run: setup fails loudly and exits.
- **Generated config has no secrets.** `wrangler.toml` is generated from `wrangler.example.toml` with real IDs, bucket names, vars, and the active `[triggers] crons = ["17 3 * * *"]`, and it stays git-ignored. `SETUP_TOKEN`, `TOTP_ENC_KEY`, and `VAPID_PRIVATE_KEY` are secrets; `KLIPY_API_KEY` is a public client key but is still uploaded as a secret to keep it out of the file. `VAPID_PUBLIC_KEY` and `VAPID_SUBJECT` may be vars. Never write a secret into `wrangler.toml` or `.env.example`.
- **Secrets travel on stdin, never argv or logs.** Secret upload uses `wrangler secret put` with the value on stdin. Do not echo a value, include it in an error, print it in `--dry-run`, or pass it as a command-line argument. Setup prints only the app origin and `<origin>/setup`; no token or key appears in a URL.
- **Deploy does not provision, migrate, or upload secrets.** `scripts/deploy.ts` builds the web app, deploys the API Worker, deploys Pages, and prints the app and setup URLs. Migrations and secret upload remain setup/manual steps so a deploy cannot silently change data or credentials.
- **The manual fallback is permanent.** `DEPLOY.md` must carry a manual command for every automated step, including `.env`, `wrangler.toml`, D1, both R2 buckets, Pages, migrations, each secret, Worker deploy, Pages deploy, domain/route wiring, and verification. If a script breaks, the deploy is still possible. Do not remove the manual path.
- **The repo scan is mandatory.** `pnpm check:repo` and CI must fail on tracked `.env`, `.dev.vars`, `wrangler.toml`, key files, obvious private-key markers, secret assignments outside tests and placeholders, Cloudflare account or D1 IDs, and optional operator-specific forbidden terms from `REPO_FORBIDDEN_TERMS`. Do not weaken, skip, or `continue-on-error` the scan to get a deploy out. Placeholders (`chat.example.com`, `<pages-project>`, obvious fake keys) and test fixtures are allowed. A real secret that reaches a tracked file must be rotated, not just deleted.
- **Capabilities and branding have one source.** `gifEnabled` and `pushEnabled` come from `/api/config`; missing keys hide the GIF button, picker, and empty grid, and the Notifications section, rather than showing a broken control. `SERVER_NAME` brands every runtime screen and the push title from `serverName`; the PWA manifest may use a neutral `Bothy` fallback because it is built before runtime config. Do not hardcode a per-instance name or domain in source.
- **Upgrades and backups stay documented.** Migrations are forward-only. Document `wrangler d1 export` for database backups; R2 holds ciphertext only and a local `/settings` export is not a server backup. Restoring to fresh resources, re-applying migrations, setting secrets, and deploying must remain possible without source edits.
- **Do not claim M10 verification early.** The clean-instance acceptance walk (admin, channel, invite, second member grant, message round trip, upgrade/backup checks, CI scan) must be recorded before M10 is called done.

## Admin invites and join gating rules (M11)

- **The invites UI is admin-only and lives in `/settings`.** The Invites section renders only for an admin session: a create form with a duration in whole hours (integer 1–24, default 24) and a fresh 6-digit `X-TOTP-Code`, then a one-time URL, then a list without codes showing active, used, revoked, or expired status and a revoke action on unused invites. There is no email field, no email sending, no invite recipient address, and no member-management UI in M11.
- **Duration is hours, capped at 24.** `INVITE_TTL_HOURS` (24), `INVITE_MIN_HOURS` (1), and `INVITE_MAX_HOURS` (24) live in `packages/shared/config.ts`; the old day constants must not return. `POST /api/invites` accepts `{ expiresInHours?: number }`, rejects non-integers and anything outside 1–24 with `bad_request`, and enforces the cap server-side. UI clamping is not the enforcement.
- **Codes are bearer credentials, shown once.** A code is 32 random bytes, base64url, stored only as a SHA-256 hash and compared in constant time. It is returned only by `POST /api/invites`, shown once in the UI with a copy button and a warning, and never appears in `GET /api/invites`, an audit row, a log, or a listing. Used, revoked, and expired codes are rejected with `invite_invalid`; codes are single use.
- **Fragment links only.** The UI builds `https://<origin>/join#<code>`. The code travels in the fragment and then in `POST /api/invites/validate` and `POST /api/register` bodies, never in a path, query string, referrer, or log. Do not add an email template or a server-sent invite URL.
- **Creation needs step-up; revocation is admin-only.** Creating an invite requires a fresh `X-TOTP-Code` (`totp_required` when missing, `invalid_credentials` when wrong or replayed) and writes an `invite.create` audit row. `DELETE /api/invites/:id` requires an admin session, revokes only an unused invite (`conflict` otherwise), and writes `invite.revoke`; a second revoke returns `conflict`.
- **`joinEnabled` is a deliberate tiny disclosure.** `GET /api/config` returns `joinEnabled: true` while at least one unused, unrevoked, unexpired invite exists, and false otherwise. It publishes only that boolean, never a code, count, creator, or expiry. The join page uses it to show "Joining is closed. No active invite. Ask an admin for an invite link." when false, and keeps the existing "Invite link missing." state when true with no fragment code. `/api/config` is public, so treat this as intentional metadata, not a secret.
- **A valid code wins over a stale flag.** The join page validates a supplied code normally even when its cached `joinEnabled` was false; a used, revoked, or expired code shows the existing invalid state. Do not cache invite state longer than the config, and do not block a valid code on a stale boolean.
- **No email, ever.** The app has no mail transport, no SMTP setting, and no "send invite" action. Admins copy the one-time link and share it over a channel they trust. Do not add a mail provider, a queue, or a recipient field.

## Logging and secret hygiene

Never log, echo, or return:

- secrets, tokens, session values, TOTP codes, invite or reset tokens
- private keys, key material, or decrypted message content
- message bodies, envelopes, or media plaintext
- full request bodies

Log only redacted request metadata. Error responses must not include internal detail. Auth errors are deliberately generic; do not reveal whether a username exists. Never pass secrets as command-line arguments or pipe them in ways that reach shell history or CI logs. Use interactive `wrangler secret put`, or feed the value on stdin from `pnpm run setup`; never put a secret on the command line.

## API and security rules

- **Same origin, no CORS.** The Worker never sends CORS headers. Documented `GET` reads may omit `Origin` because browsers do that for ordinary same-origin reads; a supplied origin must exactly match `ALLOWED_ORIGIN`. `Origin: null` is forbidden. Every mutation requires an exact origin match. `OPTIONS` is not allowed. `HEAD` is not documented and returns `method_not_allowed`.
- Only documented methods and content types per route. Wrong method returns `method_not_allowed`; wrong content type returns `unsupported_media_type`.
- Read bodies with a hard byte cap before parsing. Never trust `Content-Length`; cap chunked bodies the same way.
- All mutations require `X-Bothy: 1` and the exact origin. Session cookies are `HttpOnly`, `Secure`, `SameSite=Strict`, `Path=/`.
- Session, pending, invite, and reset tokens are 32 random bytes, base64url encoded, stored only as SHA-256 hashes, and compared in constant time.
- JSON responses use `Cache-Control: no-store`; every response uses `X-Content-Type-Options: nosniff`.
- Every route is wired to a rate-limit policy from `packages/shared/config.ts`. Sensitive routes use D1; high-frequency reads may use local buckets.
- **Invite and reset secrets stay out of URL paths, query strings, referrers, and logs.** Use fragment links (`/join#<code>`, `/reset#<token>`) and POST bodies only, so secrets do not reach servers, referrers, or analytics.
- **Admin step-up and audit.** Invite creation, role changes, member removal, and password reset require a fresh `X-TOTP-Code` step-up. Every admin mutation writes an `admin_audit` row. The final admin cannot be removed or demoted. Sessions are dropped on removal and reset.
- Feature flags hide unavailable capabilities cleanly. Missing KLIPY or VAPID config means the feature is absent, not a broken button.
- Security headers are implemented in M9: HSTS, CSP, `Referrer-Policy: no-referrer`, `Permissions-Policy`, and frame denial on both Pages and the Worker. Do not weaken them for convenience or add a second `_headers` source.

## Documentation rules

- Keep README, DEPLOY, and AGENTS honest about what exists. Never describe planned features as working.
- Use only placeholders and example values: `chat.example.com`, `<pages-project>`, `<your-repo-url>`.
- Deployment docs must include the manual path for every step. M10 adds `pnpm run setup` and `pnpm run deploy`; document them and keep the manual fallback for provisioning, config generation, migrations, secrets, deploy, routing, upgrades, and backups.
- D1 is required for migrations, seeding, auth, key delivery, channels, and messages. R2 (`MEDIA`) is required from M6 for encrypted media blobs; earlier milestones may leave it commented. GIFs never use R2, and push subscriptions live in D1 with no R2 or payload storage.
- Do not copy design documents from the Obsidian vault or any external notes into this repository. The vault is the operator's, so do not edit it, except when the operator explicitly asks for a specific vault update (as they did for the M7 GIF, M8 PWA/push, M9 hardening/retention/export, M10 self-hosting/packaging, and M11 admin invites/join gating changes). That is a one-off instruction, not a standing exception; summarize rules here instead.
- No license exists yet. Do not add one unless asked.

## Cloudflare environment setup

Before doing any Cloudflare environment setup — account or resource provisioning, Wrangler login, binding creation, or deployment — fetch and follow the current agent setup guidance:

```text
https://developers.cloudflare.com/agent-setup/prompt.md
```

Execute the OpenCode-relevant instructions from that document. Relevant Cloudflare skills are installed globally and should be loaded when the task matches them. The Cloudflare MCP server is registered but may require OAuth. If MCP authentication is needed, ask the operator to complete it through `/mcps`. **Do not run `opencode mcp auth` noninteractively.** Never ask for or handle the operator's Cloudflare credentials directly.

For M10 local setup and deployment, follow `DEPLOY.md` exactly. Prefer `pnpm run setup --dry-run` before `pnpm run setup`, keep secrets on stdin, do not add a deployment job to CI, do not commit credentials, and do not create resources beyond what the current instance needs. Route and custom-domain wiring remain manual Cloudflare steps.

## Definition of done

- `pnpm typecheck` passes with strict TypeScript and no `any`.
- `pnpm test` passes, with new tests covering the milestone's acceptance criteria.
- `pnpm build` succeeds.
- `pnpm check:repo` passes, including the CI run.
- `pnpm run setup --dry-run` validates a filled `.env` without mutations, and `pnpm run setup --force` is safe to re-run without duplicating or deleting resources.
- The milestone's acceptance checklist is walked manually against a deployed instance when applicable.
- A fresh clone still deploys using `DEPLOY.md` alone, with no undocumented step and no source edits.
- The M10 clean-instance walk is recorded before M10 is called done: admin, channel, invite, second member key grant, message round trip, upgrade, backup, and CI scan.
- The M11 invite walk is recorded before M11 is called done: create a 1–24 hour invite from `/settings` with step-up, copy the one-time URL, list statuses without codes, revoke an unused invite, confirm `/join` is inactive with no active invite, join with a valid link, reject expired/used/revoked codes, enforce the 24 hour maximum, and confirm no email is sent.
- No secret, key, token, password, or plaintext appears in logs, errors, URLs, or the repository.
- No out-of-scope feature, no hardcoded instance value, and no new dependency without a stated reason.
