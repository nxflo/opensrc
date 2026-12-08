# Developer Setup

## Prerequisites

- Bun 1.2.0 or newer (`package.json` `engines`). CI pins Bun 1.3.11.
- One LLM credential: an Anthropic API key, or Google Cloud Vertex AI access (`gcloud auth application-default login`).
- Optional: PostgreSQL with the `pgvector` extension. Without it nxflo runs on the filesystem (see below).

## Quickstart

```bash
git clone <repo>
cd nxflo
bun install
cp .env.example .env.local   # Bun loads .env.local automatically; edit it
bun run build:web            # the daemon serves the SPA from dist/web
bun run dev:daemon           # HTTP + WebSocket on PORT (default 3001), Unix socket for the CLI
```

Set `NXFLO_OAUTH_STATE_SECRET` in `.env.local` before you sign up (`openssl rand -hex 32` makes a value): sign-up and sign-in fail without it. Then open `http://localhost:3001/login`. Use `localhost`, not `127.0.0.1`: browser requests must come from the `PUBLIC_URL` origin, which defaults to `http://localhost:<PORT>`. To get a login, create a workspace with one of:

- `POST /api/auth/signup` with `{ "email", "password" (12+ characters), "displayName" }`.
- The admin path: `POST /api/admin/setup` with `{ "adminToken" }` (when `NODE_ENV` is not `production` and no `NXFLO_ADMIN_BOOTSTRAP_TOKEN` is set, it is accepted from any request whose `Host` header names localhost, so set one of the two on a machine others can reach), then `POST /api/admin/workspaces` with `Authorization: Bearer <adminToken>` and `{ "displayName", "clientName", "email", "password" }`.

Other entry points:

```bash
bun run dev chat <client>    # CLI chat (Ink TUI); starts the daemon if it is not running
bun run dev auth <key>       # save an Anthropic key to ~/.nxflo/config.json instead of the env var
bun run dev:mcp              # MCP server over stdio (requires NXFLO_TOKEN)
```

## Storage

- Without Postgres settings, everything is stored under `~/.nxflo` (override with `NXFLO_HOME`). Login, chat, sessions, brand memory and integrations work. The CRM, the landing-page tracker and durable workflows need Postgres; without it, workflows are kept in memory only.
- Set `NXFLO_PG_DSN` (or `DATABASE_URL`, or `PGHOST` + `PGDATABASE`) to use Postgres. The schema is migrated at boot; `bun run migrate:postgres-schema` runs the same migrations on demand.

## Project Structure

```text
src/
  apps/
    cli/       # Commander.js CLI entry point
    daemon/    # Bun.serve — HTTP, WebSocket, Unix socket
    mcp/       # MCP server (stdio transport)
    web/       # React SPA (browser target)
    ui/        # Ink/React terminal UI
  core/
    agent/     # System prompt builder
    agents/    # 16 agent types + multi-turn runner
    auth/      # Workspaces, sessions, invites, seats, OAuth state, RBAC
    integrations/  # Ad platforms, Google apps, CAPI, Stripe, email, and more
    memory/    # Client brand memory (markdown files)
    skills/    # Skill registry: TypeScript built-ins + markdown skills
    storage/   # Postgres backend and filesystem fallback
    tools/     # Tool registry — 144 tools
    workflows/ # Workflow engine
  shared/
    config/    # Constants, paths, feature flags, API key management
    utils/     # Retry, backoff
```

See [ARCHITECTURE.md](../../ARCHITECTURE.md) for the full picture.

## Key Commands

| Command | Description |
| --- | --- |
| `bun run dev` | Run the CLI from source |
| `bun run dev:daemon` | Run the daemon from source |
| `bun run dev:mcp` | Run the MCP server from source |
| `bun run build` | Build all targets (web, CLI, daemon, MCP) into `dist/` |
| `bun run typecheck` | `tsc --noEmit` |
| `bun run lint` | Biome on changed files |
| `bun run test` | Run the test suite (`bun test`) |

## Environment Variables

The full list is in `.env.example`. The ones you need first:

| Variable | Required | Description |
| --- | --- | --- |
| `ANTHROPIC_API_KEY` | Unless using Vertex | Anthropic API key (or save one with `bun run dev auth <key>`) |
| `USE_VERTEX` | No | `1` routes model calls through Vertex AI; also set `VERTEX_PROJECT` |
| `USE_OPENROUTER` | No | `1` routes web-client turns through OpenRouter (`OPENROUTER_API_KEY`); CLI and MCP turns still use Vertex or the direct key |
| `PORT` | No | Daemon HTTP port (default 3001) |
| `NXFLO_HOME` | No | Data directory (default `~/.nxflo`) |
| `NXFLO_OAUTH_STATE_SECRET` | To sign up or sign in | Signs sessions and OAuth state. A built-in development value is used only when `NODE_ENV=development` and `PUBLIC_URL` is unset |
| `NXFLO_TOKEN` | MCP only | Workspace token for MCP server auth |
| `NXFLO_API_DISABLED` | No | `1` is a kill switch for all model calls |

## Adding a New Tool

1. Define it with `defineTool()` in `src/core/tools/` using a Zod input schema. Mark write tools `isReadOnly: () => false`.
2. Register it in `registerTools()` in `src/core/tools/index.ts`.
3. The MCP server publishes it automatically unless it is listed in `src/apps/mcp/skipTools.ts`.
4. Agents only see it if their tool list includes it: a specialist's `tools` in `src/core/agents/builtin/*.ts`, or the orchestrator's core set and domain bundles in `src/core/tools/index.ts`.
5. For a write tool, also decide whether it needs a human approval (`APPROVAL_REQUIRED_TOOLS` in `src/apps/daemon/toolApprovals.ts`) and a role permission (`TOOL_PERMISSION_MAP` in `src/core/auth/rbac.ts`).

## Adding a New Skill

1. Create a `SkillDefinition` in `src/core/skills/builtin/`, or a markdown skill in `src/core/skills/vault-skills/`.
2. Register a TypeScript skill on `skillRegistry` in `src/core/tools/index.ts`. Markdown skills are loaded at daemon start.
3. The `skill` tool's list of valid names is generated from the registry; no manual enum edit is needed.
