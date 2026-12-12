# AGENTS.md

Software factory: Node 24, TypeScript (ESM, strict), Vitest. Engine in `src/`, UI in `ui/` (React + Sunset UI).

## Commands
| Task | Command |
|---|---|
| Tests | `npm test` |
| Typecheck | `npx tsc --noEmit` (root), `cd ui && npx tsc -b --noEmit` |
| Run server | `npm run factory -- serve` |
| UI dev / build | `npm run ui:dev` / `npm run ui:build` |
| Real-model smoke run | `npx tsx scripts/smoke-run.ts` |

## Conventions
- Stages talk only through zod-validated artifacts; never share state between stages.
- All model access goes through `Router`; tests use `FakeBackend`. No network in unit tests.
- Keys never appear in logs, events, API output or artifacts. Factory state never goes inside a target repo. The one exception is scrubbed read-only exports (`factory-logs/`, `FACTORY.md`, the README block) written by `src/trail/export.ts`, which touches only those paths.
- Every behaviour change ships with a test. UI follows `ui/AGENTS.md` (Sunset rules).
- Work arrives as tickets on a project; only `Scheduler` starts tickets. Ticket status is derived from the run (`src/work/status.ts`), never stored twice. `WorkItem` is the new concept; `Ticket` in `src/schemas` is a factory-raised issue.
- Specs and plans live in `docs/superpowers/`.
- Observability: wrap new stage work in `spanOf(ctx, kind, name, attrs, fn)` and call `handoffOf` when one agent's output feeds another. Tracing must never throw into a run.
- Reporting to Factory Floor goes only through `FloorClient` (`src/reporter/floor.ts`); the team token never leaves it except as the Bearer header.
- Hidden tests (`limits.hiddenTests`): the tester sees the ticket, never the code; hidden files live in the run's artifacts, never in the repo.
- In reveal mode, `Router` refuses Claude models (`src/llm/guard.ts`); never call a backend around the Router for a role call.
- Commits carry the configured identity (`git.name`, `git.email`; `src/tools/identity.ts`), never a hardcoded one. Forking and pushing go through `gh` and the person's own login; the factory never pushes to the upstream.
- Before main moves, `runFreshClone` must pass (install, database reset, tests, build from an empty clone). The browser check reports "not verified" when Playwright or Chromium is missing, never a failure.
- The public tree must stay free of the organiser brand: `test/no-brand.test.ts` enforces it for everything outside `.publicignore`.
