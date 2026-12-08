# Changelog

## Unreleased

- The security scan (`scripts/security-scan.sh`) now needs only git, and fails when a search cannot run. Before, it passed without checking anything on a machine with no ripgrep, and it never matched private key headers.
- Documentation corrected against the code: what the second model in the approval step is shown, what `NODE_ENV=production` switches on, which features need Postgres, what an `ENABLED` Google Ads brief does, and which checks CI runs.

## v1.53.1 — 2026-12-08

First public release, under Apache-2.0.

The version number carries on from the private history this code was developed under. Earlier versions were not published, so the list of changes starts here.
