<!-- Copyright 2026 Zachary Boyd. SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0. See LICENSE. -->

# Security policy

Bothy is self-hosted, end-to-end encrypted group chat. This policy covers the
source in this repository and any deployment configured by its operator; it does
not grant permission to test a deployment you do not operate.

## Reporting a vulnerability

Please report suspected vulnerabilities privately through this repository's
**Security** tab using GitHub private vulnerability reporting (or the contact
URL the deployment publishes at `/.well-known/security.txt`).

Do not open a public issue, publish proof-of-concept details, or include
message content, keys, tokens, passwords, or other members' data in a report.

A useful report includes:

- the affected version or commit, and the deployment URL if it is yours to test;
- the route, header, or component involved;
- minimal reproduction steps and the observed vs. expected result;
- impact, including whether a valid session is required.

We will acknowledge a report, investigate it, and coordinate disclosure. There
is no bug bounty.

## Scope

In scope:

- the Worker API and its authentication, authorization, rate-limit, and crypto
  handling;
- the web client, service worker, and local storage;
- the deploy, setup, and repository-scan scripts;
- cross-origin, cookie, header, and CSP behavior.

Out of scope:

- denial-of-service or load testing;
- social engineering, phishing, or physical access;
- testing an instance you do not operate;
- missing SPF/DMARC records on a domain whose operator has not configured mail
  (the app sends no email; operators should still publish a restrictive policy);
- features documented as intentionally non-private, such as KLIPY-hosted GIFs.

## Deployment hardening

Operators should:

- keep `SETUP_TOKEN` and `TOTP_ENC_KEY` secret and rotate a leaked secret;
- serve the app over HTTPS only;
- publish SPF and DMARC records for their domain even though Bothy sends no
  email;
- set `SECURITY_CONTACT` so `pnpm run deploy` publishes an RFC 9116
  `/.well-known/security.txt`;
- apply D1 migrations and deploy from a trusted machine.

See `DEPLOY.md` for the deploy, backup, and DNS checklist.
