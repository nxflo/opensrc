# Contributing to nxflo

Thanks for taking the time. This page covers how to set up, what a change needs before it can merge, and where the common kinds of change go.

By taking part you agree to the [Code of Conduct](CODE_OF_CONDUCT.md). Security problems do not go in public issues: follow [SECURITY.md](SECURITY.md).

## Before you write code

- **A bug fix or a small improvement:** open a pull request.
- **A new integration, a new agent type, or a change to how approvals and permissions work:** open an issue first and describe what you want to build. It saves you from writing something that cannot merge.

## Set up

You need [Bun](https://bun.sh) 1.2 or newer.

```bash
git clone https://github.com/<you>/opensrc.git nxflo
cd nxflo
bun install
bun run hooks:install     # checks the commit message format when you commit
bun run build:web
bun run dev:daemon        # http://localhost:3001
```

No environment variable is needed to start the daemon. Signing in to the web app needs `NXFLO_OAUTH_STATE_SECRET`, and a chat turn needs a model key; the [quick start](README.md#quick-start) sets both, and [`.env.example`](.env.example) lists every variable.

## Checks

Run these before you commit. CI runs the typecheck, the web build, the security scan and the tests; `bun run lint` looks only at files you have changed and not yet committed, and CI does not run it.

```bash
bun run typecheck
bun run test
bun run lint
bun run build:web
bun run security:scan
```

A change in behavior comes with a test that fails without it. Tests live in `test/` and run with `bun test`; run one file with `bun test test/<name>.test.ts`.

## Commit messages

Commits follow Conventional Commits with a fixed set of types and scopes:

```text
<type>(<scope>): <subject>

[optional body: why the change was made]
[optional footer: BREAKING CHANGE: what breaks]
```

| | Allowed values |
| --- | --- |
| type | `feat` `fix` `sec` `perf` `refactor` `docs` `test` `chore` `build` `ci` |
| scope | `agent` `web` `daemon` `cli` `mcp` `auth` `integrations` `core` `deploy` `ops` `sec` `docs` `root` |

Write the subject in the imperative, with no full stop at the end:

```text
feat(integrations): add LinkedIn campaign insights by creative
fix(daemon): return 404 for an unknown workspace file
sec(auth): compare workspace tokens in constant time
```

The type sets the next version: `feat` is a minor release, a `!` after the scope or a `BREAKING CHANGE:` footer is a major one, and everything else is a patch.

## Pull requests

- Keep one change to one pull request. A refactor and a feature are two pull requests.
- Say what the change does and why. If it touches a screen, add a screenshot.
- Say how you tested it, including what you did not test.
- Keep secrets, account ids and real customer data out of code, tests, fixtures and screenshots. Use `example.com`, `acme-plumbing` and numbers in the `555-01xx` range.

## Where things go

### A new tool

1. Define it with `defineTool` in a file under `src/core/tools/` and register it in `src/core/tools/index.ts`. Set `isReadOnly` truthfully: a tool that does not declare itself read-only is treated as a write.
2. If it changes anything outside nxflo, give it a risk level in `TOOL_RISK_OVERRIDES` in `src/core/workflows/policy.ts`: `external_write` for a change someone could see, `destructive` for one that cannot be undone.
3. If a signed-in user can reach it through chat and it writes, map it to a permission in `TOOL_PERMISSION_MAP` in `src/core/auth/rbac.ts`.
4. Add it to the tool list of each agent that should have it, in `src/core/agents/builtin/`.
5. If it changes anything outside nxflo, add it to `APPROVAL_REQUIRED_TOOLS` in `src/apps/daemon/toolApprovals.ts`. Without that entry the web app's approval steps do not apply to it.
6. Decide whether the MCP server should publish it. Orchestration and internal tools are listed in `src/apps/mcp/skipTools.ts`.

### A new integration

Put the API client in `src/core/integrations/`, the routes that connect and disconnect an account in `src/apps/daemon/routes/`, and the tools that use it in `src/core/tools/`. Account tokens are stored per workspace. App-level settings such as an OAuth client id or a developer token come from environment variables: add each new one to `.env.example` with a one-line description, and give it no default that points at a real account.

### A new skill

Skills are written playbooks in `skills-corpus/<name>/SKILL.md`. After you add or edit one, run `bun run skills:corpus:export --apply` to regenerate the copies the runtime loads, then `bun run skills:validate`.

## License

nxflo is licensed under [Apache-2.0](LICENSE). As section 5 of the license says, anything you submit for inclusion is licensed under the same terms.
