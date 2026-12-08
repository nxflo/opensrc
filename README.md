# nxflo

**AI marketing infrastructure.** Agents that read your ad, analytics and CRM accounts, do the analysis and the drafting, and put outside changes in front of a person before they go live.

[![CI](https://github.com/nxflo/opensrc/actions/workflows/ci.yml/badge.svg)](https://github.com/nxflo/opensrc/actions/workflows/ci.yml)
[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)

![Agents draft, a person approves, the ad platforms execute, and the results feed memory for the next cycle](docs/nxflo-human-in-the-loop.png)

*The loop nxflo is built around. The two-step review in the picture (account manager, then client) is the design it is heading for: today one person approves in the web app, and agents do not write to Google Ads at all.*

nxflo is the platform behind [nxflo.io](https://nxflo.io). This repository holds the core of it: the agent runtime, the tools and integrations, the daemon, the CLI, the MCP server and the web app. You bring your own model key and your own ad accounts.

## What it does

- **Agents.** 16 agent types, among them a media buyer, an analyst, a copywriter, a researcher, an SEO specialist, a lifecycle manager and a RevOps analyst. An orchestrator hands work to one specialist or to a team, which runs as a dependency graph with independent tasks in parallel.
- **Tools.** More than 140 tools, each with a risk level (`read`, `workspace_write`, `external_write`, `destructive` or `blocked`) that decides what a workflow may run.
- **Memory.** Brand voice, personas, offers, competitors, campaigns and ad performance are saved per workspace and loaded into the agent's prompt.
- **Workflows.** Tool, agent, filter, branch and loop steps, started by hand, on a schedule or by a webhook, with a cost budget on every agent step.
- **Skills.** Written playbooks an agent loads when the task calls for one: Google Ads audits for search terms, bidding, conversion tracking and auction share, demand research before a campaign build, a landing page playbook, and copywriting for local service businesses.
- **CRM.** Contacts, deals, a pipeline and activities, stored in your own Postgres.
- **Three ways in.** A web app, a terminal chat, and an MCP server that publishes the tools to any MCP client.

## Integrations

| Platform | Reads | Writes |
| --- | --- | --- |
| Google Ads | Accounts, campaigns, keywords, search terms, impression share, bidding status, budget pacing, conversion actions, change history, and any `SELECT` in GAQL | Agents do not write. Search campaigns are built from a JSON brief you apply yourself: everything is created paused, and a brief that sets a campaign to `ENABLED` switches on the campaign only, not its ad groups or ads. |
| Meta Ads | Accounts, campaigns, ad sets, audiences, insights | Create, update and pause campaigns, each behind an approval |
| Meta Conversions API, GA4 Measurement Protocol | Status and test events | Server-side conversion events |
| Google Tag Manager | Tags, triggers, variables | Create tags, triggers and variables; delete tags; publish |
| GA4, Search Console, AdSense | Reports, search analytics, index coverage, sitemaps, earnings | None |
| TikTok, LinkedIn, Pinterest, Snapchat | Accounts, campaigns, insights | None |
| Gmail, Calendar, Drive, Sheets | Messages, events, files, cell values | Send mail, create events and files, write cell values |
| WordPress | Pages, schema audit | Update pages, purge cache |
| Webhooks | List | Create, send, delete |

Stripe billing, Resend email, Pipedrive and Zapier lead hooks, Booqable bookings, ElevenLabs voice, Firecrawl and Ad Context Protocol (AdCP) sellers are wired in as well.

## Quick start

You need [Bun](https://bun.sh) 1.2 or newer and an Anthropic API key.

```bash
git clone https://github.com/nxflo/opensrc.git nxflo
cd nxflo
bun install
bun run build:web                      # the daemon serves the web app from dist/web

cat > .env <<EOF
ANTHROPIC_API_KEY=sk-ant-...
NXFLO_OAUTH_STATE_SECRET=$(openssl rand -hex 32)
EOF

bun run dev:daemon                     # http://localhost:3001
```

Put your own key in `.env`; Bun loads the file on its own. `NXFLO_OAUTH_STATE_SECRET` signs sign-in sessions, and sign-up and sign-in fail without it.

The web app has no sign-up form yet, so create the first account from a second terminal. The password needs at least 12 characters:

```bash
curl -X POST http://localhost:3001/api/auth/signup \
  -H 'content-type: application/json' \
  -d '{"email":"you@example.com","password":"at-least-12-characters","displayName":"You"}'
```

Then sign in at `http://localhost:3001/login`. Use `localhost`, not `127.0.0.1`: the daemon only accepts browser requests from its own address, which is `http://localhost:3001` until you set `PUBLIC_URL`.

Or stay in the terminal:

```bash
bun run dev chat acme "Draft three search ad headlines for a plumber in Springfield"
```

`acme` is the client name; its folder is created the first time you use it. Terminal chat runs tools without the web app's approval steps: see [How changes are kept safe](#how-changes-are-kept-safe).

### Postgres

nxflo starts without a database and keeps its data as files under `~/.nxflo` (set `NXFLO_HOME` to move it). Without Postgres there is no CRM, content library or content calendar, events from the tracking pixel are not stored, and workflows are kept in memory only. To add it, point nxflo at a Postgres database that has the `pgvector` extension available:

```bash
export NXFLO_PG_DSN=postgres://user:password@localhost:5432/nxflo
bun run migrate:postgres-schema        # applies the schema; safe to run again
```

### MCP

```bash
NXFLO_TOKEN=<workspace token> bun run dev:mcp
```

The server speaks stdio and publishes 136 of the tools; point any MCP client at that command. The workspace token is the `token` field of a workspace record. Without Postgres it is the name of the account's file under `~/.nxflo/workspaces/`, minus `.json`.

A call over MCP runs as soon as the client sends it. The web app's approval steps do not apply on this path, so the check is your MCP client's own tool prompt. Treat the token like a password. [docs/integrations/mcp/setup.md](docs/integrations/mcp/setup.md) has the client configuration and the tool list.

### Configuration

[`.env.example`](.env.example) lists every variable the code reads, grouped by feature, with its default. Nothing in it is required to start the daemon. Signing in needs `NXFLO_OAUTH_STATE_SECRET`. A chat turn needs a model: `ANTHROPIC_API_KEY`, or Vertex AI (`USE_VERTEX=1` and `VERTEX_PROJECT`), or OpenRouter (`USE_OPENROUTER=1` and `OPENROUTER_API_KEY`, web chat only).

## How changes are kept safe

In the web app:

- The orchestrator cannot call a tool that changes something outside nxflo (send an email, change a campaign, publish a container). A call like that is refused.
- A specialist carries out the write. It gets its write tools only after a second model, which has no tools of its own, agrees that you approved the proposed action. That model is shown the orchestrator's account of the conversation, not your messages themselves. The server records its approval for one use within 60 seconds, and for one kind of specialist when the orchestrator names it.
- A slash command that runs one tool directly waits for an approval card tied to that exact tool and input.

On every path:

- Scheduled workflows are read-only unless external writes are switched on and the workflow names the connectors it may write to. `destructive` tools never run from a workflow.
- Each workspace has its own tokens, memory, files and audit log.

Terminal chat and the MCP server are operator paths, and the web app's approval steps do not apply to them: a tool runs when the agent or the MCP client calls it. Use them with accounts you are willing to let an agent change.

[docs/SAFETY_ARCHITECTURE.md](docs/SAFETY_ARCHITECTURE.md) has the full model, and [docs/SECURITY_BASELINE.md](docs/SECURITY_BASELINE.md) is the checklist to read before you put an instance on the internet.

## Repository layout

```text
src/apps/daemon    HTTP and WebSocket server, API routes, scheduler
src/apps/web       React web app
src/apps/cli       terminal chat
src/apps/mcp       MCP server
src/core           agents, tools, integrations, workflows, memory, storage
src/shared         configuration, feature flags, shared types
skills-corpus      the written playbooks agents load
agents             agent routing notes and configs
eval               evaluation cases and harness
test               unit and contract tests
docs               architecture, decisions, safety, integration guides
```

Start with [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). The reasoning behind the larger design choices is in [docs/DECISIONS.md](docs/DECISIONS.md).

## Development

```bash
bun run typecheck
bun run test
bun run lint
bun run build
```

[CONTRIBUTING.md](CONTRIBUTING.md) covers the commit format, what a pull request needs, and how to add a tool or an integration.

## Status

This is the code a hosted service runs on, published as it stands. The hosted service's deployment scripts and infrastructure definitions are not part of this repository, so running it on your own servers takes some assembly: the [`Dockerfile`](Dockerfile) builds the daemon image, and the rest is yours to wire. There is no stability promise yet: routes, tool names and the database schema can change between releases. Changes are listed in [CHANGELOG.md](CHANGELOG.md).

## Security

Report a vulnerability privately. See [SECURITY.md](SECURITY.md).

## License

[Apache-2.0](LICENSE). Copyright 2026 Nxflo LLC.

"nxflo" and the nxflo logo are trademarks of Nxflo LLC. The license covers the code, not the name or the logo. See [NOTICE](NOTICE).
