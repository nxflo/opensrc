# AGENTS.md

Persistent Codex instructions for this repository. Treat this as the Codex-side equivalent of Claude Code's `/init` output.

## First Moves

1. Read `docs/ARCHITECTURE.md` for the architecture, commands, and layer rules.
2. Read `docs/AGENT_FIRST_ARCHITECTURE.md` when you need to map a request to the whole codebase or agent-first operating model.
3. Read `docs/README.md` when you need to choose the right deeper documentation by domain or task.
4. Read `docs/DECISIONS.md` before changing security posture, workflow policy, RBAC, CRM data shape, or ad-platform writes.
5. Use `$nxflo-agent-routing` or read `agents/ROUTING.md` when a user request sounds like deterministic sub-agents, agent harnessing, specialist routing, or multi-step campaign work.
6. Read the matching skill source before using or editing repo skills.

## Skills Persistence

The repo's skill sources are the source of truth:

- Markdown runtime skills: `src/core/skills/vault-skills/*.md`
- TypeScript runtime skills: `src/core/skills/builtin/*.ts`
- Agent routing/harness skill: `agents/ROUTING.md`, `agents/configs/*.md`, `src/core/agents/*`, `src/core/teams/*`
- Search/schema policy skill: `skills/nxflo-search-schema/SKILL.md`

Codex-transferable skills live under `~/.codex/skills` and are refreshed with:

```bash
bun run skills:export
```

Use the exported `nxflo-*` skills when their triggers match. Do not keep operating knowledge only in chat; if a new repeatable behavior matters, add it to a repo source file or an exported skill.

## Codex Init

Use `$nxflo-codex-init` when the user asks for `/init`, "init like Claude", "orient yourself", "make this persistent", or "do not be blind in this repo."

That skill should:

1. Check the current repo path and read this file.
2. Refresh transferable skills with `bun run skills:export` if skill sources changed or persistence is in doubt.
3. Confirm available `nxflo-*` skills under `~/.codex/skills`.
4. Run light validation when appropriate: `bun run skills:validate`, `bun run typecheck`, and `bun run smoke:skills`.
5. Report only the important orientation and persistence status.

## Guardrails

- Do not deploy, publish, send email, delete data, rotate secrets, or take externally visible actions without explicit user confirmation.
- Before destructive or cloud operations, use `$nxflo-07-deploy-check`.
- Before deterministic sub-agent, specialist routing, team orchestration, workflow agent node, or harness/tool-mode/budget work, use `$nxflo-agent-routing`.
- Before schema/AEO/GBP work, use `$nxflo-search-schema`.
- Preserve user changes in the working tree. Never reset or revert unrelated edits.
