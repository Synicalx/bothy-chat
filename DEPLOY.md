<!-- Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE. -->

# Deploying Bothy

This guide deploys Bothy to Cloudflare Pages, Workers, D1, and R2. The app and API must share one origin, for example `https://chat.example.com`.

## What you need

- Node.js 26.15.0 or later.
- pnpm.
- A Cloudflare account. The free tier is enough.
- A hostname on a Cloudflare zone, for example `chat.example.com`.
- Optional: a KLIPY API key for the GIF picker.
- Optional: a VAPID key pair for Web Push.

## Fast path

The intended path is to give this repository to a coding agent and say:

> Install Bothy for me by following AGENTS.md and DEPLOY.md. Ask me for anything you need.

The agent should:

1. Read `AGENTS.md`.
2. Ask you for the Cloudflare account, hostname, and server name.
3. Run the commands below.
4. Attach the custom domain to Pages and route `chat.example.com/api/*` to the Worker.
5. Give you the app URL and setup URL.

If the agent cannot finish the domain or route step through the Cloudflare API, it should ask you for the smallest amount of account access it needs. Do not ask the user to perform the whole Cloudflare dashboard setup manually.

## Configuration

Create `.env` from `.env.example`:

```bash
cp .env.example .env
```

Required values:

```dotenv
SERVER_NAME=Chat
INSTANCE_SLUG=bothy
SETUP_TOKEN=<long-random-value>
TOTP_ENC_KEY=<base64-encoded-32-bytes>
ALLOWED_ORIGIN=https://chat.example.com
```

`SETUP_TOKEN` gates first-run admin creation. `TOTP_ENC_KEY` encrypts stored TOTP secrets and must be set once. `ALLOWED_ORIGIN` must match the deployed origin exactly, with no trailing slash.

Optional values:

```dotenv
KLIPY_API_KEY=<public-client-key>

VAPID_PUBLIC_KEY=<public-key>
VAPID_PRIVATE_KEY=<private-key>
VAPID_SUBJECT=mailto:admin@example.com

ALLOW_SELF_PASSWORD_CHANGE=false

SECURITY_CONTACT=https://github.com/<your-repo>/security/policy
```

`KLIPY_API_KEY` is a public client key. Both VAPID keys are required for push. Missing optional values hide the feature cleanly.

`SECURITY_CONTACT` is optional and public. When set, `pnpm run deploy` writes `apps/web/dist/.well-known/security.txt` with `Contact`, a one-year `Expires`, `Preferred-Languages: en`, and `Canonical`. It must be a `mailto:` or `https:` URL. When unset, no file is published.

Generate the required secrets with `openssl rand -base64 32` and keep them out of shell history.

## Provision and deploy

```bash
pnpm install
pnpm run setup --dry-run
pnpm run setup
pnpm run deploy
```

`pnpm run setup` creates or reuses the D1 database, both R2 buckets, and the Pages project. It writes the ignored `wrangler.toml`, applies remote migrations, and uploads secrets from `.env` through stdin. It prints the app URL and the setup URL.

`pnpm run deploy` builds the web app and deploys the Worker and Pages app. It does not apply migrations or upload secrets.

If setup reports that `wrangler.toml` already exists, use `pnpm run setup --force` only after checking `.env`. The force option regenerates the file and reuses existing resources. It does not delete data.

## Domain and API route

The app must be served from one origin:

```text
https://chat.example.com/          -> Pages
https://chat.example.com/api/*     -> Worker
```

The agent should complete this step. If it cannot, use the Cloudflare dashboard:

1. Attach `chat.example.com` to the Pages project.
2. Add a Workers route for `chat.example.com/api/*` pointing at the deployed Worker.
3. Set `ALLOWED_ORIGIN=https://chat.example.com`, then redeploy if it changed.

Do not use a separate `api.example.com`. Do not add CORS headers.

## First run

1. Open `<origin>/setup`.
2. Enter `SETUP_TOKEN`.
3. Create the admin account and authenticator.
4. Create the first channel.
5. Open Settings, then Invites, and create an invite.
6. Share the one-time invite link.

Admin-only **Settings → Members** supports promote/demote, remove, and one-time password reset links. Each action requires a fresh authenticator code. The separate **Audit log** page at `/audit` searches recent admin actions by admin, action, or target without codes, reset URLs, keys, IPs, or message content.

## Manual fallback

Use these commands if the scripts are unavailable or you want to inspect each step.

```bash
pnpm wrangler login

pnpm wrangler d1 create bothy
pnpm wrangler r2 bucket create bothy-media
pnpm wrangler r2 bucket create bothy-media-preview
pnpm wrangler pages project create bothy --production-branch main

cp wrangler.example.toml wrangler.toml
```

Fill the generated `wrangler.toml` with the real D1 database ID and R2 bucket names. Keep the R2 binding named `MEDIA` and the D1 binding named `DB`. Keep the retention cron.

Apply the schema:

```bash
pnpm wrangler d1 migrations apply bothy --remote --config wrangler.toml
```

Upload the required secrets with the interactive prompt:

```bash
pnpm wrangler secret put SETUP_TOKEN
pnpm wrangler secret put TOTP_ENC_KEY
```

Upload optional secrets only when enabled:

```bash
pnpm wrangler secret put KLIPY_API_KEY
pnpm wrangler secret put VAPID_PRIVATE_KEY
```

Deploy:

```bash
pnpm --filter @bothy/api run deploy
pnpm --filter @bothy/web build
```

If you set `SECURITY_CONTACT` and are not using `pnpm run deploy`, write the disclosure file before the Pages deploy:

```bash
mkdir -p apps/web/dist/.well-known
cat > apps/web/dist/.well-known/security.txt <<'EOF'
Contact: https://chat.example.com/security
Expires: 2027-12-15T00:00:00.000Z
Preferred-Languages: en
Canonical: https://chat.example.com/.well-known/security.txt
EOF
```

Then deploy Pages:

```bash
pnpm wrangler pages deploy apps/web/dist --project-name bothy
```

Then attach the custom domain and the `/api/*` route as described above.

## Security hardening and DNS

Bothy sends no email. Publish restrictive DNS records anyway so nobody can spoof your domain. Replace `example.com` with your zone:

```text
example.com.        TXT  "v=spf1 -all"
_dmarc.example.com. TXT  "v=DMARC1; p=reject; sp=reject; adkim=s; aspf=s"
example.com.        MX   0 .
```

Verify the API and app headers:

```bash
curl -sS -D - -o /dev/null https://chat.example.com/api/health
curl -sSI https://chat.example.com/
```

Expected on both: HSTS, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `X-Frame-Options: DENY`, a restrictive CSP, the closed `Permissions-Policy`, `Cross-Origin-Opener-Policy: same-origin`, and `Cross-Origin-Resource-Policy: same-origin`. The API must not send `Access-Control-Allow-Origin`. Pages may send `*` on the document; that is platform behavior and harmless because the API has no CORS.

When `SECURITY_CONTACT` is set, confirm the contact:

```bash
curl -sS https://chat.example.com/.well-known/security.txt
```

Expected: `Contact`, a future `Expires`, `Preferred-Languages: en`, and `Canonical`.

## Upgrades and backups

`pnpm run deploy` replaces code only. It does not delete or reset D1 or R2. Data is lost only when you delete/recreate resources, restore into a fresh empty instance, or run the destructive development seed.

Before an upgrade, migration, or restore, keep all three:

1. **D1 export.** This holds accounts, channels, ciphertext, invites, push subscriptions, and encrypted TOTP secrets:
   ```bash
   pnpm wrangler d1 export <slug> --remote --output backup.sql
   ```
   Keep it outside the repository. Treat it as sensitive ciphertext and metadata, not a public archive.
2. **`.env`.** Store a secure copy in a password manager or encrypted backup. `TOTP_ENC_KEY` is required to decrypt stored authenticator secrets; without it, members cannot log in after a restore. Optional `KLIPY_API_KEY` and VAPID values belong here too.
3. **`wrangler.toml`.** Copy the generated file, or be ready to regenerate it and re-add the custom-domain and `/api/*` route. It contains resource IDs and public vars, not the private secrets.

R2 is optional to back up. It holds encrypted media and avatars only, so losing it loses cached media, not message text; the 90-day retention still applies. Mirror it only if you want that data. The local `/settings` export is a plaintext copy of one device, not a server backup.

Upgrade an existing instance:

```bash
git pull
pnpm install
pnpm check:repo
pnpm typecheck
pnpm test
pnpm build
pnpm wrangler d1 migrations apply bothy --remote --config wrangler.toml
pnpm run deploy
```

Migrations are forward only. To restore into fresh resources, point the bindings at the new D1/R2/Pages resources, recreate `wrangler.toml`, restore the D1 export using Cloudflare's D1 import path (or apply migrations and import data only), upload the same secrets (including the original `TOTP_ENC_KEY` when restoring existing data), then deploy. Reusing the old VAPID keys preserves existing push subscriptions; new keys require members to re-subscribe. Walk the restore on a clean instance before relying on it.

## Secrets

- Never commit `.env`, `.dev.vars`, `wrangler.toml`, resource IDs, or secrets.
- Use `wrangler secret put` with the value on stdin.
- Never pass a secret as a command-line argument or print it in logs.
- `TOTP_ENC_KEY` must not be changed without re-encrypting existing TOTP secrets.
