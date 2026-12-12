# Running the factory

A command-line walkthrough: start the factory, give it a job, follow the job through each stage, answer its questions. No UI is needed.

## 1. Prerequisites
- Node 24 or later and git.
- The [GitHub CLI](https://cli.github.com/) signed in: `gh auth login` (needed to fork a repository and to push to your fork).
- For apps with a database: a connection string you can give the factory (a throwaway database, the generated tests write to it).
- For browser checks: Playwright and Chromium in the target app (`npm i -D @playwright/test`, then `npx playwright install chromium`). Without them the browser check is reported as "not verified", not as a failure.

## 2. Install and configure
```
npm install
cp .env.example .env
```
Set the model. Any OpenAI-compatible endpoint works. To run every role on one shared open-weight model (for example Qwen Coder), with the server running (`npm run factory -- serve`, leave it open in one terminal):
```
npm run factory -- preset shared-qwen --base-url https://YOUR-ENDPOINT/v1 --key YOUR_KEY --model YOUR-MODEL-ID --context 32000
```
Or add a provider and switch roles one at a time: `provider add <name> --base-url ... --key ...` then `model set <role> <name>:<model>`.

Check the model can call tools and return structured output before a long run:
```
npm run check-model
```
**Reveal mode.** Set `"revealMode": true` in `factory.local.json` (or `PATCH /api/config`). The factory then refuses any Claude model, provider or CLI for every role and every fallback, before any request is sent.

## 3. Report to a live scoreboard (optional)
Set the report URL and team token (`reporter.url`, `reporter.token`) with `PATCH /api/config`. The factory sends its stages once, a heartbeat every minute and a final `done`. The token is only ever sent as a Bearer header.

## 4. Start a job
With the server running (`npm run factory -- serve`), in another terminal:

**Fork first (recommended for someone else's repository).** The factory forks it into your GitHub account and works only on the fork; it never pushes to the original. Add `--env-file .env.app` to give the project its environment (a database URL, for example; secrets are write-only):
```
npm run factory -- project add https://github.com/OWNER/REPO --fork
```

**Then give it work.** `project add` prints the project id. A ticket is one unit of work; the factory builds one ticket per project at a time, each on top of the last:
```
npm run factory -- project ticket <projectId> "Add a load planner that totals tank volume per voyage" --details "...more context..."
```
New requirements that arrive later are just more tickets (add `--amend` to change the ticket that is already running). `npm run factory -- run <repo> "<requirement>"` starts a standalone run without a project.

The factory discovers the repo, writes a spec and a plan, builds each task with an agent, and verifies it.

## 5. Follow the job
```
npm run factory -- status            # all runs
npm run factory -- watch <runId>     # live events until it finishes
```
Stages, in order: discover, spec, plan, build, verify, review, deploy, publish. Each task is checked (typecheck, lint, tests, build, a database reset when a database URL is set) before it counts as done. Review findings are fixed in an extra round. If the app has a start command and an environment, it is started and opened in a real browser.

If the factory is unsure it stops and asks. Answer it:
```
npm run factory -- answer <escalationId> <runId> "Use the existing chart library"
```
Send a new requirement to a running job with `npm run factory -- change <runId> "..."`; restart an interrupted one with `resume <runId>`.

## 6. What lands on `main`
Before anything is pushed, the factory clones the finished work into an empty folder and runs install, database reset, tests and build. Only if that passes does it push to the fork's `main`. Alongside the code it commits, under its own git identity (set in Settings or with `git.name` / `git.email`):
- `factory-logs/<run>/`: agent logs, prompts, events and a summary.
- `FACTORY.md`: how it works, how it tested its work, the decisions it made and why, where it got stuck.
- a README section describing the feature and how to run the tests.

Secrets are removed from all of it, and the export is refused if a key-shaped string survives.

## 7. Tests
`npm test` runs the whole suite without network access.
