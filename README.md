# Software Factory

Takes a one-line requirement and a repository and runs the SDLC with agents: discover, spec, plan, build, verify, review, deploy, feedback. Built for a buildathon. Runs on free open-weight models; no cloud infrastructure.

## Setup
1. Node 24+. `npm install` and `npm --prefix ui install` (needs your Sunset registry token in `~/.npmrc`).
2. Copy `.env.example` to `.env` and set `GROQ_API_KEY` (and optionally `OPENROUTER_API_KEY`).
3. `npm run ui:build`, then `npm run factory -- serve` and open the printed URL.

## Use
- UI: **Add repo** once (local path or git URL), then **Create ticket** (a title and optional details). The factory builds tickets one per project at a time, in order, each on top of the previous ticket's result; a new ticket waits in To do until the project is free. Watch tasks, tokens and activity; answer escalations.
- Amendments: while a ticket is in progress or blocked, tick **Add to the running ticket** when creating a ticket. It changes that ticket's plan instead of waiting in line.
- A blocked ticket holds its project's queue. Use **Retry** to resume it or **Skip** to drop it and let the queue continue. **Pause queue** stops new tickets from starting.
- `queue.maxConcurrentRuns` (Settings or `factory.config.json`, default 1) caps how many projects build at once.
- `POST /api/runs` and the CLI still start a standalone run that is not part of a project.
- After review, the factory fixes the concrete problems the reviewers found (warnings and blockers) in one extra round, then re-verifies and re-reviews. Findings it cannot act on are skipped. Set `limits.maxReviewFixRounds` to `0` to turn this off. A large diff is reviewed in per-file chunks (`limits.reviewDiffChars`, `limits.reviewMaxChunks`); files that still do not fit are named in an info finding.
- The deploy smoke test is off by default (it cannot start apps that need a database or secrets). Turn it on with `deploy.enabled`. When on and the app exits at startup, the run shows the app's own output; missing environment variables or an unreachable database or service count as "not verified", not failed. While it is off, a fully completed run publishes straight away.
- CLI: `npm run factory -- run <repo> "<requirement>"`, `status [id]`, `watch <id>`, `change <id> "<text>"`, `resume <id>`, `model set builder groq:openai/gpt-oss-120b`, `provider add <name> --base-url <url> --key-env <VAR>`.
- Everything in Settings applies to a running factory: providers, keys (write-only), models per role (checked with a live call first), reporter URL, limits, gates.

**Parallel tasks.** Set `limits.maxParallelTasks` (1 to 8, default 1, in `factory.config.json` or `PATCH /api/config`) to build independent tasks at the same time. Only tasks with no unfinished dependency and different `files` run together; each builds in its own git worktree and is merged back one at a time, with verification re-run on the merged result. A task that conflicts or breaks the merged tree is run again alone, on top of everything merged. Parallel tasks run their tests at the same time on this machine: if tests use a fixed port or a shared database, keep this at 1 or use a per-run database name. Recommended: 3.

**Environment.** When you add a repo (or later, with Environment on the project page) you can paste a `.env` file. Its variables are given to that project's tests, to the builder's commands and to the deploy smoke test, and having an environment turns the deploy smoke test on for that project. Values are stored on this machine, never written into the repo and never shown again; secret-looking values are redacted from logs, events and model prompts. **Use a throwaway database**: generated tests and `sequelize.sync()`-style startup code write to it.

## Event-day flow
See [INSTRUCTION.md](INSTRUCTION.md) for the full command-line walkthrough. In short:
1. `npm run factory -- serve`; then `preset shared-qwen --base-url ... --key ... --model ...` and `npm run check-model`. Turn on reveal mode so no Claude model can be reached.
2. Set the report URL and team token (`reporter.url`, `reporter.token`).
3. `project add <repo-url> --fork` forks the repo with your `gh` login and works only on the fork. Add `--env-file` for a database URL.
4. `project ticket <id> "<requirement>"` and later tickets for new stories. Do not touch the code: only watch, restart and answer questions.
5. Every ticket ends with a fresh-clone check (install, database reset, tests, build) and then a push to the fork's `main` with `factory-logs/`, `FACTORY.md` and an updated README, committed under the factory's own git identity.

## Publishing to the fork (trunk-based)
Off by default. Enable it in Settings ("Publish to the fork") or in `factory.config.json`:
```json
"publish": { "enabled": true, "remote": "origin", "trunk": "main", "tagPrefix": "v", "pushBranch": true, "mergeToTrunk": true }
```
Start runs on a **local clone path or URL of your fork** so `origin` is the fork (set `publish.upstream` to the organisers' repo URL as a safety net: pushes to it are refused). Each run pushes `factory/<run-id>` as work lands. A run that ends `completed` fetches the trunk, rebases and re-verifies if it moved, fast-forwards `main`, and pushes an annotated tag (`v0.1.0` first, then patch/minor/major from Conventional Commits). Other outcomes push the branch only. Never force-pushes; failures become tickets. Git credentials come from your normal git setup (credential manager or SSH agent). If the fork has CI on `main` or `v*` tags, the push is what deploys.

**Trunk or pull request.** `publish.mode` is `auto` by default. If the remote has any branch besides the trunk and the factory's own `factory/*` branches, or a push to the trunk is refused by branch protection, the factory opens a pull request with the GitHub CLI and merges it within the repo's rules: a plain merge first, GitHub auto-merge if required checks are pending (it waits up to `publish.prWaitSec`, default 300), and it never bypasses protection. A PR that needs an approval is left open and the report says so. The merged commit is tagged. Needs `gh` installed and `gh auth login` done once; the factory never handles a token. `publish.mode` can also be `trunk` or `pr`; `publish.prMergeMethod` is `squash` (default), `merge` or `rebase`.

## Layout
`src/` engine and server, `ui/` React + Sunset dashboard, `fixtures/sample-app` test target, `docs/superpowers/` spec and plans. State lives in `.factory-state/`, never inside the target repo.

## Tests
`npm test` (no network, fake LLM). `npx tsx scripts/smoke-run.ts` runs the real model on the fixture.


## Observability

Every run records a trace: stages, tasks, attempts, model calls, tool calls (with the change each made), verify checks, commits and merges, plus the handoffs between agents (prompt, spec, plan, verify feedback, review findings, escalation answers). It is stored as events, written to `<state>/runs/<id>/trace.jsonl`, and shown in the run page (task sheet: "What the agents did", tabs: Handoffs, Trace). API: `GET /api/runs/:id/trace`, `/trace/blob/:sha`, `/tasks/:taskId/transcript`.

Prompts, responses and tool output are stored as scrubbed blobs under `<state>/runs/<id>/trace/`. Settings: `observability.captureContent` (default true; false keeps spans but stores no content) and `observability.maxBlobBytes`.

## Hidden tests (independent tester)

Set `limits.hiddenTests: true` and a separate `tester` agent writes tests for each task from the ticket only (no repo map, no code). They are stored under `<state>/runs/<id>/hidden-tests/`, outside the repo: the builder cannot read or edit them. They are copied in only while checks run, then removed, so they are never committed. When they fail the builder gets test names and assertion messages, not the test source. The final check runs the hidden tests of every finished task. Off by default.

## Running on the shared Qwen model

Settings -> "Shared model (Qwen)" takes a base URL, API key, model id and context size (default 32000) for any OpenAI-compatible endpoint. Saving points every role at the `shared-qwen` provider (`POST /api/presets/shared-qwen`). The key is stored but never echoed.

Settings -> "Reveal mode" (`revealMode`) makes the factory refuse every Claude model: the Claude CLI, a provider named claude/anthropic, an anthropic.com endpoint, or a model id containing claude, opus, sonnet or haiku. It applies to every role and every fallback entry. `Router` refuses before any request is sent, the settings API rejects such a change, and the page shows a red badge listing roles that still use one.

Check a model is ready (tool calls and structured output) before a run: `npm run check-model` (add `-- --role builder` or `-- --provider shared-qwen --model <id>`).

## Public release
`npx tsx scripts/check-brand.ts` scans everything that will be published (everything outside `.publicignore`) for the organiser brand in file names and text; `--history` also scans authors, emails, messages and every change. `npm test` runs the same tree check. The release is licensed MIT.
