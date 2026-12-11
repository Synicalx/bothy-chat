# AGENTS.md

Rules for coding agents working in this repository. Read this before changing code. It is self-contained: do not rely on design documents outside the repo at implementation time, and never copy those documents into the repo.

## What Bothy is

Bothy is a private, end-to-end encrypted chat server for a small group. Many accounts, many channels, one server. It runs as a PWA with a static frontend on Cloudflare Pages and a JSON API on Cloudflare Workers. Every deployment is independent; the same code is configured per instance through environment variables. There is no open signup, no hosted service, and no server-side access to message plaintext.

## Current status: M0 skeleton

The repository is at M0. It contains the workspace skeleton, the health and config API routes, environment parsing, documentation, and CI. Account setup, auth, TOTP, invites, encryption, key grants, channels, messaging, media, GIFs, push, retention, and the setup/deploy scripts are **not implemented**. Do not claim they work, do not assume their endpoints exist, and do not build later-milestone features unless the task explicitly asks for that milestone.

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
| M7 | GIF search proxy |
| M8 | PWA and Web Push |
| M9 | Hardening, retention, moderation, audit, exports |
| M10 | Self-hosting scripts, packaging, final deploy docs |

Each milestone has acceptance criteria. Do not mark one done until its criteria are tested. Do not add out-of-scope features, even small ones. At the end of each completed milestone/phase, commit the verified work and push it to `main`; monitor GitHub Actions and fix any failure before treating the phase as complete. Never commit or push incomplete, failing, or unreviewed work.

## Out of scope

Do not add: a hosted service or billing, open signup, multiple servers in one deployment, private/per-channel membership or keys, direct messages, voice/video, presence, typing indicators, reactions, message editing, server-side password or private-key recovery, server-side rendering, or any feature not in the current milestone.

## Repository layout and commands

```text
apps/web/                 Vite + React + TypeScript PWA; build output apps/web/dist
apps/api/                 Cloudflare Worker; entry apps/api/src/index.ts
packages/shared/          Shared types, envelope format, config constants
wrangler.toml             Generated/local, git-ignored; root config points at apps/api/src/index.ts
wrangler.example.toml     Committed binding placeholders
```

Run from the repository root:

```bash
pnpm install
pnpm dev
pnpm build
pnpm typecheck
pnpm test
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

## TypeScript and validation

- `strict: true` everywhere.
- **No `any`.** Use `unknown` plus validation.
- Shared envelope and API types belong in `packages/shared`.
- **Zod validates every request before any database access.** Bodies, queries, and params. Unknown fields are rejected.
- Role checks live in one middleware, not scattered through routes.
- Env is parsed once; no raw `env.X` reads scattered through route code.
- Do not add a dependency without a one-line reason in the pull request. Pin crypto libraries.

## Crypto rules (later milestones, but binding now)

- **One shared crypto module.** All primitives and envelope handling go through it. No ad hoc crypto in components, routes, or utilities. Thin wrappers are acceptable; alternate implementations are not.
- **No AES-GCM anywhere**, client or server. Server-side at-rest encryption uses the same XChaCha20-Poly1305 framing as the client.
- **No `crypto_box_seal` and no classical-only key delivery.** Server keys are sealed with hybrid X-Wing (X25519 + ML-KEM-768), never X25519 alone.
- **Suite is `xwing-v1`.** There is no operator setting for it; changing it is a code change plus migration.
- **Framing:** `0x01` is the symmetric XChaCha20-Poly1305 blob format (also used for the wrapped private bundle and TOTP secrets at rest). `0x02` is the hybrid seal, with suite byte `0x01` for `xwing-v1`, X-Wing ciphertext, nonce, and ciphertext. A `0x02` seal is bound to its key version and account through AAD. Do not improvise framing, reuse a version byte, or hand-roll the X-Wing combiner; follow the published specification and test vectors.
- **Plaintext outbox.** The local outbox stores the plaintext envelope and encrypts at send time, so a key rotation mid-queue can re-encrypt instead of failing. Never send plaintext to the server.
- The server never sees passwords, message plaintext, private keys, or per-file media keys. Do not add a server-side recovery backdoor.
- Every invariant needs a unit test, including suite mismatch, tamper rejection, and rotation races.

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
- Every route is wired to a rate-limit policy from `packages/shared/config.ts`. Sensitive routes use D1; high-frequency reads may use local buckets. M0's public `health` and `config` reads are the documented exception until the M2 rate-limit middleware lands.
- **Invite and reset secrets stay out of URL paths, query strings, referrers, and logs.** Use fragment links (`/join#<code>`, `/reset#<token>`) and POST bodies only, so secrets do not reach servers, referrers, or analytics.
- **Admin step-up and audit.** Invite creation, role changes, member removal, and password reset require a fresh `X-TOTP-Code` step-up. Every admin mutation writes an `admin_audit` row. The final admin cannot be removed or demoted. Sessions are dropped on removal and reset.
- Feature flags hide unavailable capabilities cleanly. Missing Tenor or VAPID config means the feature is absent, not a broken button.
- Security headers, CSP, HSTS, `Referrer-Policy: no-referrer`, `Permissions-Policy`, and frame denial belong in the hardening milestone; do not weaken them for convenience.

## Documentation rules

- Keep README, DEPLOY, and AGENTS honest about what exists. Never describe planned features as working.
- Use only placeholders and example values: `chat.example.com`, `<pages-project>`, `<your-repo-url>`.
- Deployment docs must include the manual path for every step. In M0 there are no `pnpm setup` or `pnpm deploy` scripts; do not invent them. Later milestones may add them, but the manual fallback must remain.
- D1 and R2 bindings may stay commented during M0 because health/config do not use them. Document that later milestones enable them.
- Do not copy design documents from the Obsidian vault or any external notes into this repository, and do not edit the vault. Summarize rules here instead.
- No license exists yet. Do not add one unless asked.

## Cloudflare environment setup

Before doing any Cloudflare environment setup — account or resource provisioning, Wrangler login, binding creation, or deployment — fetch and follow the current agent setup guidance:

```text
https://developers.cloudflare.com/agent-setup/prompt.md
```

Execute the OpenCode-relevant instructions from that document. Relevant Cloudflare skills are installed globally and should be loaded when the task matches them. The Cloudflare MCP server is registered but may require OAuth. If MCP authentication is needed, ask the operator to complete it through `/mcps`. **Do not run `opencode mcp auth` noninteractively.** Never ask for or handle the operator's Cloudflare credentials directly.

For M0 deployment, follow `DEPLOY.md` exactly: manual commands, no deployment job in CI, no credentials committed, and no resource creation beyond what the current milestone needs.

## Definition of done

- `pnpm typecheck` passes with strict TypeScript and no `any`.
- `pnpm test` passes, with new tests covering the milestone's acceptance criteria.
- `pnpm build` succeeds.
- The milestone's acceptance checklist is walked manually against a deployed instance when applicable.
- A fresh clone still deploys using `DEPLOY.md` alone, with no undocumented step.
- No secret, key, token, password, or plaintext appears in logs, errors, URLs, or the repository.
- No out-of-scope feature, no hardcoded instance value, and no new dependency without a stated reason.
