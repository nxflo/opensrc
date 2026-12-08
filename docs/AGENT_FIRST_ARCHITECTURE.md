# NXFLO Agent-First Architecture Map

This document maps the agent-first engineering model from the Harness article into the actual NXFLO codebase. It is not a full manual. It is the map Codex should use to decide where to look next.

## Operating Thesis

NXFLO should be legible to agents before it is large. The repo is the system of record. If a rule, decision, workflow, or product invariant matters, it needs to live in versioned code, markdown, schema, tests, scripts, or exported skills.

Human job: set intent, taste, priorities, and acceptance criteria.

Agent job: inspect the repo, use the right skill or script, implement, validate, document, and feed durable learnings back into the repo.

## Top-Level Map

```mermaid
flowchart TB
  User[User intent] --> Codex[Codex / agent runtime]
  Codex --> Entry[AGENTS.md]
  Entry --> Arch[docs/ARCHITECTURE.md]
  Entry --> DocsIndex[docs/README.md]
  Entry --> Decisions[docs/DECISIONS.md]
  Entry --> Routing[agents/ROUTING.md]
  Entry --> Skills[~/.codex/skills + src/core/skills]

  Codex --> Apps[src/apps]
  Apps --> CLI[cli]
  Apps --> Daemon[daemon: HTTP + WS + socket]
  Apps --> MCP[mcp server]
  Apps --> Web[web SPA]

  Daemon --> Core[src/core]
  MCP --> Core
  Web --> Daemon

  Core --> Agent[agent + agents]
  Core --> Teams[teams]
  Core --> Tools[tools]
  Core --> Workflows[workflows]
  Core --> Integrations[integrations]
  Core --> Memory[memory]
  Core --> Storage[storage/postgres + filesystem]
  Core --> Observability[observability]
  Core --> Intel[intel]

  Codex --> Checks[feedback loops]
  Checks --> Typecheck[bun run typecheck]
  Checks --> Lint[bun run lint]
  Checks --> Test[bun run test]
  Checks --> Build[bun run build]
  Checks --> Security[bun run security:scan]
  Checks --> Smoke[bun run smoke:*]
  Checks --> Eval[bun run eval]
```

## Harness Pattern To NXFLO Mapping

| Harness pattern | NXFLO current artifact | Gap | Next move |
| --- | --- | --- | --- |
| Short `AGENTS.md` as table of contents | `AGENTS.md` points to `docs/ARCHITECTURE.md`, `docs/README.md`, `docs/DECISIONS.md`, routing, and skills | Needs to stay short and non-encyclopedic | Keep `AGENTS.md` under about 100 lines; move detail into docs |
| Repo knowledge is the system of record | `docs/ARCHITECTURE.md`, `docs/README.md`, `docs/`, `agents/`, `src/core/skills/vault-skills/`, `skills-corpus/` | Quality and staleness are still manually judged | Add `docs/QUALITY_SCORE.md` and a doc-gardening check |
| Progressive disclosure | `AGENTS.md` -> focused docs; exported `nxflo-*` skills | Some knowledge still lives in long combined docs | Split only when a doc becomes hard to target with `rg` |
| Repository-embedded skills | Runtime skills in `src/core/skills/vault-skills/*.md`, TS skills in `src/core/skills/builtin/*.ts`, `$nxflo-agent-routing`, `skills/nxflo-search-schema/SKILL.md`, exporter in `scripts/export-codex-skills.ts` | Skill export validation is local but not yet a CI gate | Run `bun run skills:validate` in pre-merge/CI checks |
| App legible to Codex | `bun run dev:daemon`, `/health`, `/api/metrics`, `smoke/browser/customer-journeys.ts`, `scripts/browser-smoke-server.ts` | Not yet a per-worktree isolated boot + browser snapshot/video harness | Add a local app validation command that starts daemon, drives Playwright, captures screenshots/video/logs |
| Observability legible to Codex | Structured logs in `src/shared/log.ts`, safety metrics in `src/core/observability/`, `/api/metrics`, `/systems`, `bun run errors:tail`, log-based metrics in `cloud/monitoring/` | No local ephemeral LogQL/PromQL/TraceQL stack | Add a lightweight local observability profile or document Cloud Logging query workflows for agents |
| Strict architecture boundaries | Layer rules in `docs/ARCHITECTURE.md`; extracted route deps; route dispatcher tests; workflow policy tests | Layer rules are mostly documented, not fully enforced | Add structural lint for import directions and route ownership |
| Taste invariants as code | `scripts/lint-changed.ts`, `biome.json`, route contract tests, security scan, commit hook | File size, schema naming, structured logging, and boundary parsing rules are not all mechanical | Add targeted custom lints with remediation text written for agents |
| Agent-to-agent review loops | `security:review-diff`, eval harness, tests, smoke checks, self-review skill | No standardized multi-agent PR review loop | Add a PR review runbook/skill: local self-review, security review, product review, frontend/browser review when applicable |
| Plans as first-class artifacts | `docs/plans/*`, `docs/DECISIONS.md` decision note format | No active/completed execution-plan index | Add `docs/exec-plans/active`, `docs/exec-plans/completed`, and `docs/exec-plans/tech-debt-tracker.md` |
| Garbage collection / doc gardening | `05-canon-sync`, `10-self-review`, `docs/DECISIONS.md`, changed-code lint | No recurring doc-gardening agent or quality score | Add `docs/QUALITY_SCORE.md` and a script/skill to flag stale docs and missing tests |
| Low-friction merge with strong feedback | CI (`.github/workflows/ci.yml`), security smoke, `scripts/release.sh`, commit-msg hook | Current flow is safer than fast; autonomy is still manual | Keep human confirmation for deploy/publish/send/delete; automate only local validation first |

## Codebase By Domain

### Runtime Surfaces

- `src/apps/cli`: command entrypoint and user-facing CLI.
- `src/apps/daemon`: primary runtime. Bun HTTP server, Unix socket server, WebSocket lifecycle, route dispatch, static SPA serving.
- `src/apps/mcp`: MCP server exposing tools, memory resources, and prompts.
- `src/apps/web`: React SPA served by the daemon.
- `src/apps/ui`: Ink terminal UI used by CLI.
- `cloud-functions/`: separate Google Calendar sync function.

### Core Agent System

- `src/core/agent`: system prompt construction and prompt cache.
- `src/core/agents`: specialist agent definitions and multi-turn runner.
- `src/core/teams`: dependency-aware multi-agent task graph.
- `src/core/skills`: skill registry, markdown loader, post-conditions, TS built-ins, and markdown skills.
- `src/core/tools`: tool registry and executable marketing/business tools.
- `agents/`: repo-level agent configs and routing table for human/Codex orientation.

### Product And Business Domains

- `src/core/workflows`: workflow builder, policy, scheduler, run persistence, cost ledger, idempotency.
- `src/core/integrations`: ad platforms, Google apps, CAPI/GA4/GTM, Stripe, email, WordPress, Pipedrive, ADCP.
- `src/core/memory`: client memory and relevance/taxonomy.
- `src/core/storage`: Postgres and filesystem persistence.
- `src/core/auth`: workspace, invite, session, seat, OAuth, RBAC.
- `src/core/session`: JSONL session history, costs, budget, exports.
- `src/core/intel`: geo/intel data, market config, routing, cache, snapshots.
- `src/core/observability`: safety counters used by `/api/metrics`.
- `src/core/pricing` and `src/core/privacy`: tier policy, budgets, retention/privacy posture.

### Frontend Surfaces

- `src/apps/web/main.tsx` + `src/apps/web/layouts/AppShell.tsx`: SPA entry and route shell (react-router `AppRoutes`).
- `src/apps/web/routes/*`: route-level pages.
- `src/apps/web/components/*`: reusable UI and major product panels.
- `src/apps/web/workflows/*`: visual workflow builder, node palette, inspector, run history.
- `src/apps/web/intel/*`: geo dashboard, map, data hooks, market/vertical UI.
- `src/apps/web/data/*`: data browser and operational data panels.

### Persistence Model

- Filesystem: `~/.nxflo` (override with `NXFLO_HOME`) for config, workspace records, client memory, sessions, integrations, library artifacts.
- Postgres: first-party app data, sessions, integrations, workspaces, content library, workflows, audit log, CAPI events, intel cache.
- Migration discipline: `bun run migrate:postgres-schema`; decisions in `docs/cloud-sql-postgresql-migration.md` and `docs/DECISIONS.md`.

### Feedback Loops

- Fast correctness: `bun run typecheck`.
- Changed-code taste gate: `bun run lint`.
- Unit/contracts: `bun run test`.
- Browser journeys: `bun run smoke:browser`.
- Runtime markdown skills: `bun run smoke:skills`.
- Codex skill export contract: `bun run skills:validate`.
- Container skill packaging: `bun run smoke:skills-container`.
- Security: `bun run security:scan`, `bun run security:review-diff`, `bun run security:smoke`.
- Agent quality evals: `bun run eval`, `bun run eval:baseline`.

## Agent-Legibility Priorities

1. Add `docs/QUALITY_SCORE.md` to grade product domains and architecture layers.
2. Add structural import-boundary lint matching `shared -> core -> apps`.
3. Add browser validation artifacts: screenshot/video/log capture per smoke journey.
4. Add local observability guide or stack so agents can query logs/metrics without production access.
5. Add doc-gardening automation that checks stale docs against code and opens/records fix-up tasks.
6. Add `bun run skills:validate` to the normal CI/pre-merge validation path.

## What To Do When Codex Feels Blind

1. Start from `AGENTS.md`.
2. Use this map to choose the code domain.
3. Use `docs/README.md` to choose the smallest deeper document when docs are needed.
4. Use `rg` to locate the live source before reading long docs.
5. Load the matching `nxflo-*` skill if the task has a known workflow.
6. Run the smallest validation that proves the change.
7. If missing knowledge caused friction, update the relevant doc, skill, or script before ending the task.
