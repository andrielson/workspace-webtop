---
root: true
targets:
  - "*"
---

# Agent guidelines

This file provides guidance to coding agents working with code in this repository.

## Repository state

This is a GitHub template for Bun-based DevOps projects (created with `bun init`, Bun v1.4.2). There is no application entry point — `index.ts` was intentionally removed; the product is the Workspace image built by `src/Dockerfile` (see **Workspace image**). The quality tooling is prewired: Biome and Prettier with strict ownership, ShellCheck, `tsc`, a test suite of two (see **Testing**), Husky hooks (activated by `bun install`), continuous integration (`.github/workflows/ci.yml`), automated releases (semantic-release, `release.config.js`; see **Releases**), automated dependency updates (Renovate, `renovate.json`), and the agent tooling described below. The `.husky/*.ts` hooks count as TypeScript inputs, so `bun run typecheck` covers them like every other file.

## Workspace image

`src/Dockerfile` builds the Workspace image — the Webtop image plus a working Embedded Docker and an SSH server — from the `src/` context. `README.md` covers the build and the compose posture the image needs; `docs/adr/` records why the Embedded Docker keeps its data under `/config`. Use the terms of `GLOSSARY.md`.

- The Webtop image is supervised by s6-overlay, and this repository adds services to its tree under `src/s6-overlay/s6-rc.d/<service>/`. A service keeps its logic in `run.sh`, a file ShellCheck and Prettier cover.
- s6 requires a longrun's entry point to be named `run`: that file is a two-line shim that execs `run.sh`, and the one shell file `lint:sh` cannot see. A oneshot has no `run`: its `up` file names its `run.sh`.
- Both use the absolute path `/etc/s6-overlay/s6-rc.d/<service>/run.sh`: s6 copies only `run` into its compiled database, so a path relative to the script does not resolve.
- A service starts at boot only with an empty file of its name in `src/s6-overlay/s6-rc.d/user/contents.d/`. The unit suite checks every service in the tree against this contract.
- `tests/fixtures/docker-compose.yml` is the runtime posture above as the container suite runs it — `privileged: true`, a named volume at `/config`, port 22 published ephemerally on the loopback — and the reference the README's compose snippet renders.
- To check the image by hand, use a uniquely named throwaway container with its own named volume, and remove both afterwards: `docker run --detach --name <name> --privileged --mount type=volume,source=<name>-config,target=/config --publish 127.0.0.1::22 workspace-webtop:local`. Never touch the Workspace containers that are running on the host.

## Commands

- `bun install` — install dependencies (also activates the git hooks, via the `prepare` script)
- `bun run <file>` — run a script directly
- `bun test` — run both suites; `bun test tests/unit` for the unit suite alone, `bun test tests/container` for the container suite alone, `bun test -t "<name>"` for one test
- `bun run lint` / `bun run lint:fix` — Biome check (TS family), with and without auto-fix
- `bun run lint:sh` — ShellCheck over the tracked shell scripts
- `bun run lint:compose` — validate the Compose fixture (`docker compose config --quiet`, client-side)
- `bun run format` / `bun run format:check` — Prettier write/check (markdown, YAML, shell, Dockerfile)
- `bun run typecheck` — `tsc --noEmit`
- `bun run agents:generate` / `bun run agents:check` — regenerate the per-agent configuration from `.rulesync/` (rules, skills, MCP, permissions), and verify the generated files are up to date
- `bun build <entry.ts|entry.html|entry.css>` — bundle
- `docker build --tag workspace-webtop:local src` — build the Workspace image (context: `src/`)

## TypeScript strictness (tsconfig.json)

- `strict` and `noUncheckedIndexedAccess` are on — indexing an array/map yields `T | undefined`.
- `verbatimModuleSyntax` is on — type-only imports must use `import type { ... }`.
- `allowImportingTsExtensions` is on — relative imports may include the `.ts` extension.

## Code style (Biome, `biome.json`)

- Single quotes (JSX included), semicolons omitted (`asNeeded`), 2-space indent, 120-column lines.
- Imports are auto-organized into blank-line-separated groups, in order: `bun:*` → `node:*` → packages → aliases → relative paths.
- `package.json` keys are kept sorted (`useSortedPackageJson`).

`bun run lint:fix` and the pre-commit lint-staged fixers correct style automatically, but matching it upfront avoids churn.

## Testing

`bun test` runs two suites; the commands are under **Commands**. Consult the `tdd` skill before adding a test.

- **Unit** (`tests/unit/`) needs no Docker and runs in the pre-commit hook and in CI: the test helpers, the image sources read as files, `init-ssh-host-keys/run.sh` and `scripts/release-image.sh` under PATH shims, `commitlint.config.js` through its own CLI, and the Renovate rules against the pins they must cover.
- **Container** (`tests/container/`) builds the image and runs it through `tests/fixtures/docker-compose.yml`: the image contract, the Embedded Docker as `abc`, persistence across a Restart and a Recreation, the SSH server and the host keys. It stays outside the hooks because it builds an image; CI runs it in the **Test suite** job (see **Continuous integration**). Without Docker it skips with a visible notice; under `CI` the same condition throws, so a required check never passes with everything skipped.

How the suites are written:

- Test at a seam, and take every expected value from the repository — `src/`, the ADRs, the README — rather than writing it a second time. The readers in `tests/helpers/` turn those files into the values the tests assert against.
- Drive Docker as an argument vector interpolated into Bun Shell, one argument per element. A `--format` template rides a variable: written as template text, Bun Shell parses its `{{ … }}` as its own syntax.
- The test stack takes its name per worktree from `tests/.env`, written by `tests/helpers/compose-project.ts`, and every name a test makes up derives from it. Resolve ports at run time, on every use: the published SSH port is ephemeral and changes at every start of the Workspace container.
- Run a shell script under test with a stand-in first on `PATH` that records its argv. The technique reaches what a script calls through `PATH`: `init-ssh-host-keys/run.sh` names its key directory by a fixed absolute path, so the container suite proves its other branches with the real tools.
- The SSH tests run the host's `ssh` with `-F /dev/null` and a throwaway `known_hosts`, so a personal configuration cannot change what they prove. Space refused logins: OpenSSH's `PerSourcePenalties` drops a source address after a few, and every `ssh-keyscan` connection costs as much as a refusal.
- `bun test tests/container --test-name-pattern "<name>"` runs one container test on its own, except the two persistence tests, which build on the Embedded Docker tests.

## Bun over Node.js

Default to using Bun instead of Node.js.

- Use `bun <file>` instead of `node <file>` or `ts-node <file>`
- Use `bun test` instead of `jest` or `vitest`
- Use `bun build <file.html|file.ts|file.css>` instead of `webpack` or `esbuild`
- Use `bun install` instead of `npm install` or `yarn install` or `pnpm install`
- Use `bun run <script>` instead of `npm run <script>` or `yarn run <script>` or `pnpm run <script>`
- Use `bunx <package> <command>` instead of `npx <package> <command>`
- Bun automatically loads .env, so don't use dotenv.

### APIs

- `Bun.serve()` supports WebSockets, HTTPS, and routes. Don't use `express`.
- `bun:sqlite` for SQLite. Don't use `better-sqlite3`.
- `Bun.redis` for Redis. Don't use `ioredis`.
- `Bun.sql` for Postgres. Don't use `pg` or `postgres.js`.
- `WebSocket` is built-in. Don't use `ws`.
- Prefer `Bun.file` over `node:fs`'s readFile/writeFile
- Bun.$`ls` instead of execa.

### Frontend

Use HTML imports with `Bun.serve()`. Don't use `vite`. HTML imports fully support React, CSS, Tailwind.

Server:

```ts#index.ts
import index from "./index.html"

Bun.serve({
  routes: {
    "/": index,
    "/api/users/:id": {
      GET: (req) => {
        return new Response(JSON.stringify({ id: req.params.id }));
      },
    },
  },
  // optional websocket support
  websocket: {
    open: (ws) => {
      ws.send("Hello, world!");
    },
    message: (ws, message) => {
      ws.send(message);
    },
    close: (ws) => {
      // handle close
    }
  },
  development: {
    hmr: true,
    console: true,
  }
})
```

HTML files can import .tsx, .jsx or .js files directly and Bun's bundler will transpile & bundle automatically. `<link>` tags can point to stylesheets and Bun's CSS bundler will bundle.

```html#index.html
<html>
  <body>
    <h1>Hello, world!</h1>
    <script type="module" src="./frontend.tsx"></script>
  </body>
</html>
```

With the following `frontend.tsx`:

```tsx#frontend.tsx
import React from "react";
import { createRoot } from "react-dom/client";

// import .css files directly and it works
import './index.css';

const root = createRoot(document.body);

export default function Frontend() {
  return <h1>Hello, world!</h1>;
}

root.render(<Frontend />);
```

Then, run index.ts

```sh
bun --hot ./index.ts
```

For more information, read the Bun API docs in `node_modules/bun-types/docs/**.mdx`.

## Agent skills

All skills live in `.agents/skills/`, so every agent this repository is configured for sees them. Most are third-party and installed by the `skills` CLI: the `mattpocock/skills` set (e.g. `/triage`, `/wayfinder`, `/tdd`; the workflow docs in `docs/agents/` describe how those skills are configured here) and `gh` (GitHub CLI invocation patterns: `--json` structured output, pagination limits, search vs. list, `gh api` fallbacks). `deepwiki` (third-party repo research; see Conventions) is maintained by hand. rulesync mirrors the skills into the agents that do not read `.agents/skills/` (see Conventions).

### Issue tracker

Issues are tracked in GitHub Issues, via the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

Default triage label vocabulary: `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: one `GLOSSARY.md` + `docs/adr/` at the repo root, created lazily when terms or decisions actually get resolved. See `docs/agents/domain.md`.

## Continuous integration

`.github/workflows/ci.yml` has four jobs, all with Bun taken from the `packageManager` field in `package.json` except **Release**, which runs on Node:

- **Changed paths** diffs the commit range of the event and gates **Hygiene** and **Test suite**. **Hygiene** runs unless only documentation changed (`README.md`, `GLOSSARY.md`, `docs/`). **Test suite** runs only when `src`, `tests`, the workflow, the dependency manifests (`package.json`, `bun.lock`) or the release tooling the unit suite reads (`renovate.json`, `commitlint.config.js`, `scripts/release-image.sh`) changed, and only on a pull request that is not a draft or on a manual dispatch — never on a push to `main`.
- **Hygiene** is the gates of the pre-commit hook run over the whole repository, plus the Compose schema check (`bun run lint:compose`) and, on a pull request, commitlint on its title. ShellCheck comes from a release tarball pinned in the workflow: the runner's apt package is older than the README requires.
- **Test suite** is `bun test` — both suites, the container suite included — with one full retry, after warming the build cache from the latest release of the image on GHCR.
- **Release** runs on a push to `main` or a manual dispatch, never on a pull request. It reads the results of the gates instead of depending on them plainly, since each is skipped by design: it publishes when **Changed paths** succeeded and neither gate failed.

When a gate is added to the pre-commit hook, add it to the **Hygiene** job too, and the other way around: the hook protects commits, the workflow protects what bots and other people push. The exception is commitlint, which has no counterpart in a hook: a hook sees commit messages, and the pull request title is what the squash merge turns into the commit. When the suites start reading a file outside `src/` and `tests/`, add its path to the tests gate of the **Changed paths** job.

## Releases

Versions come from the conventional commits on `main`, and no file carries one: `semantic-release` (`release.config.js`) derives each. The decision and its reasons are in `docs/adr/0003-conventional-commit-versioning-via-semantic-release.md`.

- Work lands through a pull request with a conventional-commit title, squash-merged: the title becomes the commit, and **Hygiene** checks it with commitlint (`commitlint.config.js`). `feat` releases a minor, `fix` a patch and a breaking change a major; anything else releases nothing.
- On a push to `main`, the **Release** job runs semantic-release, which calls `scripts/release-image.sh <X.Y.Z>` to build and push the Workspace image to `ghcr.io/andrielson/workspace-webtop` as `vX.Y.Z` and `latest`, then pushes the git tag and opens the GitHub Release. The image push runs in `prepare`, before the tag: a failed build leaves no tag behind.
- Releases come only from that job: the version, the git tag and the GitHub Release are its to create. `release.config.js` stays without `@semantic-release/git` and `@semantic-release/npm`, so no release commit goes to `main` and the release notes live in the GitHub Release.
- The job runs semantic-release and `@semantic-release/exec` from exact `npx --package` pins on a Node it sets up itself. They stay out of the dependency tree, and this is the one place where something runs on Node rather than Bun.

## Dependency updates

Renovate keeps dependencies current through `renovate.json` (the Mend-hosted GitHub App; cadence and grouping are described in the README). Routine version bumps are therefore not done by hand: merge the Renovate PRs instead.

- The Webtop image is followed by the digest of its reference: every upstream build arrives as a PR typed `fix`, so the merge publishes a patch release, and the PR merges by itself once CI is green.
- Minor, patch and lock file maintenance PRs merge themselves once CI is green, by squash. Majors and everything else need a manual merge, after the usual checks.
- The tooling pinned in the workflow — ShellCheck, semantic-release, its exec plugin and the Node that runs them — keeps a PR of its own and is merged by hand. A unit test fails when a version literal in the workflow has no manager in `renovate.json`.
- The `$schema` URL in `biome.json` carries the `@biomejs/biome` version. Renovate keeps both in the same PR; when bumping Biome by hand, bump the `$schema` in the same change.
- `packageManager` (Bun) is a dependency like any other. CI and Renovate both install the Bun it declares, so a `packageManager` bump is tested with the new version.
- The dependency dashboard is off on purpose: issues are the request surface for agent triage (see `docs/agents/issue-tracker.md`), and the dashboard would add a bot-authored issue to every triage.
