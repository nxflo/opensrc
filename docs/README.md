# Documentation

Code, scripts and tests are the source of truth. If a document and the code disagree, fix the document.

## Start here

- [integrations/developers/setup.md](integrations/developers/setup.md) — local setup, first login, key commands and environment variables.
- [ARCHITECTURE.md](ARCHITECTURE.md) — entry points, agent system, tools, workflows, storage, and every `bun run` command.
- [AGENT_FIRST_ARCHITECTURE.md](AGENT_FIRST_ARCHITECTURE.md) — how the repo is laid out for coding agents, and where to look next.

## Architecture and decisions

- [DECISIONS.md](DECISIONS.md) — decision log, D-001 to D-033.
- [SAFETY_ARCHITECTURE.md](SAFETY_ARCHITECTURE.md) — what the safety-first pass changed and why.
- [nxflo-human-in-the-loop.png](nxflo-human-in-the-loop.png) — diagram of the review loop between agents, approvals and ad platforms (source: [nxflo-human-in-the-loop.src.html](nxflo-human-in-the-loop.src.html)).

## Security and data

- [SECURITY_BASELINE.md](SECURITY_BASELINE.md) — bootstrap lock, cookie auth, CSRF, token transport, and the secrets production needs.
- [DATA_RETENTION.md](DATA_RETENTION.md) — retention windows and the dry-run/apply cleanup commands.
- [cloud-sql-postgresql-migration.md](cloud-sql-postgresql-migration.md) — turning on PostgreSQL, schema migrations, and backfilling filesystem data.

## Integrations and product

- [integrations/mcp/setup.md](integrations/mcp/setup.md) — connecting MCP clients to the nxflo MCP server.
- [integrations/customers/onboarding.md](integrations/customers/onboarding.md) — checklist for onboarding a new workspace.
- [tracking-architecture.md](tracking-architecture.md) — the first-party landing-page tracker and lead endpoints.
- [CLIENT_GUIDE.md](CLIENT_GUIDE.md) — guide for the people who use a workspace.
- [ui-design-spec.md](ui-design-spec.md) — the design brief the web app was built from.

## Plans

- [capi-integration-roadmap.md](capi-integration-roadmap.md) — Conversions API roadmap and what is built so far.
- [plans/google-ads-write-architecture.md](plans/google-ads-write-architecture.md) — proposed Google Ads approval queue and write tools.
