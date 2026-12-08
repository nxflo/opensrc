# Security policy

## Reporting a vulnerability

Please do not open a public issue for a security problem.

Report it privately in one of two ways:

- **GitHub:** use "Report a vulnerability" on the repository's Security tab.
- **Email:** <security@nxflo.io>

Include what you found, the steps to reproduce it, the commit or version you
tested, and what an attacker could do with it. A proof of concept helps.

You will get an acknowledgement, and we will keep you informed while the
report is investigated and fixed. Please give us a reasonable chance to ship
a fix before you publish details.

## Scope

In scope: the code in this repository, run on your own machine or your own
infrastructure.

Out of scope: the hosted service at `app.nxflo.io` and any other deployment
you do not own. Do not test against systems or data that are not yours.

## Supported versions

Security fixes land on `main` and ship in the next release. Older releases
are not patched.

## Running nxflo safely

nxflo holds OAuth tokens for ad, analytics and email accounts and can act on
them. If you self-host:

- Set every secret through environment variables or a secret manager. Never
  commit a `.env` file.
- Set `NODE_ENV=production` on any instance that another machine can reach.
  It marks session cookies `Secure`, sends the HSTS header, requires TLS to a
  remote Postgres, and locks first-run admin setup: outside production, and
  with no `NXFLO_ADMIN_BOOTSTRAP_TOKEN` set, `POST /api/admin/setup` accepts
  any request whose `Host` header names localhost.
- Set `NXFLO_OAUTH_STATE_SECRET` to a long random value. It signs sign-in
  sessions. The fallback used when `NODE_ENV=development` and `PUBLIC_URL`
  is unset is in the source, so never run a reachable instance that way.
- Set `NXFLO_ADMIN_BOOTSTRAP_TOKEN` and `NXFLO_ADMIN_TOKEN` to long random
  values, and keep them different from each other.
- Sign-up is open: anyone who can reach `/api/auth/signup` can create an
  account. Keep an instance off the public internet, or put it behind your
  own access control, until you have decided who may sign up.
- Terminal chat and the MCP server run tools without the web app's approval
  steps. Give a workspace token only to people you would let change the
  connected accounts.
- Put the daemon behind TLS.
- Read [docs/SECURITY_BASELINE.md](docs/SECURITY_BASELINE.md) before you
  expose an instance to the internet.
