# agents/

Agent routing notes and agent prompt specs. The runtime agents themselves are TypeScript definitions in `src/core/agents/builtin/*.ts`; see [docs/ARCHITECTURE.md](../docs/ARCHITECTURE.md) for how the orchestrator, specialists, teams and tools fit together.

## What is here

| Path | What it is | Loaded by the app? |
| --- | --- | --- |
| `configs/orchestrator.md` | The orchestrator persona and routing rules for web chat turns. | Yes. `loadOrchestratorPromptBody()` in `src/core/agents/orchestratorPrompt.ts` reads it. |
| `configs/tracking-engineer.md` | Spec for a planned tracking specialist. | No. Deferred; see `ROUTING.md`. |
| `configs/data-pipeline.md` | Spec for a planned data-pipeline specialist. | No. Deferred; see `ROUTING.md`. |
| `configs/_archive/*.md` | Historical specs for agents that now live in `src/core/agents/builtin/`. | No. Kept for reference. |
| `ROUTING.md` | Routing table: which requests are direct tool calls, which go to one specialist, which run as a pipeline or a team. | No. Documentation, and source for the exported `nxflo-agent-routing` skill (`bun run skills:export`). |

## Rules of thumb

- Change agent behavior in `src/core/agents/`, not here. Only `configs/orchestrator.md` changes runtime behavior.
- Keep `ROUTING.md` in step with the agent definitions and the tool registry (`src/core/tools/index.ts`). The specialist list is `AGENT_TYPE_NAMES` in `src/core/agents/types.ts`.
- `bun run skills:validate` checks the exported Codex skills and the `skills-corpus/` skills, including that every tool a corpus skill grants exists in the registry and is read-only.
