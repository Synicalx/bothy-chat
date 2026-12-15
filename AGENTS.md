<!-- Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE. -->

# AGENTS.md

Instructions for coding agents working on Bothy.

## Project

Bothy is a private, invite-only group chat server. Text and uploaded media are end-to-end encrypted. GIFs are the one exception: the browser fetches them directly from KLIPY. The app runs as a PWA on Cloudflare Pages, with a Worker API, D1, and R2. Every deployment is independent and configured through environment variables.

Read [README.md](README.md) and [DEPLOY.md](DEPLOY.md) before changing code. This file covers repository rules. Do not copy private design notes into the repo.

## Commands

Run everything from the repository root.

```bash
pnpm install
pnpm dev
pnpm test
pnpm typecheck
pnpm build
pnpm check:repo
```

Provisioning and deployment:

```bash
pnpm run setup --dry-run
pnpm run setup
pnpm run setup --force
pnpm run deploy
```

Use `pnpm run setup` and `pnpm run deploy`. Bare `pnpm setup` and `pnpm deploy` are pnpm built-ins, not this project's scripts.

`pnpm dev` needs `.dev.vars` and `wrangler.toml` from DEPLOY.md. A fresh clone intentionally has neither.

## Repository layout

```text
apps/web/                 Vite + React + TypeScript PWA
apps/api/                 Cloudflare Worker API
packages/shared/          Shared types, envelope, config, client crypto
migrations/               Forward-only D1 migrations
scripts/                  setup, deploy, seed, and repo checks
wrangler.example.toml     Committed binding placeholders
wrangler.toml             Generated/local, git ignored
```

## Setup and deployment

- The installing agent is responsible for provisioning Cloudflare resources, deploying the app, and attaching the custom domain and `/api/*` route through the Cloudflare API or dashboard.
- Ask the operator only for the smallest authorization or account access needed. Do not ask them to perform the whole dashboard setup manually.
- Prefer `pnpm run setup --dry-run` before a real setup.
- `pnpm run setup` is idempotent and keeps secrets out of command arguments and logs. Secrets travel on stdin.
- `pnpm run deploy` builds the web app and deploys the Worker and Pages app. It does not provision resources, migrate data, or upload secrets.
- Never commit `.env`, `.dev.vars`, `wrangler.toml`, generated resource IDs, or secrets.
- Follow the Cloudflare setup guidance at `https://developers.cloudflare.com/agent-setup/prompt.md` before doing Cloudflare environment setup.

## Backups and restores

- **Redeploying does not wipe data.** `pnpm run deploy` replaces code only; it does not delete or reset D1/R2. Only fresh resources, a manual deletion, or the destructive seed lose data.
- **Ask before an existing-instance setup, upgrade, or restore.** Request:
  - a current D1 export (`pnpm wrangler d1 export <slug> --remote --output backup.sql`);
  - the existing `.env`, or at minimum `TOTP_ENC_KEY` and any optional keys;
  - the generated `wrangler.toml`.
- Never commit, paste into source or chat, or log `.env` values, D1 dumps, or secrets. Treat a D1 dump as sensitive ciphertext and metadata, not a public archive.
- **Fresh independent instance:** generate new `SETUP_TOKEN`, `TOTP_ENC_KEY`, and VAPID keys. Never copy keys from another deployment. Ask whether GIFs and push are wanted; request a KLIPY client key only if GIFs are wanted.
- **Same-data restore or migration:** reuse the existing `TOTP_ENC_KEY`, or stored authenticator secrets cannot be decrypted. Reuse the existing VAPID keys only if you need to preserve current push subscriptions; otherwise generate new keys and have members re-subscribe.
- **R2 is optional to back up.** It holds encrypted media/avatars only. Losing it loses cached media, not text, and retention still applies. Mirror it only if the operator wants it.
- **The local `/settings` export is not a server backup.** It is plaintext, device-local, and excludes keys, tokens, TOTP secrets, and the outbox. Never present it as a replacement for D1.
- **The seed is destructive.** `scripts/seed.ts` resets its target database and is development-only. Never run it against real data. Remote seeding still requires explicit `--remote --yes`.

## Configuration

- Instance configuration comes from environment variables only. Parse it once at boot into a typed config object.
- Never hardcode a real domain, account ID, database ID, bucket name, personal name, or secret. Use `chat.example.com` and obvious placeholders in docs and examples.
- Put every build tunable in `packages/shared/config.ts`: poll intervals, page sizes, limits, TTLs, crypto identifiers, and rate-limit policies.
- Required values must fail loudly at boot. A half-configured Worker must not serve requests.
- Missing optional values hide the feature. They must never produce a broken control.
- `SECURITY_CONTACT` is optional deploy configuration: a public `mailto:` or `https:` URL written into `/.well-known/security.txt`. It is not a secret and must never be committed.

## Code rules

- TypeScript is strict everywhere. Do not use `any`. Use `unknown` and validate it.
- Validate every request body, query, and path parameter with zod before any database access.
- Keep shared API, envelope, and config types in `packages/shared`.
- Keep role and session checks in shared guards, not scattered through routes.
- No raw SQL string building. Use parameterized D1 prepared statements.
- Do not add a dependency without a reason. Pin crypto libraries.
- Keep feature flags honest. Do not advertise a capability that the running build cannot serve.

## API and security rules

- Same origin only. Never send CORS headers.
- A documented GET may omit `Origin`. A supplied origin must exactly match `ALLOWED_ORIGIN`. `Origin: null` is forbidden.
- Every mutation requires an exact origin match and `X-Bothy: 1`.
- Accept only the documented method and content type per route. Wrong method returns 405 and wrong content type returns 415.
- Read request bodies with a hard byte cap before parsing. Do not trust `Content-Length`.
- JSON responses use `Cache-Control: no-store` and `X-Content-Type-Options: nosniff`.
- Session, pending, invite, and reset tokens are 32 random bytes, base64url encoded, stored only as SHA-256 hashes, and compared in constant time.
- Invite and reset secrets live in URL fragments and POST bodies only. Never put them in paths, query strings, referrers, or logs.
- Admin invite creation, role changes, member removal, and password reset require a fresh `X-TOTP-Code`.
- Every admin mutation writes an `admin_audit` row. The final active admin cannot be removed or demoted.
- Every route has a rate-limit policy from `packages/shared/config.ts`. Sensitive routes use D1. High-frequency reads may use local buckets.
- Never log bodies, tokens, codes, keys, passwords, push endpoints, media, or message content.

## Admin UI (M13)

- `/settings` has an admin-only **Members** section. `/audit` is the admin-only audit page with server-side search. The sidebar member list stays read-only and shows an admin **Manage** link to Settings.
- Members supports promote/demote, remove, and one-time reset links. Every action requires a fresh `X-TOTP-Code`; there is no bypass and no cached code.
- Keep the server protections: no actions on your own row, disabled accounts are read-only, and the final active admin cannot be removed or demoted. Removal disables access, drops sessions/push subscriptions/unused resets, and sets rotation pending. A reset returns a one-time `/reset#<token>` URL shown once; history returns through normal grants.
- The audit page is read-only and newest first, with a debounced search over actor, raw action, and target across retained rows. It caps at `AUDIT_ENTRIES_MAX` (200) and must never render invite/reset codes, URLs, tokens, keys, IPs, or message content.
- M13 does not add admin server-settings UI, avatar upload, or self-password-change UI.

## Local cache and member roster

- IndexedDB is shared per browser, not per account. Before a session with a different account starts, clear messages, channels, members, outbox, media, read state, and cached keys, then bind the new account id. Never let one account read another account's cached plaintext. Logging out without clearing intentionally preserves the same account's cache for faster re-login.
- Any change to the account roster must bump the server config version so open clients refetch `/api/members`. Registration is a roster change; do not omit the bump.
- Keep the member list authoritative from `/api/members`; never render a stale cached roster as if it were current.

## Security headers and disclosure

- Every Worker and Pages response sends `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Resource-Policy: same-origin`, alongside HSTS, CSP, `Permissions-Policy`, `nosniff`, `Referrer-Policy`, and frame denial.
- Do not add `Cross-Origin-Embedder-Policy: require-corp`. It would block client-direct KLIPY images.
- `pnpm run deploy` writes `dist/.well-known/security.txt` from optional `SECURITY_CONTACT`, with `Contact`, a one-year `Expires`, `Preferred-Languages: en`, and `Canonical`. Accept only `mailto:` or `https:` values, reject line breaks, and never commit the generated file or an instance contact.
- `SECURITY.md` is the disclosure policy. Keep private reporting, scope, and the rule not to test an instance you do not operate current. Do not add a bug bounty.
- Bothy sends no email. Document SPF `v=spf1 -all`, DMARC `p=reject`, and a null MX as operator DNS steps; do not add mail transport.
- Do not weaken already-mitigated controls: the fake salt for unknown and disabled usernames, per-IP/per-username salt limits, `HttpOnly; Secure; SameSite=Strict` cookies, exact `Origin` plus `X-Bothy: 1`, no API CORS, login `Retry-After`, and strictly increasing TOTP steps.
- The wildcard `Access-Control-Allow-Origin` on the Pages document is platform behavior and harmless because the API emits no CORS. Do not add a Pages Function just to strip it. Capability flags in `/api/config` and the dormant KLIPY CSP hosts are deliberate.

## Crypto rules

- All crypto goes through the shared crypto modules. Do not add ad hoc primitives in components, routes, or utilities.
- No AES-GCM anywhere, client or server.
- The client uses `libsodium-wrappers` for XChaCha20-Poly1305 and X25519. The Worker uses `@noble/ciphers` for TOTP-at-rest because Workers blocks libsodium's dynamic WASM. The cipher, 24-byte nonce, HKDF label, and `0x01` framing are identical.
- No `crypto_box_seal` and no classical-only key delivery.
- Server-key delivery uses X-Wing with X25519 and ML-KEM-768. The suite is `xwing-v1`.
- `0x01` is the symmetric XChaCha20-Poly1305 blob. `0x02` is the hybrid seal. Seal AAD binds the key version and account ID.
- Follow the published X-Wing specification and test vectors. Do not hand-roll the combiner.
- The server never receives passwords, message plaintext, private keys, per-file media keys, or decrypted media.
- The client outbox stores plaintext envelopes locally and encrypts at send time. Never send plaintext to the server.
- Keep the strict TOTP replay guard. A time step is accepted at most once per account.
- Keep media, text, key, and avatar retention behavior unchanged unless the task explicitly asks for it.

## Media, GIFs, and push

- Uploaded images and video are encrypted in the browser with a fresh per-file key. R2 stores ciphertext only under `media/<id>` in the `MEDIA` bucket.
- The D1 `media` table stores the media ID, uploader, kind, ciphertext size, and timestamps. Original filenames, MIME types, dimensions, and message context stay in the encrypted envelope.
- GIFs are not end-to-end encrypted. The browser calls KLIPY directly for search and media. NEVER proxy, cache, re-host, encrypt, or store GIFs in R2.
- Treat `KLIPY_API_KEY` as a public client key. It is returned through `/api/config` when enabled.
- Push is an empty wake-up signal. Never add a sender, channel, message, media, search query, or encrypted payload.
- The service worker caches only static build assets. Never cache `/api/*`, authenticated data, ciphertext, decrypted content, or media.

## Scope

Do not add:

- A hosted service, billing, or open signup.
- Multiple servers in one deployment.
- Private or per-channel membership or keys.
- Direct messages, voice or video calls, presence, typing indicators, reactions, or message editing.
- Server-side password or private-key recovery.
- Server-side rendering.
- Email delivery for invites.
- Avatar upload or self-password-change UI unless the task explicitly asks for it. Member management lives in Settings and the audit page is `/audit` (M13); do not add per-row admin controls to the sidebar.

## Testing and completion

- Add tests for every behavior change. Crypto invariants, request hardening, rate limits, and rotation behavior need direct tests.
- Run `pnpm typecheck`, `pnpm test`, `pnpm build`, and `pnpm check:repo` before finishing.
- `pnpm check:repo` includes the license notice check.
- Do not commit or push failing or unreviewed work.
- At the end of a completed change set, commit and push only after the checks pass.

## License

Bothy is source-available under the PolyForm Noncommercial License 1.0.0. It is not OSI open source.

- Keep the one-line notice at the top of every operational source or config file:
  `Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE.`
- Use the `license` field in `package.json`. Generated files such as the lockfile and Wrangler-generated types are excluded.
- Commercial licensing goes through the contact form at `https://midlware.tech`. Never publish a raw contact email.
- Do not add or remove license terms without an explicit operator request.
