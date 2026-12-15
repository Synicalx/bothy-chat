# Bothy

Private group chat with end-to-end encryption, deployed to your Cloudflare account.

Bothy is a small, invite-only chat server for a trusted group. It installs as a PWA, keeps message text and uploaded media encrypted on your devices, and runs on Cloudflare Pages, Workers, D1, and R2. You control the deployment and the data. Cloudflare hosts the infrastructure.

## Features

- Private by default. Invite-only accounts, no open signup.
- End-to-end encrypted text and uploaded media. The server stores ciphertext and never receives message plaintext or private keys.
- Hybrid post-quantum key delivery with X25519 and ML-KEM-768.
- Channels, roles, admin channel controls, and admin invites with TOTP step-up.
- Admin member management in Settings: promote/demote, remove, and one-time password reset links, each with TOTP step-up. A dedicated searchable audit page lives at `/audit`.
- Inline images and video. The browser downscales images, makes thumbnails, and encrypts each file with its own key.
- Optional GIF picker through KLIPY. GIFs are fetched directly from KLIPY, are not end-to-end encrypted, and are not stored by Bothy.
- Installable PWA with push notifications that never include message content. Push wakes the app. It never carries a sender, channel, message, or media.
- History works offline. Messages, channels, and media are cached on the device. Unread badges stay local.
- Export your local history, or log out and clear the device.
- Runs on the Cloudflare free tier. It is sized for a small group, roughly 15 to 25 daily active members.
- Hardened delivery: HSTS, a strict CSP, COOP/CORP isolation, and an RFC 9116 `security.txt` generated at deploy when the operator sets a public contact.
- No telemetry and no project server. Every deployment is independent.

## Install with your agent

Bothy is built to be installed by a coding agent. Give the agent this repository and say:

> Install Bothy for me by following AGENTS.md and DEPLOY.md. Ask me for anything you need.

The agent will read the repository rules, provision the Cloudflare resources, deploy the app, configure the domain and API route, and give you the setup URL.

### What the agent will ask you for

- Access to your Cloudflare account, or a completed `wrangler login`.
- A hostname on a Cloudflare zone, for example `chat.example.com`.
- A name for your server.
- Optional: a KLIPY API key if you want the GIF picker.
- Optional: VAPID keys if you want push notifications.

The agent can generate the required setup and TOTP encryption secrets. Do not paste secrets into chat, issues, or source files.

### After install

1. Open the setup URL the agent prints.
2. Use the setup token from `.env` and create the admin account.
3. Create your first channel.
4. Open Settings, then Invites, and create an invite.
5. Share the one-time invite link with the person you want to join.
6. Manage members from Settings, then Members: promote/demote, remove, or create a one-time reset link. Each action needs a fresh authenticator code.

## Manual install

See [DEPLOY.md](DEPLOY.md) for the commands and the manual fallback for every step. Security reports go through [SECURITY.md](SECURITY.md), not public issues.

## How it works

Your browser encrypts messages and uploaded files before they leave the device. The Worker stores ciphertext in D1 and R2. Other members download the ciphertext and decrypt it locally.

- Cloudflare Pages serves the static app.
- Cloudflare Workers serves the JSON API under `/api/*`.
- D1 stores accounts, channels, sessions, ciphertext, and push subscriptions.
- R2 stores encrypted media blobs.
- The PWA and service worker cache only the static app shell. They never cache API responses, ciphertext, or decrypted content.
- Local history is bound to the signed-in account. Signing into a different account on the same browser clears the local message/member cache before chat opens; logging out preserves it only for the same account.
- Push is an empty wake-up signal. No message content is sent through the push service.
- GIFs are the one exception. The browser calls KLIPY directly for search and media, so KLIPY sees the member's IP and GIF requests. GIF media is not stored by Bothy and is not end-to-end encrypted.

## Limits

- Text history is kept by the server.
- Uploaded media is removed from R2 after 90 days. Avatars are kept.
- The free tier is intended for a small group. A paid Cloudflare plan can raise the limits.
- There are no direct messages, voice or video calls, presence, typing indicators, reactions, or message editing.

## Backups

Back up these three things before an upgrade, migration, or restore:

1. **D1** — the accounts, channels, ciphertext, invites, push subscriptions, and encrypted TOTP secrets:
   ```bash
   pnpm wrangler d1 export <slug> --remote --output backup.sql
   ```
2. **`.env`** — keep a secure copy in a password manager or encrypted backup. `TOTP_ENC_KEY` is required to decrypt stored authenticator secrets; without it, members cannot log in after a restore. The optional KLIPY and VAPID values also belong here.
3. **`wrangler.toml`** — the generated resource IDs, bindings, vars, and route. It is git-ignored; copy it or be prepared to regenerate it and re-add the route.

`pnpm run deploy` does not delete D1 or R2 data. Only fresh resources, a manual deletion, or the destructive development seed lose data. R2 holds encrypted media and avatars only, so losing it loses cached media, not message text. The `/settings` export is a plaintext copy of one device, not a server backup.

Never commit `.env`, `wrangler.toml`, a D1 dump, or any key. See [DEPLOY.md](DEPLOY.md) for the full restore path.

## Development

Requirements: Node.js 26.15.0 or later, pnpm, and a Cloudflare account for deployment.

```bash
pnpm install
pnpm dev
pnpm test
pnpm check:repo
pnpm build
```

`AGENTS.md` contains the rules for coding agents working in this repository.

## License

Bothy is source-available under the [PolyForm Noncommercial License 1.0.0](LICENSE) (`PolyForm-Noncommercial-1.0.0`). Personal and other noncommercial use is allowed. Commercial use requires a separate license. For commercial licensing, use the contact form at [midlware.tech](https://midlware.tech).

Copyright 2026 Zachary Boyd.
