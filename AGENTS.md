# AGENTS.md

Rules for coding agents working in this repository. Read this before changing code. It is self-contained: do not rely on design documents outside the repo at implementation time, and never copy those documents into the repo.

## What Bothy is

Bothy is a private chat server for a small group. Text and uploaded media are end-to-end encrypted; GIFs are hotlinked from KLIPY as a deliberate privacy exception. Many accounts, many channels, one server. It runs as a PWA with a static frontend on Cloudflare Pages and a JSON API on Cloudflare Workers. Every deployment is independent; the same code is configured per instance through environment variables. There is no open signup, no hosted service, and no server-side access to message plaintext.

## Current status: M8 PWA and Web Push

The repository is at M8. M7 GIFs are complete and pushed. It is a working text, inline-media, and GIF chat server: real accounts, encrypted text and media messages, channels, and history. It contains the workspace skeleton, the full D1 schema and typed queries, migrations and seed tooling, server auth (setup-token bootstrap, invite registration, salt, password/TOTP login, sessions, logout, step-up), admin invite/member/reset/audit routes, rate limits, API hardening, the health/config routes, CI, the shared client crypto module (X-Wing, hybrid bundles, Argon2id/HKDF, `0x01`/`0x02` framing, envelope types), server key delivery and rotation, the browser setup/join/login/unlock/waiting/reset onboarding, channel CRUD with archive/order, the `/api/sync` cursor, the local channel/message cache, the sidebar and mobile drawer, unread badges, a decrypted timeline with sender grouping, the `POST /api/messages` send path, the plaintext outbox with retry/backoff and rotation re-encryption, pending and failed states, and the composer. M6 adds client-side image downscaling and thumbnails, per-file media encryption, `POST /api/media` and `GET /api/media/:id` backed by R2, inline image and video rendering, over-cap handling, and the expired-media placeholder.

M7 adds the client-direct KLIPY GIF picker. The browser calls `api.klipy.com` directly for search and trending, and loads GIF media directly from KLIPY's static hosts. `/api/config` returns `gifEnabled`, `gifProvider: "klipy"`, and a public `gifClientKey` only when `KLIPY_API_KEY` is set. GIF messages still travel inside the normal encrypted envelope as `kind: "gif"`, so the server sees only ciphertext. There is no `/api/gifs/search` route, no server proxy or cache, and no R2 storage for GIFs. M7 is implemented and covered by tests; keep it that way when changing the picker.

M8 adds the installable PWA and Web Push. `vite-plugin-pwa` builds the manifest and injects the app shell into `apps/web/src/sw.ts`, which precaches only static build assets and handles `push` and `notificationclick`. `/api/config` returns `pushEnabled` and a public `vapidPublicKey` only when both VAPID keys are configured. `POST` and `DELETE /api/push/subscribe` store per-device subscriptions in `push_subscriptions`; a genuinely new message schedules an empty-payload push fan-out with `ctx.waitUntil` to active subscribers except the sender, capped at `PUSH_FANOUT_MAX` (40). `/settings` shows read-only Profile details and a Notifications section when push is enabled. The install prompt is dismissible, shown once, and never blocks chat. M8 is implemented and covered by automated tests; manual install and notification checks still need a deployed instance.

**GIFs are a deliberate privacy exception.** KLIPY sees each member's IP address and their search and GIF requests, recipients contact KLIPY directly, and GIF media is neither end-to-end encrypted nor stored by Bothy. Uploaded images and video remain E2E encrypted. Say this plainly in docs and UI copy; do not imply GIFs get the M6 protection.

**Push carries no message content.** Push requests have an empty body and no encrypted payload. The service worker shows one generic notification using `SERVER_NAME` when it can fetch `/api/config`, otherwise "New message", with a generic body. The server never sends a sender, channel, or message body through push. Do not add a payload, AES-GCM encryption, or notification previews.

Retention, exports, the admin settings/invite/member UI, the audit UI, the avatar UI, and the setup/deploy scripts are **not implemented**. The M8 `/settings` screen is limited to read-only Profile details, logout, and per-device notification opt-in. Do not claim missing features work, do not assume their endpoints exist, and do not build later-milestone features unless the task explicitly asks for that milestone.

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

Each milestone has acceptance criteria. Do not mark one done until its criteria are tested. Do not add out-of-scope features, even small ones. At the end of each completed milestone/phase, commit the verified work and push it to `main`; monitor GitHub Actions and fix any failure before treating the phase as complete. Never commit or push incomplete, failing, or unreviewed work.

## Out of scope

Do not add: a hosted service or billing, open signup, multiple servers in one deployment, private/per-channel membership or keys, direct messages, voice/video, presence, typing indicators, reactions, message editing, server-side password or private-key recovery, server-side rendering, or any feature not in the current milestone.

## Repository layout and commands

```text
apps/web/                 Vite + React + TypeScript PWA; build output apps/web/dist
apps/api/                 Cloudflare Worker; entry apps/api/src/index.ts
packages/shared/          Shared types, envelope, config constants, client crypto
migrations/               Forward-only D1 migrations; 0001_init.sql is M1
scripts/seed.ts           Destructive development seed (Node 26 TypeScript)
wrangler.toml             Generated/local, git-ignored; root config points at apps/api/src/index.ts
wrangler.example.toml     Committed binding placeholders
```

`apps/web/` now has a real onboarding flow. There is no seeded preview surface: the M1 preview was removed when browser onboarding landed.

Node.js 26.15.0 or later is required. `scripts/seed.ts` runs directly with `node scripts/seed.ts`; it has no build step and adds no dependencies.

Run from the repository root:

```bash
pnpm install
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
- The D1 database name comes from `INSTANCE_SLUG`, defaulting to `bothy`. The root `db:migrate:*` scripts use `bothy`; if the slug differs, update those scripts and the documented commands. The seed script reads `INSTANCE_SLUG` from the environment.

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
- **Settings scope is fixed.** `/settings` has read-only Profile details and a Notifications section only when `pushEnabled`. It may show iOS "Share -> Add to Home Screen" guidance when push is unavailable because the app is not installed. Admin settings, invites, members, audit, exports, avatar upload, and self-password-change UI remain out of scope.
- **Install prompt is unobtrusive.** Show it once, only when not standalone, with a Chromium install button or iOS Safari instructions. It is dismissible and must never block chat.
- **Feature flags hide push cleanly.** Missing VAPID config means no `pushEnabled`, no `vapidPublicKey`, no Notifications section, and no broken control.

## Logging and secret hygiene

Never log, echo, or return:

- secrets, tokens, session values, TOTP codes, invite or reset tokens
- private keys, key material, or decrypted message content
- message bodies, envelopes, or media plaintext
- full request bodies

Log only redacted request metadata. Error responses must not include internal detail. Auth errors are deliberately generic; do not reveal whether a username exists. Never pass secrets as command-line arguments or pipe them in ways that reach shell history or CI logs. Use interactive `wrangler secret put` for deployed secrets.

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
- Security headers, CSP, HSTS, `Referrer-Policy: no-referrer`, `Permissions-Policy`, and frame denial belong in the hardening milestone; do not weaken them for convenience.

## Documentation rules

- Keep README, DEPLOY, and AGENTS honest about what exists. Never describe planned features as working.
- Use only placeholders and example values: `chat.example.com`, `<pages-project>`, `<your-repo-url>`.
- Deployment docs must include the manual path for every step. In M8 there are still no `pnpm setup` or `pnpm deploy` scripts; do not invent them. Later milestones may add them, but the manual fallback must remain.
- D1 is required for migrations, seeding, auth, key delivery, channels, and messages. R2 (`MEDIA`) is required from M6 for encrypted media blobs; earlier milestones may leave it commented. GIFs never use R2, and push subscriptions live in D1 with no R2 or payload storage.
- Do not copy design documents from the Obsidian vault or any external notes into this repository. The vault is the operator's, so do not edit it, except when the operator explicitly asks for a specific vault update (as they did for the M7 GIF and M8 PWA/push changes). That is a one-off instruction, not a standing exception; summarize rules here instead.
- No license exists yet. Do not add one unless asked.

## Cloudflare environment setup

Before doing any Cloudflare environment setup — account or resource provisioning, Wrangler login, binding creation, or deployment — fetch and follow the current agent setup guidance:

```text
https://developers.cloudflare.com/agent-setup/prompt.md
```

Execute the OpenCode-relevant instructions from that document. Relevant Cloudflare skills are installed globally and should be loaded when the task matches them. The Cloudflare MCP server is registered but may require OAuth. If MCP authentication is needed, ask the operator to complete it through `/mcps`. **Do not run `opencode mcp auth` noninteractively.** Never ask for or handle the operator's Cloudflare credentials directly.

For M8 local setup and deployment, follow `DEPLOY.md` exactly: manual commands, no deployment job in CI, no credentials committed, and no resource creation beyond what the current milestone needs.

## Definition of done

- `pnpm typecheck` passes with strict TypeScript and no `any`.
- `pnpm test` passes, with new tests covering the milestone's acceptance criteria.
- `pnpm build` succeeds.
- The milestone's acceptance checklist is walked manually against a deployed instance when applicable.
- A fresh clone still deploys using `DEPLOY.md` alone, with no undocumented step.
- No secret, key, token, password, or plaintext appears in logs, errors, URLs, or the repository.
- No out-of-scope feature, no hardcoded instance value, and no new dependency without a stated reason.
