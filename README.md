# Bothy

Bothy is a private chat server for a small group. Many accounts, many channels, one server. Text and uploaded media are end-to-end encrypted; GIFs are hotlinked from KLIPY as a deliberate exception. It runs as a PWA on Cloudflare's free tier. It is closer to a small private Discord than a two-person IRC: a channel list, a member list, and invites by code. No presence, no calls, no open signup.

Bothy is also re-deployable. Anyone can clone this repository, point it at their own Cloudflare account, set a few environment values, and run their own independent server. The application code is the same for everyone; only configuration differs. See [DEPLOY.md](DEPLOY.md).

## Status: M7 GIF picker (client-direct KLIPY)

M6 encrypted media is complete and pushed. The current milestone is **M7 GIF picker**, implemented and covered by tests. M7 adds an optional GIF picker that searches KLIPY from the browser and sends the selected GIF inside the normal encrypted message envelope. The browser also loads the GIF media directly from KLIPY, so the Worker never proxies, caches, downloads, re-uploads, encrypts, or stores GIF media on R2.

**GIFs are a deliberate privacy exception.** Unlike uploaded images and video, GIFs are not end-to-end encrypted and are not stored by Bothy. KLIPY sees each member's IP address and their search and GIF requests, and every recipient's browser contacts KLIPY directly to render the GIF. The encrypted envelope still hides the surrounding message and the selected GIF metadata from the server. Members who need every attachment to be E2E encrypted should use the image and video uploader; GIFs are not available offline unless the browser has already cached them.

What exists from M0 to M6:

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

M7 scope (implemented):

- A client-direct KLIPY GIF picker: search and trending come from `api.klipy.com`, and the selected media is loaded from KLIPY's static hosts.
- `GET /api/config` returns `gifEnabled`, `gifProvider: "klipy"`, and a public `gifClientKey` only when `KLIPY_API_KEY` is set.
- GIF messages use `kind: "gif"` in the normal encrypted envelope, with provider metadata (`provider`, `id`, `url`, `previewUrl`, `width`, `height`, optional `title`). The server sees only ciphertext.
- Envelope validation accepts only `https` KLIPY media hosts. There is no `/api/gifs/search` route and no server-side GIF cache, proxy, download, re-upload, or R2 row.

What does **not** exist yet: PWA install/service-worker support, push notifications, retention, exports, the admin invite/member UI, the avatar UI, and the setup/deploy helper scripts. Do not assume any of the missing features work based on the design described below. They are later milestones.

## Requirements

- **Node.js 26.15.0 or later**
- **pnpm**, via Corepack (`corepack enable`) or a normal pnpm install. The exact version is pinned by the root `packageManager` field.
- A Cloudflare account for deployment. The free tier is sufficient, including the R2 bucket used for encrypted media from M6.

No global Wrangler install is needed; it is run through pnpm.

## Architecture

Bothy uses a static frontend plus a small JSON API. There is no server-side rendering.

```text
Browser (PWA)
  ├── static app shell from Cloudflare Pages
  ├── KLIPY GIF search and media (client-direct, only when enabled)
  ├── local IndexedDB store (key cache, channels, members, messages, media, read state, outbox)
  └── client-side crypto (Argon2id, HKDF, XChaCha20, X25519, ML-KEM-768, X-Wing)
             │ HTTPS, ciphertext and opaque seals only
             ▼
Cloudflare edge
  ├── Pages ............... static hashed assets, no dynamic HTML
  └── Worker on /api/*
        ├── D1 ............. accounts, channels, sessions, ciphertext rows
        └── R2 ............. encrypted media blobs (from M6)
```

Key architectural rules:

- **Same origin.** Pages serves the app; the Worker serves `/api/*` on the same hostname. The Worker sends no CORS headers.
- **Env-only instance configuration.** Server name, origin, and secrets come from environment variables and are read once at boot. There are no in-app instance settings and no source edits per deployment.
- **The server never sees plaintext.** Message encryption and key handling happen in the browser. The Worker stores ciphertext and opaque blobs. Server-side crypto is limited to TOTP-secret encryption at rest and token hashing.
- **GIFs are the one non-E2E attachment path.** The browser calls KLIPY directly for both search and media. Uploaded images and video stay client-encrypted in R2, and the GIF metadata still travels inside the encrypted envelope.
- **Free-tier sized.** The design targets roughly 15 to 25 daily active people on Cloudflare's free plan.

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
│   └── seed.ts              # destructive development seed
├── .github/workflows/ci.yml # typecheck, test, build on push and PR
├── .env.example             # every config value, commented
├── wrangler.example.toml    # binding placeholders; copied to ignored wrangler.toml
├── README.md
├── DEPLOY.md
└── AGENTS.md
```

`wrangler.toml`, `.env`, and `.dev.vars` are git-ignored. A fresh clone intentionally has none of them.

## Configuration

All per-deployment values are environment variables. The required ones are:

| Name | Required | Default | Purpose |
| --- | --- | --- | --- |
| `SERVER_NAME` | No | `Chat` | Branding shown in the UI and returned by `/api/config` |
| `INSTANCE_SLUG` | No | `bothy` | D1 database name and prefix for Cloudflare resource names; not user-visible |
| `SETUP_TOKEN` | Yes | none | Gates first-run admin creation until the first account exists |
| `TOTP_ENC_KEY` | Yes | none | Encrypts stored TOTP secrets at rest; set once |
| `ALLOWED_ORIGIN` | Yes | none | Exact app origin, for example `https://chat.example.com` |

Optional values enable optional capabilities:

| Name | Purpose |
| --- | --- |
| `KLIPY_API_KEY` | Enables the M7 client-direct GIF picker. This is a **public client key**, not a secret: the Worker returns it through `/api/config` as `gifClientKey` so the browser can call `api.klipy.com` directly. |
| `ALLOW_SELF_PASSWORD_CHANGE` | Enables the self-service password change screen. Admin-issued reset works regardless. |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` | Reserved for Web Push in M8. Not implemented yet. |

When an optional value is absent, the capability stays hidden; it is never a broken button. `/api/config` returns `gifEnabled: false` and omits the provider key when `KLIPY_API_KEY` is unset, so the GIF button and picker do not render. Push is not implemented yet, so VAPID values have no effect today.

Treat `KLIPY_API_KEY` as public configuration. It is visible in the browser and in `/api/config`; do not reuse a confidential key for it. Test keys are limited to 100 requests per hour. Production access is requested through the KLIPY Partner Panel.

The API validates its environment at boot and refuses to serve with a clear error if a required value is missing. A half-configured Worker should not answer requests.

## Commands

Run these from the repository root. Before `pnpm dev`, complete DEPLOY.md steps 2–3 so the ignored `.dev.vars` and `wrangler.toml` exist; a fresh clone intentionally has neither.

| Command | What it does |
| --- | --- |
| `pnpm install` | Install all workspace dependencies |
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

The current milestone uses D1 for auth, key delivery, channels, messages, and the schema. The root `wrangler.toml` must contain an active `[[d1_databases]]` block with `binding = "DB"`, a `database_name`, and the `database_id` from your Cloudflare account. Media uploads and downloads also need an active `[[r2_buckets]]` block with `binding = "MEDIA"` and a bucket name. GIFs do not use R2: they are hotlinked from KLIPY and never stored by Bothy. For a new database and bucket:

```bash
pnpm wrangler d1 create bothy
pnpm wrangler r2 bucket create bothy-media
pnpm wrangler r2 bucket create bothy-media-preview
```

Copy the returned ID into the ignored `wrangler.toml`. The default database name is `bothy`. If your `INSTANCE_SLUG` is different, use that name when creating the database and replace `bothy` in the root `db:migrate:*` scripts; the seed script reads `INSTANCE_SLUG` from the environment.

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

See [DEPLOY.md](DEPLOY.md) for the fresh-clone path: local configuration, Wrangler secrets, D1 and R2 creation, migrations, the development seed, build and test, API Worker deployment, static Pages deployment, same-origin routing, and verification of `/api/health` and `/api/config`. An optional KLIPY client key enables the GIF picker; without it, the picker is hidden.

Deployment is still a manual process. Do not expect `pnpm setup` or `pnpm deploy` scripts, which arrive in a later milestone.

## Working on the code

See [AGENTS.md](AGENTS.md) for the fixed project rules: milestone order, scope limits, configuration and typing rules, crypto constraints, logging restrictions, API hardening, and Cloudflare environment setup. It is written to be self-contained for coding agents.

## License

No license has been chosen yet. Do not assume permission to redistribute.
