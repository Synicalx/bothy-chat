# Bothy

Bothy is a private chat server for a small group. Many accounts, many channels, one server. Text and inline media, end-to-end encrypted, running as a PWA on Cloudflare's free tier. It is closer to a small private Discord than a two-person IRC: a channel list, a member list, and invites by code. No presence, no calls, no open signup.

Bothy is also re-deployable. Anyone can clone this repository, point it at their own Cloudflare account, set a few environment values, and run their own independent server. The application code is the same for everyone; only configuration differs. See [DEPLOY.md](DEPLOY.md).

## Status: M0 skeleton

The current implementation is the **M0 skeleton**. It is not a working chat server yet.

What exists at M0:

- A pnpm workspace with `apps/web` (Vite + React + TypeScript), `apps/api` (Cloudflare Worker), and `packages/shared`.
- Worker routes `GET /api/health` and `GET /api/config`.
- Environment parsing that fails loudly when required values are missing.
- `wrangler.example.toml`, `.env.example`, this README, [DEPLOY.md](DEPLOY.md), [AGENTS.md](AGENTS.md), and CI.

What does **not** exist yet: account setup, passwords, TOTP, sessions, invites, end-to-end encryption, key grants and rotation, channels, messaging, media, GIF search, PWA install/service-worker support, push notifications, retention, and the setup/deploy helper scripts. Do not assume any of those work based on the design described below. They are later milestones.

## Requirements

- **Node.js 26.15.0 or later**
- **pnpm**, via Corepack (`corepack enable`) or a normal pnpm install. The exact version is pinned by the root `packageManager` field.
- A Cloudflare account for deployment. The free tier is sufficient.

No global Wrangler install is needed; it is run through pnpm.

## Architecture

Bothy uses a static frontend plus a small JSON API. There is no server-side rendering.

```text
Browser (PWA)
  ├── static app shell from Cloudflare Pages
  ├── local IndexedDB store (messages, channels, members, outbox)
  └── client-side crypto (later milestone)
             │ HTTPS, ciphertext only
             ▼
Cloudflare edge
  ├── Pages ............... static hashed assets, no dynamic HTML
  └── Worker on /api/*
        ├── D1 ............. accounts, channels, sessions, ciphertext rows (later)
        └── R2 ............. encrypted media blobs (later)
```

Key architectural rules:

- **Same origin.** Pages serves the app; the Worker serves `/api/*` on the same hostname. The Worker sends no CORS headers.
- **Env-only instance configuration.** Server name, origin, and secrets come from environment variables and are read once at boot. There are no in-app instance settings and no source edits per deployment.
- **The server never sees plaintext.** Message encryption and key handling happen in the browser. The Worker stores ciphertext and opaque blobs. Server-side crypto is limited to things such as TOTP-secret encryption and token hashing in later milestones.
- **Free-tier sized.** The design targets roughly 15 to 25 daily active people on Cloudflare's free plan.

### Repository layout

```text
.
├── apps/
│   ├── api/                 # Cloudflare Worker, entry at apps/api/src/index.ts
│   └── web/                 # Vite React PWA, static build in apps/web/dist
├── packages/
│   └── shared/              # shared types, envelope format, config constants
├── .github/workflows/ci.yml # typecheck, test, build on push and PR
├── .env.example             # every config value, commented
├── wrangler.example.toml    # binding placeholders; copied to ignored wrangler.toml
├── README.md
├── DEPLOY.md
└── AGENTS.md
```

`wrangler.toml`, `.env`, and `.dev.vars` are git-ignored. A fresh clone intentionally has none of them.

## Configuration

All per-deployment values are environment variables. The required ones for M0 are:

| Name | Required | Default | Purpose |
| --- | --- | --- | --- |
| `SERVER_NAME` | No | `Chat` | Branding shown in the UI and returned by `/api/config` |
| `INSTANCE_SLUG` | No | `bothy` | Prefix for Cloudflare resource names; not user-visible |
| `SETUP_TOKEN` | Yes | none | Gates first-run admin creation in a later milestone |
| `TOTP_ENC_KEY` | Yes | none | Encrypts stored TOTP secrets in a later milestone; set once |
| `ALLOWED_ORIGIN` | Yes | none | Exact app origin, for example `https://chat.example.com` |

Optional values (`TENOR_API_KEY`, `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `ALLOW_SELF_PASSWORD_CHANGE`) will enable optional capabilities in later milestones. When absent, those capabilities stay hidden; they are never broken buttons. None of the optional features are implemented in M0.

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
| `pnpm --filter @bothy/web build` | Build only the static web app into `apps/web/dist` |
| `pnpm --filter @bothy/api run deploy` | Deploy the API Worker |

Deployment is a manual process in M0. Follow [DEPLOY.md](DEPLOY.md); do not expect `pnpm setup` or `pnpm deploy` scripts, which arrive in a later milestone.

## Deploying

See [DEPLOY.md](DEPLOY.md) for the fresh-clone M0 path: local configuration, Wrangler secrets, build and test, API Worker deployment, static Pages deployment, same-origin routing, and verification of `/api/health` and `/api/config`.

## Working on the code

See [AGENTS.md](AGENTS.md) for the fixed project rules: milestone order, scope limits, configuration and typing rules, crypto constraints, logging restrictions, API hardening, and Cloudflare environment setup. It is written to be self-contained for coding agents.

## License

No license has been chosen yet. Do not assume permission to redistribute.
